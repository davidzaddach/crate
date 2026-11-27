"""Write analysis results into audio file metadata tags (beats-cli compatible)."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from mutagen import File as MutagenFile
from mutagen.id3 import COMM, TBPM, TCOM, TCON, TKEY, TPE1, TXXX, ID3
from mutagen.mp3 import MP3
from mutagen.wave import WAVE

from crate.analysis.analyzer import AnalysisResult

SUPPORTED_ID3_EXTENSIONS = {".mp3"}
SUPPORTED_WAVE_EXTENSIONS = {".wav", ".wave"}
SUPPORTED_VORBIS_EXTENSIONS = {".flac", ".ogg", ".opus"}
SUPPORTED_MP4_EXTENSIONS = {".m4a", ".mp4", ".aac"}


def _clean_tag_list(tags: list[str] | None) -> list[str]:
    if not tags:
        return []
    out: list[str] = []
    for tag in tags:
        s = str(tag).strip()
        if s and s != "-":
            out.append(s)
    return out


def _genre_write_value(genres: list[str]) -> str:
    cleaned = _clean_tag_list(genres)
    return ", ".join(cleaned[:8]) if cleaned else ""


def _build_comment(result: AnalysisResult) -> str:
    parts = [f"BPM: {result.bpm}", f"Key: {result.key_full}"]
    genres = _clean_tag_list(result.genre_tags)
    moods = _clean_tag_list(result.mood_tags)
    instruments = _clean_tag_list(result.instrument_tags)
    if genres:
        parts.append(f"Genre: {', '.join(genres)}")
    if moods:
        parts.append(f"Mood: {', '.join(moods)}")
    if instruments:
        parts.append(f"Instruments: {', '.join(instruments)}")
    return " | ".join(parts)


def _norm_txxx_desc(desc: object) -> str:
    if desc is None:
        return ""
    if isinstance(desc, bytes):
        return desc.decode("latin-1", errors="replace").strip().lower()
    return str(desc).strip().lower()


def _apply_id3_frames(
    tags: ID3, result: AnalysisResult, *, meta: dict[str, str] | None = None
) -> None:
    tags.delall("TBPM")
    tags.add(TBPM(encoding=3, text=[str(result.bpm)]))
    tags.delall("TKEY")
    tags.add(TKEY(encoding=3, text=[result.key_full]))

    genres = _clean_tag_list(result.genre_tags)
    if genres:
        tags.delall("TCON")
        tags.add(TCON(encoding=3, text=[_genre_write_value(result.genre_tags)]))

    keep_txxx: list[tuple[int, str, list]] = []
    moods = _clean_tag_list(result.mood_tags)
    instruments = _clean_tag_list(result.instrument_tags)
    for frame in tags.getall("TXXX"):
        desc = _norm_txxx_desc(getattr(frame, "desc", ""))
        if desc == "mood" and moods:
            continue
        if desc == "instruments" and instruments:
            continue
        enc = int(getattr(frame, "encoding", 3) or 3)
        desc_raw = getattr(frame, "desc", "") or ""
        desc_s = (
            desc_raw.decode("latin-1", errors="replace")
            if isinstance(desc_raw, bytes)
            else str(desc_raw)
        )
        text = frame.text
        if text is None:
            text_list: list = []
        elif isinstance(text, str):
            text_list = [text]
        elif isinstance(text, (list, tuple)):
            text_list = list(text)
        else:
            text_list = [text]
        keep_txxx.append((enc, desc_s, text_list))

    tags.delall("TXXX")
    for enc, desc_s, text_list in keep_txxx:
        tags.add(TXXX(encoding=enc, desc=desc_s, text=text_list))
    if moods:
        tags.add(TXXX(encoding=3, desc="mood", text=[", ".join(moods)]))
    if instruments:
        tags.add(TXXX(encoding=3, desc="instruments", text=[", ".join(instruments)]))

    if meta:
        if meta.get("artist"):
            tags.delall("TPE1")
            tags.add(TPE1(encoding=3, text=[meta["artist"]]))
        if meta.get("composer"):
            tags.delall("TCOM")
            tags.add(TCOM(encoding=3, text=[meta["composer"]]))

    tags.add(COMM(encoding=3, lang="eng", desc="", text=[_build_comment(result)]))


def _write_id3_tags(
    audio_path: Path, result: AnalysisResult, *, meta: dict[str, str] | None = None
) -> bool:
    audio = MP3(str(audio_path))
    if audio.tags is None:
        audio.add_tags()
    tags: ID3 = audio.tags  # type: ignore[assignment]
    _apply_id3_frames(tags, result, meta=meta)
    audio.save()
    return True


def _write_wave_tags(
    audio_path: Path, result: AnalysisResult, *, meta: dict[str, str] | None = None
) -> bool:
    audio = WAVE(str(audio_path))
    if audio.tags is None:
        audio.add_tags()
    tags: ID3 = audio.tags  # type: ignore[assignment]
    _apply_id3_frames(tags, result, meta=meta)
    audio.save()
    return True


def _write_vorbis_tags(
    audio_path: Path, result: AnalysisResult, *, meta: dict[str, str] | None = None
) -> bool:
    audio = MutagenFile(str(audio_path))
    if audio is None or audio.tags is None:
        return False

    audio.tags["BPM"] = [str(result.bpm)]
    audio.tags["KEY"] = [result.key_full]
    audio.tags["COMMENT"] = [_build_comment(result)]

    genres = _clean_tag_list(result.genre_tags)
    if genres:
        audio.tags["GENRE"] = [_genre_write_value(result.genre_tags)]

    moods = _clean_tag_list(result.mood_tags)
    if moods:
        audio.tags["MOOD"] = [", ".join(moods)]

    instruments = _clean_tag_list(result.instrument_tags)
    if instruments:
        audio.tags["INSTRUMENTS"] = [", ".join(instruments)]

    if meta:
        if meta.get("artist"):
            audio.tags["ARTIST"] = [meta["artist"]]
        if meta.get("composer"):
            audio.tags["COMPOSER"] = [meta["composer"]]

    audio.save()
    return True


def _write_mp4_tags(
    audio_path: Path, result: AnalysisResult, *, meta: dict[str, str] | None = None
) -> bool:
    audio = MutagenFile(str(audio_path))
    if audio is None:
        return False
    if audio.tags is None:
        audio.add_tags()

    audio.tags["tmpo"] = [result.bpm]
    audio.tags["----:com.apple.iTunes:KEY"] = [result.key_full.encode("utf-8")]
    audio.tags["\xa9cmt"] = [_build_comment(result)]

    genres = _clean_tag_list(result.genre_tags)
    if genres:
        audio.tags["\xa9gen"] = [_genre_write_value(result.genre_tags)]

    moods = _clean_tag_list(result.mood_tags)
    if moods:
        audio.tags["----:com.apple.iTunes:MOOD"] = [
            ", ".join(moods).encode("utf-8")
        ]

    instruments = _clean_tag_list(result.instrument_tags)
    if instruments:
        audio.tags["----:com.apple.iTunes:INSTRUMENTS"] = [
            ", ".join(instruments).encode("utf-8")
        ]

    if meta:
        if meta.get("artist"):
            audio.tags["\xa9ART"] = [meta["artist"]]
        if meta.get("composer"):
            audio.tags["\xa9wrt"] = [meta["composer"]]

    audio.save()
    return True


def write_tags(
    audio_path: Path, result: AnalysisResult, *, meta: dict[str, str] | None = None
) -> bool:
    """Write analysis results as metadata tags into the audio file."""
    ext = audio_path.suffix.lower()
    if ext in SUPPORTED_ID3_EXTENSIONS:
        return _write_id3_tags(audio_path, result, meta=meta)
    if ext in SUPPORTED_WAVE_EXTENSIONS:
        return _write_wave_tags(audio_path, result, meta=meta)
    if ext in SUPPORTED_VORBIS_EXTENSIONS:
        return _write_vorbis_tags(audio_path, result, meta=meta)
    if ext in SUPPORTED_MP4_EXTENSIONS:
        return _write_mp4_tags(audio_path, result, meta=meta)
    return False


def write_finder_comment(audio_path: Path, result: AnalysisResult) -> None:
    """Write a macOS Finder comment for the file."""
    if sys.platform != "darwin":
        return
    comment = _build_comment(result).replace("\\", "\\\\").replace('"', '\\"')
    posix = str(audio_path.resolve())
    try:
        subprocess.run(
            [
                "osascript",
                "-e",
                f'tell application "Finder" to set comment of '
                f'(POSIX file "{posix}" as alias) to "{comment}"',
            ],
            capture_output=True,
            timeout=30,
        )
    except Exception:
        pass
