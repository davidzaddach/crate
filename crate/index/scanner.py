"""Scan folders for audio files."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

AUDIO_EXTENSIONS = {".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac", ".opus", ".aiff"}


def normalize_file_format(path: Path | str) -> str:
    """Return lowercase file extension without dot, e.g. wav, mp3."""
    return Path(path).suffix.lower().lstrip(".")


@dataclass
class ScannedTrack:
    path: Path
    display_name: str
    file_mtime: float
    size_bytes: int


def scan_folder(
    root: Path,
    *,
    limit: int | None = None,
) -> list[ScannedTrack]:
    """Recursively find audio files under root."""
    root = root.expanduser().resolve()
    if not root.is_dir():
        raise NotADirectoryError(f"Not a directory: {root}")

    tracks: list[ScannedTrack] = []
    for file_path in sorted(root.rglob("*")):
        if not file_path.is_file():
            continue
        if file_path.suffix.lower() not in AUDIO_EXTENSIONS:
            continue
        stat = file_path.stat()
        tracks.append(
            ScannedTrack(
                path=file_path.resolve(),
                display_name=file_path.name,
                file_mtime=stat.st_mtime,
                size_bytes=stat.st_size,
            )
        )
        if limit is not None and len(tracks) >= limit:
            break

    return tracks
