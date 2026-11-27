"""Hybrid import: file tags into DB fields, Essentia for gaps."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

from crate.analysis.analyzer import AnalysisResult, analyze_bpm_key, analyze_genre_mood
from crate.index.scanner import normalize_file_format
from crate.metadata.read_tags import FileTags, read_tags
from crate.models.track_metadata import TrackMetadata


def _needs_ml(fields: list[str]) -> bool:
    return any(f in fields for f in ("genre", "mood"))


def _apply_analysis(
    meta: TrackMetadata,
    result: AnalysisResult,
    fields: list[str],
) -> None:
    if "bpm" in fields and result.bpm > 0:
        meta.bpm = result.bpm
        meta.fields_from_analysis.append("bpm")
    if "key" in fields and result.key and result.scale:
        meta.key = result.key
        meta.scale = result.scale
        meta.key_strength = result.key_strength
        meta.fields_from_analysis.append("key")
    if "genre" in fields and result.genre_tags:
        meta.genres = list(result.genre_tags)
        meta.fields_from_analysis.append("genre")
    if "mood" in fields and result.mood_tags:
        meta.moods = list(result.mood_tags)
        meta.fields_from_analysis.append("mood")
    if result.instrument_tags and not meta.instruments:
        meta.instruments = list(result.instrument_tags)
        if "instruments" not in meta.fields_from_analysis:
            meta.fields_from_analysis.append("instruments")


def _apply_tags(meta: TrackMetadata, tags: FileTags) -> None:
    if tags.artist:
        meta.artist = tags.artist
    if tags.composer:
        meta.composer = tags.composer
    if tags.bpm is not None and tags.bpm > 0:
        meta.bpm = tags.bpm
        meta.fields_from_tags.append("bpm")
    if tags.key and tags.scale:
        meta.key = tags.key
        meta.scale = tags.scale
        meta.fields_from_tags.append("key")
    if tags.genres:
        meta.genres = list(tags.genres)
        meta.fields_from_tags.append("genre")
    if tags.moods:
        meta.moods = list(tags.moods)
        meta.fields_from_tags.append("mood")
    if tags.instruments:
        meta.instruments = list(tags.instruments)
        meta.fields_from_tags.append("instruments")


def import_track_metadata(
    audio_path: Path,
    *,
    use_ml: bool = True,
) -> TrackMetadata:
    """Import metadata for one track using hybrid tag + analysis strategy."""
    path = audio_path.resolve()
    if not path.is_file():
        raise FileNotFoundError(f"Audio file not found: {path}")

    tags = read_tags(path)
    missing = tags.missing_fields()

    meta = TrackMetadata(
        path=str(path),
        display_name=path.name,
        format=normalize_file_format(path),
        fields_from_tags=[],
        fields_from_analysis=[],
    )
    _apply_tags(meta, tags)

    if missing:
        result = analyze_bpm_key(path)
        bpm_key_fields = [f for f in missing if f in ("bpm", "key")]
        if bpm_key_fields:
            _apply_analysis(meta, result, bpm_key_fields)

        ml_fields = [f for f in missing if f in ("genre", "mood")]
        if ml_fields and use_ml:
            result = analyze_genre_mood(path, result)
            _apply_analysis(meta, result, ml_fields)
            if result.instrument_tags and not meta.instruments:
                meta.instruments = list(result.instrument_tags)
                meta.fields_from_analysis.append("instruments")

        meta.analyzed_at = datetime.now(timezone.utc)

    if meta.fields_from_tags and meta.fields_from_analysis:
        meta.metadata_source = "hybrid"
    elif meta.fields_from_tags:
        meta.metadata_source = "file_tags"
    else:
        meta.metadata_source = "analysis"

    return meta
