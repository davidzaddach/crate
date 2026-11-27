"""Resolve song groups (WAV + MP3 with the same normalized title)."""

from __future__ import annotations

import json
import sqlite3

from crate.analysis.analyzer import AnalysisResult
from crate.index.db import get_track_by_id
from crate.index.scanner import song_group_key


def group_key_for_row(row: sqlite3.Row) -> str:
    stored = row["song_group_key"] if "song_group_key" in row.keys() else ""
    if stored:
        return stored
    return song_group_key(row["display_name"])


def resolve_song_group_track_ids(
    conn: sqlite3.Connection, track_ids: list[int]
) -> list[int]:
    """Expand track IDs to all formats sharing the same song group key."""
    group_keys: set[str] = set()
    for track_id in track_ids:
        row = get_track_by_id(conn, track_id)
        if row is not None:
            group_keys.add(group_key_for_row(row))
    if not group_keys:
        return []

    grouped: list[int] = []
    for row in conn.execute("SELECT id, display_name, song_group_key FROM tracks"):
        if group_key_for_row(row) in group_keys:
            grouped.append(int(row["id"]))
    return sorted(set(grouped))


def track_row_to_analysis(row: sqlite3.Row) -> AnalysisResult | None:
    if row["bpm"] is None or not row["key"] or not row["scale"]:
        return None
    return AnalysisResult(
        bpm=int(row["bpm"]),
        key=row["key"],
        scale=row["scale"],
        key_strength=float(row["key_strength"] or 0.0),
        genre_tags=json.loads(row["genres"] or "[]"),
        mood_tags=json.loads(row["moods"] or "[]"),
        instrument_tags=json.loads(row["instruments"] or "[]"),
    )
