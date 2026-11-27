"""Local HTTP server for secure audio playback by track ID."""

from __future__ import annotations

import mimetypes
import re
import threading
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

TrackPathResolver = Callable[[int, str], Path | None]

_AUDIO_ROUTE = re.compile(r"^/(audio|preview|instrumental)/(\d+)$")


class _SecureAudioHandler(BaseHTTPRequestHandler):
    resolver: TrackPathResolver

    def do_GET(self) -> None:
        match = _AUDIO_ROUTE.match(self.path.split("?", 1)[0])
        if not match:
            self.send_error(404)
            return

        track_id = int(match.group(2))
        file_path = self.resolver(track_id, match.group(1))
        if file_path is None or not file_path.is_file():
            self.send_error(404)
            return

        mime = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
        size = file_path.stat().st_size
        range_header = self.headers.get("Range")

        if range_header:
            start, end = 0, size - 1
            parts = range_header.replace("bytes=", "").split("-")
            start = int(parts[0]) if parts[0] else 0
            end = int(parts[1]) if parts[1] else size - 1
            length = end - start + 1
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Content-Length", str(length))
        else:
            start, length = 0, size
            self.send_response(200)
            self.send_header("Content-Length", str(size))

        self.send_header("Content-Type", mime)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        with open(file_path, "rb") as handle:
            handle.seek(start)
            self.wfile.write(handle.read(length))

    def log_message(self, *args: object) -> None:
        pass


def start_audio_server(resolver: TrackPathResolver) -> tuple[HTTPServer, int]:
    handler = type("Handler", (_SecureAudioHandler,), {"resolver": resolver})
    server = HTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port
