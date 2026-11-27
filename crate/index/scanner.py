"""Scan folders for audio files."""

from __future__ import annotations

import os
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path

AUDIO_EXTENSIONS = {".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac", ".opus", ".aiff"}
_STEM_EXPORT = re.compile(
    r"-\s*(?:vocals?|bass|drums?|instrumentals?)\s*-\s*(?:treblo|sonauto|treb|crate)(?=$|[\s_(])",
    re.IGNORECASE,
)



def normalize_file_format(path: Path | str) -> str:
    """Return lowercase file extension without dot, e.g. wav, mp3."""
    return Path(path).suffix.lower().lstrip(".")


_DEDUPE_TITLE_EXTENSIONS = ("wav", "mp3", "flac", "aiff", "aif", "m4a", "ogg", "aac", "opus")


def normalize_track_title(display_name: str) -> str:
    """Normalize a track title for deduplication (strip audio extension)."""
    name = display_name.strip()
    lower = name.lower()
    for ext in _DEDUPE_TITLE_EXTENSIONS:
        token = f".{ext}"
        if lower.endswith(token):
            return name[: -len(token)].strip().lower()
    return lower


_KEY_SUFFIX_PATTERN = re.compile(
    r"_(?:[A-G][#bs]?)(?:maj|min|major|minor)$",
    re.IGNORECASE,
)

# Only strip BPM when separated from the stem (e.g. _140BPM). Glued forms like
# "nalognet88bpm" stay distinct so different beats do not collapse into one group.
_BPM_SEPARATED_PATTERN = re.compile(
    r"[\s_\-]+\d{1,3}\s*bpm",
    re.IGNORECASE,
)

_ASCII_FOLD_MAP = str.maketrans(
    {
        "ä": "ae",
        "ö": "oe",
        "ü": "ue",
        "ß": "ss",
        "Ä": "ae",
        "Ö": "oe",
        "Ü": "ue",
    }
)


def _fold_ascii(stem: str) -> str:
    return stem.translate(_ASCII_FOLD_MAP)


def _compact_group_stem(stem: str) -> str:
    stem = re.sub(r"\s+", " ", stem).strip()
    stem = re.sub(r"(?<=[a-z])\s+(?=\d)", "", stem)
    stem = re.sub(r"(?<=\d)\s+(?=[a-z])", "", stem)
    return stem


def _strip_bpm_for_group_key(stem: str) -> str:
    cleaned = _BPM_SEPARATED_PATTERN.sub("", stem)
    cleaned = re.sub(r"[\s_\-]+$", "", cleaned)
    return cleaned or stem


def song_group_key(display_name: str) -> str:
    """Group key for WAV/MP3 pairs, stripping extension, BPM and key suffixes."""
    stem = unicodedata.normalize("NFC", normalize_track_title(display_name))
    stem = re.sub(r"\s*-\s*(treblo|sonauto)(?=$|[\s_(])", r" - \1", stem)
    stem = _strip_bpm_for_group_key(stem)
    stem = _KEY_SUFFIX_PATTERN.sub("", stem)
    stem = re.sub(r"[\s_\-]+$", "", stem)
    stem = _fold_ascii(stem.strip().lower())
    cleaned = _compact_group_stem(stem)
    return cleaned or stem


def title_key_sql(column: str = "display_name") -> str:
    """SQL expression for normalized track title used in queries."""
    cases = "\n".join(
        f"WHEN LOWER({column}) LIKE '%.{ext}' "
        f"THEN substr({column}, 1, length({column}) - {len(ext) + 1})"
        for ext in _DEDUPE_TITLE_EXTENSIONS
    )
    return f"""LOWER(TRIM(
        CASE
            {cases}
            ELSE {column}
        END
    ))"""


def normalize_file_format(path: Path | str) -> str:
    """Return lowercase file extension without dot, e.g. wav, mp3."""
    return Path(path).suffix.lower().lstrip(".")


_DEDUPE_TITLE_EXTENSIONS = ("wav", "mp3", "flac", "aiff", "aif", "m4a", "ogg", "aac", "opus")


def normalize_track_title(display_name: str) -> str:
    """Normalize a track title for deduplication (strip audio extension)."""
    name = display_name.strip()
    lower = name.lower()
    for ext in _DEDUPE_TITLE_EXTENSIONS:
        token = f".{ext}"
        if lower.endswith(token):
            return name[: -len(token)].strip().lower()
    return lower


def title_key_sql(column: str = "display_name") -> str:
    """SQL expression for normalized track title used in queries."""
    cases = "\n".join(
        f"WHEN LOWER({column}) LIKE '%.{ext}' "
        f"THEN substr({column}, 1, length({column}) - {len(ext) + 1})"
        for ext in _DEDUPE_TITLE_EXTENSIONS
    )
    return f"""LOWER(TRIM(
        CASE
            {cases}
            ELSE {column}
        END
    ))"""


def is_stem_export(path: Path) -> bool:
    return bool(_STEM_EXPORT.search(path.stem))


def file_created_at_from_stat(stat: os.stat_result) -> float:
    """Filesystem creation time when available, else modification time."""
    birthtime = getattr(stat, "st_birthtime", None)
    if birthtime is not None:
        return float(birthtime)
    return float(stat.st_mtime)


@dataclass
class ScannedTrack:
    path: Path
    display_name: str
    file_mtime: float
    file_created_at: float
    size_bytes: int


def scanned_track_from_path(path: Path) -> ScannedTrack | None:
    """Build a ScannedTrack for a single audio file, or None if unsupported."""
    resolved = path.expanduser().resolve()
    if not resolved.is_file():
        return None
    if resolved.suffix.lower() not in AUDIO_EXTENSIONS or _STEM_EXPORT.search(resolved.stem):
        return None
    stat = resolved.stat()
    return ScannedTrack(
        path=resolved,
        display_name=resolved.name,
        file_mtime=stat.st_mtime,
        file_created_at=file_created_at_from_stat(stat),
        size_bytes=stat.st_size,
    )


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
        if file_path.suffix.lower() not in AUDIO_EXTENSIONS:
            continue
        track = scanned_track_from_path(file_path)
        if track is None:
            continue
        track.display_name = file_path.name
        tracks.append(track)
        if limit is not None and len(tracks) >= limit:
            break

    return tracks
