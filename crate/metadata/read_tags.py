"""Read ID3/Vorbis tags at import time (beats-cli compatible schema)."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path


@dataclass
class FileTags:
    artist: str = ""
    composer: str = ""
    bpm: int | None = None
    key: str = ""
    scale: str = ""
    genres: list[str] = field(default_factory=list)
    moods: list[str] = field(default_factory=list)
    instruments: list[str] = field(default_factory=list)

    def missing_fields(self) -> list[str]:
        missing: list[str] = []
        if self.bpm is None or self.bpm <= 0:
            missing.append("bpm")
        if not self.key or not self.scale:
            missing.append("key")
        if not self.genres:
            missing.append("genre")
        if not self.moods:
            missing.append("mood")
        return missing

    def present_fields(self) -> list[str]:
        present: list[str] = []
        if self.bpm is not None and self.bpm > 0:
            present.append("bpm")
        if self.key and self.scale:
            present.append("key")
        if self.genres:
            present.append("genre")
        if self.moods:
            present.append("mood")
        if self.instruments:
            present.append("instruments")
        return present


def _parse_bpm(value: str) -> int | None:
    value = value.strip()
    if not value:
        return None
    try:
        bpm = int(float(value))
        return bpm if bpm > 0 else None
    except ValueError:
        return None


def _parse_key_scale(value: str) -> tuple[str, str]:
    value = value.strip()
    if not value:
        return "", ""
    if " " in value:
        note, scale = value.split(None, 1)
        return note.strip(), scale.strip().lower()
    return value, ""


def _split_list(value: str) -> list[str]:
    if not value or value.strip() == "-":
        return []
    return [part.strip() for part in value.split(",") if part.strip() and part.strip() != "-"]


def read_tags(audio_path: Path) -> FileTags:
    """Read BPM, key, genre, mood, instruments from file tags."""
    from mutagen import File as MutagenFile

    tags = FileTags()
    try:
        audio = MutagenFile(str(audio_path), easy=False)
        if audio is None or audio.tags is None:
            return tags

        ext = audio_path.suffix.lower()
        raw: dict[str, str] = {
            "artist": "",
            "composer": "",
            "bpm": "",
            "key": "",
            "genre": "",
            "mood": "",
            "instruments": "",
        }

        if ext == ".mp3":
            t = audio.tags
            if t.get("TPE1"):
                raw["artist"] = str(t["TPE1"])
            if t.get("TCOM"):
                raw["composer"] = str(t["TCOM"])
            if t.get("TBPM"):
                raw["bpm"] = str(t["TBPM"])
            if t.get("TKEY"):
                raw["key"] = str(t["TKEY"])
            if t.get("TCON"):
                raw["genre"] = str(t["TCON"])
            for txxx in t.getall("TXXX"):
                if txxx.desc.lower() == "mood":
                    raw["mood"] = ", ".join(txxx.text)
                elif txxx.desc.lower() == "instruments":
                    raw["instruments"] = ", ".join(txxx.text)

        elif ext in {".flac", ".ogg", ".opus"}:
            t = audio.tags
            raw["artist"] = t.get("ARTIST", [""])[0] if t.get("ARTIST") else ""
            raw["composer"] = t.get("COMPOSER", [""])[0] if t.get("COMPOSER") else ""
            raw["bpm"] = t.get("BPM", [""])[0] if t.get("BPM") else ""
            raw["key"] = t.get("KEY", [""])[0] if t.get("KEY") else ""
            raw["genre"] = t.get("GENRE", [""])[0] if t.get("GENRE") else ""
            raw["mood"] = t.get("MOOD", [""])[0] if t.get("MOOD") else ""
            raw["instruments"] = (
                t.get("INSTRUMENTS", [""])[0] if t.get("INSTRUMENTS") else ""
            )

        elif ext in {".m4a", ".mp4", ".aac"}:
            t = audio.tags
            if t.get("\xa9ART"):
                raw["artist"] = t["\xa9ART"][0]
            if t.get("\xa9wrt"):
                raw["composer"] = t["\xa9wrt"][0]
            if t.get("tmpo"):
                raw["bpm"] = str(t["tmpo"][0])
            if t.get("\xa9gen"):
                raw["genre"] = t["\xa9gen"][0]
            key_tag = t.get("----:com.apple.iTunes:KEY")
            if key_tag:
                raw["key"] = bytes(key_tag[0]).decode("utf-8", errors="ignore")
            mood_tag = t.get("----:com.apple.iTunes:MOOD")
            if mood_tag:
                raw["mood"] = bytes(mood_tag[0]).decode("utf-8", errors="ignore")

        tags.artist = raw["artist"].strip()
        tags.composer = raw["composer"].strip()
        tags.bpm = _parse_bpm(raw["bpm"])
        tags.key, tags.scale = _parse_key_scale(raw["key"])
        tags.genres = _split_list(raw["genre"]) if raw["genre"] else []
        tags.moods = _split_list(raw["mood"])
        tags.instruments = _split_list(raw["instruments"])
    except Exception:
        pass

    return tags
