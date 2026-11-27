"""Small local sync server used by the first iPhone prototype."""

from __future__ import annotations

import json
import mimetypes
import os
import secrets
import socket
import ssl
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from crate.index.db import db_session, get_track_by_id


def _lan_host() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("192.0.2.1", 9))
        return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


class MobileSyncServer:
    def __init__(self, api, assets_dir: Path, token: str | None = None, port: int = 49321) -> None:
        self.api = api
        self.assets_dir = assets_dir
        self.token = token or secrets.token_urlsafe(24)
        self.port = port
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._https = False

    @property
    def running(self) -> bool:
        return self._server is not None

    @property
    def url(self) -> str | None:
        if self._server is None:
            return None
        host = os.environ.get("CRATE_MOBILE_HOST") or _lan_host()
        scheme = "https" if self._https else "http"
        return f"{scheme}://{host}:{self._server.server_port}/?token={self.token}"

    def start(self) -> dict:
        if self._server is not None:
            return {"ok": True, "url": self.url}
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def _authorized(self) -> bool:
                query = parse_qs(urlparse(self.path).query)
                return query.get("token", [""])[0] == owner.token

            def _send_json(self, payload: dict, status: int = 200) -> None:
                data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(data)

            def _body(self) -> dict:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length) if length else b"{}"
                value = json.loads(raw.decode("utf-8"))
                return value if isinstance(value, dict) else {}

            def do_OPTIONS(self) -> None:
                self.send_response(204)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.end_headers()

            def do_GET(self) -> None:
                parsed = urlparse(self.path)
                if parsed.path.startswith("/api/") and not self._authorized():
                    self._send_json({"ok": False, "error": "Nicht gekoppelt."}, 401)
                    return
                if parsed.path == "/api/snapshot":
                    self._send_json(owner.snapshot())
                    return
                if parsed.path.startswith("/api/playlist-state/"):
                    try:
                        album_id = int(parsed.path.rsplit("/", 1)[-1])
                    except ValueError:
                        self.send_error(404)
                        return
                    self._send_json({"order": owner.api.playlist_entry_order(album_id)})
                    return
                if parsed.path.startswith("/api/audio/"):
                    try:
                        track_id = int(parsed.path.rsplit("/", 1)[-1])
                    except ValueError:
                        self.send_error(404)
                        return
                    query = parse_qs(parsed.query)
                    owner.send_audio(
                        self, track_id, instrumental=query.get("version") == ["instrumental"],
                        download=query.get("download") == ["1"],
                    )
                    return
                if parsed.path == "/manifest.json":
                    owner.send_manifest(self, parse_qs(parsed.query).get("token", [""])[0])
                    return
                owner.send_asset(self, parsed.path)

            def do_POST(self) -> None:
                if not self._authorized():
                    self._send_json({"ok": False, "error": "Nicht gekoppelt."}, 401)
                    return
                parsed = urlparse(self.path)
                parts = parsed.path.strip("/").split("/")
                try:
                    if parts[:2] == ["api", "favorite"]:
                        result = owner.api.set_favorite(int(parts[2]), bool(self._body().get("favorite")))
                    elif parts[:2] == ["api", "notes"]:
                        result = owner.api.set_track_notes(int(parts[2]), str(self._body().get("notes") or ""))
                    elif parts == ["api", "offline-playlist-move"]:
                        body = self._body()
                        anchor = body.get("anchor")
                        result = owner.api.sync_offline_playlist_move(
                            int(body["source"]), int(body["target"]), int(body["entry"]),
                            None if anchor is None else int(anchor), body.get("after") is True,
                            body.get("sourceBase"), body.get("targetBase"), relative=body.get("relative") is True,
                        )
                    elif len(parts) == 3 and parts[:2] == ["api", "offline-playlist-order"]:
                        body = self._body()
                        result = owner.api.sync_offline_playlist_order(
                            int(parts[2]), body.get("base"), body.get("order"), body.get("fullBase")
                        )
                    elif len(parts) == 3 and parts[:2] == ["api", "playlist-order"]:
                        body = self._body()
                        result = owner.api.swap_tracklist_positions(
                            int(parts[2]), int(body.get("first")), int(body.get("second")),
                            body.get("placement", "swap"),
                        )
                    elif len(parts) == 3 and parts[:2] == ["api", "playlist-move"]:
                        body = self._body()
                        result = owner.api.move_to_tracklist(
                            int(body.get("entry")), int(parts[2]), body.get("position")
                        )
                    elif len(parts) == 3 and parts[:2] == ["api", "track-name"]:
                        name = self._body().get("name")
                        if not isinstance(name, str) or not name.strip():
                            raise ValueError("Bitte einen Titel eingeben.")
                        result = owner.api.rename_track_stem(int(parts[2]), name)
                    else:
                        self._send_json({"ok": False, "error": "Unbekannter Sync-Aufruf."}, 404)
                        return
                except (ValueError, TypeError, IndexError, KeyError) as exc:
                    self._send_json({"ok": False, "error": str(exc)}, 400)
                    return
                self._send_json(result)

            def log_message(self, *_args) -> None:
                return

        try:
            self._server = ThreadingHTTPServer(("0.0.0.0", self.port), Handler)
        except OSError:
            self._server = ThreadingHTTPServer(("0.0.0.0", 0), Handler)
            self.port = self._server.server_port
        cert = os.environ.get("CRATE_MOBILE_TLS_CERT")
        key = os.environ.get("CRATE_MOBILE_TLS_KEY")
        if cert or key:
            try:
                if not cert or not key:
                    raise ValueError("Für HTTPS werden Zertifikat und Schlüssel benötigt.")
                context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                context.load_cert_chain(cert, key)
                self._server.socket = context.wrap_socket(
                    self._server.socket, server_side=True, do_handshake_on_connect=False
                )
                self._https = True
            except (OSError, ValueError) as exc:
                self._server.server_close()
                self._server = None
                return {"ok": False, "error": str(exc)}
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return {"ok": True, "url": self.url}

    def stop(self) -> dict:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
        self._server = None
        self._thread = None
        self._https = False
        return {"ok": True}

    def snapshot(self) -> dict:
        base_url = self.url.split("?", 1)[0].rstrip("/")
        available = {}
        with db_session(self.api._db_path) as conn:
            def mobile_tracks(tracks):
                result = []
                for track in tracks:
                    track_id = int(track["id"])
                    if track_id not in available:
                        available[track_id] = self._audio_path(conn, track_id) is not None
                    if available[track_id]:
                        result.append({
                            **track,
                            "audio_url": f"{base_url}/api/audio/{track_id}?token={self.token}",
                        })
                return result

            tracks = mobile_tracks(self.api.get_tracks()["tracks"])
            playlists = []
            for album in self.api.list_albums():
                detail = self.api.get_album(album["id"])
                if detail:
                    playlists.append({
                        "id": detail["id"], "name": detail["name"],
                        "fullOrder": [track["album_track_id"] for track in detail["tracks"]],
                        "artist": detail.get("artist", ""),
                        "tracks": mobile_tracks(detail["tracks"]),
                    })
        return {"ok": True, "tracks": tracks, "playlists": playlists}

    def audio_path(self, track_id: int) -> Path | None:
        with db_session(self.api._db_path) as conn:
            return self._audio_path(conn, track_id)

    @staticmethod
    def _audio_path(conn, track_id: int) -> Path | None:
        row = get_track_by_id(conn, track_id)
        if row is None:
            return None
        for candidate in conn.execute(
            """SELECT path FROM tracks WHERE song_group_key=? AND UPPER(format)='MP3'
               AND file_missing=0 ORDER BY id""", (row["song_group_key"],)
        ):
            path = Path(candidate["path"])
            if path.is_file():
                return path
        return None

    def send_asset(self, handler: BaseHTTPRequestHandler, path: str) -> None:
        relative = "index.html" if path in ("", "/") else path.lstrip("/")
        candidate = (self.assets_dir / relative).resolve()
        if self.assets_dir.resolve() not in candidate.parents and candidate != self.assets_dir.resolve():
            handler.send_error(404)
            return
        if not candidate.is_file():
            handler.send_error(404)
            return
        data = candidate.read_bytes()
        if relative == "index.html":
            token = parse_qs(urlparse(handler.path).query).get("token", [""])[0]
            if token:
                marker = b"<link rel=\"stylesheet\" href=\"app.css\">"
                manifest = f'<link rel="manifest" href="/manifest.json?token={token}">'.encode("utf-8")
                data = data.replace(marker, manifest + b"\n  " + marker)
        handler.send_response(200)
        handler.send_header("Content-Type", mimetypes.guess_type(candidate.name)[0] or "application/octet-stream")
        handler.send_header("Content-Length", str(len(data)))
        handler.send_header("Access-Control-Allow-Origin", "*")
        handler.end_headers()
        handler.wfile.write(data)

    def send_manifest(self, handler: BaseHTTPRequestHandler, token: str) -> None:
        if token != self.token:
            handler.send_error(401)
            return
        data = json.dumps({
            "name": "Crate",
            "short_name": "Crate",
            "start_url": f"/?token={self.token}",
            "scope": "/",
            "display": "standalone",
            "background_color": "#0a0a0b",
            "theme_color": "#171719",
            "icons": [
                {"src": "/logo.png", "sizes": "192x192", "type": "image/png"},
                {"src": "/logo.png", "sizes": "512x512", "type": "image/png"},
            ],
        }).encode("utf-8")
        handler.send_response(200)
        handler.send_header("Content-Type", "application/manifest+json")
        handler.send_header("Content-Length", str(len(data)))
        handler.end_headers()
        handler.wfile.write(data)

    def send_audio(
        self, handler: BaseHTTPRequestHandler, track_id: int, *, instrumental: bool = False,
        download: bool = False,
    ) -> None:
        path = (
            self.api._resolve_audio_path(track_id, "instrumental")
            if instrumental else self.audio_path(track_id)
        )
        if path is None or not path.is_file():
            handler.send_error(404)
            return
        size = path.stat().st_size
        start, end = 0, size - 1
        range_header = handler.headers.get("Range")
        if range_header and range_header.startswith("bytes="):
            first, _, last = range_header[6:].partition("-")
            try:
                start = int(first) if first else max(0, size - int(last))
                end = int(last) if last else end
            except ValueError:
                start, end = 0, size - 1
            start = max(0, min(start, size - 1))
            end = max(start, min(end, size - 1))
            handler.send_response(206)
            handler.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        else:
            handler.send_response(200)
        length = end - start + 1
        audio_type = mimetypes.guess_type(path.name)[0] or "audio/mpeg"
        handler.send_header("Content-Type", "application/octet-stream" if download else audio_type)
        if download:
            handler.send_header("X-Crate-Audio-Type", audio_type)
            handler.send_header("Cache-Control", "no-store")
        handler.send_header("Content-Length", str(length))
        handler.send_header("Accept-Ranges", "bytes")
        handler.send_header("Access-Control-Allow-Origin", "*")
        handler.end_headers()
        with path.open("rb") as stream:
            stream.seek(start)
            remaining = length
            while remaining and (chunk := stream.read(min(65536, remaining))):
                handler.wfile.write(chunk)
                remaining -= len(chunk)
