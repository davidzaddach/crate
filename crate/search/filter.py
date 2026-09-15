"""Filter tracks from the library database."""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass


@dataclass
class QueryFilters:
    bpm_min: int | None = None
    bpm_max: int | None = None
    key: str | None = None
    scale: str | None = None
    genre: str | None = None
    mood: str | None = None
    missing: str | None = None
    favorite: bool | None = None
    limit: int | None = None
    offset: int | None = None


@dataclass
class TrackRow:
    id: int
    display_name: str
    bpm: int | None
    key_full: str
    genres: list[str]
    moods: list[str]
    metadata_source: str
    path: str
    favorite: bool = False


def parse_key_option(value: str) -> tuple[str | None, str | None]:
    """Parse 'A minor' or 'C major' into note + scale."""
    value = value.strip()
    if not value:
        return None, None
    if " " in value:
        note, scale = value.split(None, 1)
        return note.strip(), scale.strip().lower()
    return value, None


def _build_where(filters: QueryFilters) -> tuple[str, list[object]]:
    clauses: list[str] = []
    params: list[object] = []

    if filters.bpm_min is not None:
        clauses.append("bpm >= ?")
        params.append(filters.bpm_min)
    if filters.bpm_max is not None:
        clauses.append("bpm <= ?")
        params.append(filters.bpm_max)

    key_note, key_scale = filters.key, filters.scale
    if filters.key and not filters.scale and " " in filters.key:
        key_note, key_scale = parse_key_option(filters.key)

    if key_note:
        clauses.append("LOWER(key) = LOWER(?)")
        params.append(key_note)
    if key_scale:
        clauses.append("LOWER(scale) = LOWER(?)")
        params.append(key_scale)

    if filters.genre:
        clauses.append("LOWER(genres) LIKE ?")
        params.append(f"%{filters.genre.lower()}%")

    if filters.mood:
        clauses.append("LOWER(moods) LIKE ?")
        params.append(f"%{filters.mood.lower()}%")

    if filters.missing == "bpm":
        clauses.append("(bpm IS NULL OR bpm <= 0)")
    elif filters.missing == "key":
        clauses.append("(key IS NULL OR key = '' OR scale IS NULL OR scale = '')")
    elif filters.missing == "genre":
        clauses.append("(genres IS NULL OR genres = '[]')")
    elif filters.missing == "mood":
        clauses.append("(moods IS NULL OR moods = '[]')")

    if filters.favorite is True:
        clauses.append("favorite = 1")

    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    return where, params


def count_query_tracks(conn: sqlite3.Connection, filters: QueryFilters) -> int:
    where, params = _build_where(filters)
    row = conn.execute(f"SELECT COUNT(*) AS c FROM tracks {where}", params).fetchone()
    return int(row["c"])


def row_to_track(row: sqlite3.Row) -> TrackRow:
    key = row["key"] or ""
    scale = row["scale"] or ""
    key_full = f"{key} {scale}".strip() if key else ""
    return TrackRow(
        id=int(row["id"]),
        display_name=row["display_name"],
        bpm=row["bpm"],
        key_full=key_full,
        genres=json.loads(row["genres"] or "[]"),
        moods=json.loads(row["moods"] or "[]"),
        metadata_source=row["metadata_source"],
        path=row["path"],
        favorite=bool(row["favorite"]),
    )


def query_tracks(conn: sqlite3.Connection, filters: QueryFilters) -> list[TrackRow]:
    where, params = _build_where(filters)
    limit_sql = f"LIMIT {int(filters.limit)}" if filters.limit else ""
    offset_sql = f"OFFSET {int(filters.offset)}" if filters.offset else ""

    sql = f"""
        SELECT id, path, display_name, bpm, key, scale, genres, moods,
               metadata_source, favorite
        FROM tracks
        {where}
        ORDER BY display_name COLLATE NOCASE
        {limit_sql}
        {offset_sql}
    """

    rows = conn.execute(sql, params).fetchall()
    return [row_to_track(row) for row in rows]
