"""Rename audio files to include BPM and key in the filename (beats-cli compatible)."""

from __future__ import annotations

import re
from pathlib import Path

from crate.analysis.analyzer import AnalysisResult
from crate.index.trash import asd_path_for_audio

_BPM_PATTERN = re.compile(r"[\s_\-]*\d{2,3}\s*bpm", re.IGNORECASE)
# Match only trailing metadata. Inside the title, BPM and key can be lyrics.
_METADATA_SUFFIX = re.compile(
    r"(?:[\s_-]+[A-G](?:[#bs♯♭])?(?:major|minor|maj|min)|[\s_-]*\d{1,3}\s*bpm)"
    r"[\s_-]*$",
    re.IGNORECASE,
)
_INVALID_STEM = re.compile(r'[<>:"/\\|?*\0]+')


def sanitize_filename_stem(stem: str) -> str:
    """Return a safe filename stem (no extension, no path separators)."""
    cleaned = _INVALID_STEM.sub("_", stem.strip())
    cleaned = cleaned.strip(" .")
    if not cleaned:
        raise ValueError("Invalid filename")
    return cleaned


def _rename_with_asd(original: Path, new_path: Path) -> Path:
    if new_path.exists() and new_path.resolve() != original.resolve():
        raise FileExistsError(f"Target already exists: {new_path.name}")
    asd_original = asd_path_for_audio(original)
    original.rename(new_path)
    if asd_original.is_file():
        asd_original.rename(asd_path_for_audio(new_path))
    return new_path


def strip_existing_bpm(stem: str) -> str:
    """Remove existing BPM references from a filename stem."""
    cleaned = _BPM_PATTERN.sub("", stem)
    cleaned = re.sub(r"[\s_\-]+$", "", cleaned)
    return cleaned or stem


def build_new_filename(original: Path, result: AnalysisResult) -> Path:
    """Replace trailing key/BPM tokens with one canonical suffix."""
    stem = original.stem
    while match := _METADATA_SUFFIX.search(stem):
        title = stem[:match.start()]
        if not title:
            break
        stem = title
    return original.with_name(f"{stem}_{result.bpm}BPM_{result.key_short}{original.suffix}")


def rename_file(original: Path, result: AnalysisResult) -> Path:
    """Rename a file in-place to include BPM and key. Returns the new path."""
    new_path = build_new_filename(original, result)
    if new_path == original:
        return original
    return _rename_with_asd(original, new_path)


def rename_file_to_stem(original: Path, new_stem: str) -> Path:
    """Rename a file to use a new stem, keeping its extension."""
    stem = sanitize_filename_stem(new_stem)
    new_path = original.with_name(f"{stem}{original.suffix}")
    if new_path == original:
        return original
    return _rename_with_asd(original, new_path)
