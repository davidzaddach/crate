"""Filter tracks from the library database."""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass

from crate.index.scanner import title_key_sql

SORT_COLUMNS = {
    "display_name": "display_name COLLATE NOCASE",
    "file_mtime": "file_mtime",
}


@dataclass
class QueryFilters:
    bpm_min: int | None = None
    bpm_max: int | None = None
    key: str | None = None
    scale: str | None = None
    genre: str | None = None
    mood: str | None = None
    format: str | None = None
    missing: str | None = None
    favorite: bool | None = None
    sort_by: str | None = None
    sort_dir: str = "asc"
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
    format: str = ""
    file_mtime: float | None = None
    favorite: bool = False
    notes: str = ""
    formats: list[str] | None = None


_DEDUPE_ORDER = """
    CASE LOWER(format) WHEN 'wav' THEN 0 WHEN 'mp3' THEN 1 ELSE 2 END,
    file_mtime DESC,
    id DESC
"""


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

    if filters.format:
        clauses.append("LOWER(format) = LOWER(?)")
        params.append(filters.format)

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


def _build_order(filters: QueryFilters) -> str:
    sort_by = filters.sort_by if filters.sort_by in SORT_COLUMNS else "display_name"
    column = SORT_COLUMNS[sort_by]
    direction = "DESC" if filters.sort_dir.lower() == "desc" else "ASC"
    return f"ORDER BY {column} {direction}"


def count_query_tracks(conn: sqlite3.Connection, filters: QueryFilters) -> int:
    where, params = _build_where(filters)
    title_key = title_key_sql("display_name")
    row = conn.execute(
        f"""
        SELECT COUNT(*) AS c FROM (
            SELECT {title_key} AS title_key
            FROM tracks
            {where}
            GROUP BY title_key
        )
        """,
        params,
    ).fetchone()
    return int(row["c"])


def _parse_formats(row: sqlite3.Row) -> list[str]:
    raw = row["formats"] if "formats" in row.keys() else ""
    if not raw:
        fmt = (row["format"] or "").upper()
        return [fmt] if fmt else []
    order = {"WAV": 0, "MP3": 1}
    seen: set[str] = set()
    parsed: list[str] = []
    for part in str(raw).split(","):
        fmt = part.strip().upper()
        if fmt and fmt not in seen:
            seen.add(fmt)
            parsed.append(fmt)
    return sorted(parsed, key=lambda value: order.get(value, 9))


def row_to_track(row: sqlite3.Row) -> TrackRow:
    key = row["key"] or ""
    scale = row["scale"] or ""
    key_full = f"{key} {scale}".strip() if key else ""
    formats = _parse_formats(row)
    return TrackRow(
        id=int(row["id"]),
        display_name=row["display_name"],
        bpm=row["bpm"],
        key_full=key_full,
        genres=json.loads(row["genres"] or "[]"),
        moods=json.loads(row["moods"] or "[]"),
        metadata_source=row["metadata_source"],
        path=row["path"],
        format=row["format"] or "",
        file_mtime=float(row["file_mtime"]) if row["file_mtime"] is not None else None,
        favorite=bool(row["favorite"]),
        notes=row["notes"] or "",
        formats=formats,
    )


def query_tracks(conn: sqlite3.Connection, filters: QueryFilters) -> list[TrackRow]:
    where, params = _build_where(filters)
    limit_sql = f"LIMIT {int(filters.limit)}" if filters.limit else ""
    offset_sql = f"OFFSET {int(filters.offset)}" if filters.offset else ""

    order = _build_order(filters)
    title_key = title_key_sql("display_name")
    title_key_tracks = title_key_sql("tracks.display_name")
    title_key_t2 = title_key_sql("t2.display_name")
    sql = f"""
        SELECT id, path, display_name, bpm, key, scale, genres, moods,
               metadata_source, format, file_mtime, favorite, notes, formats
        FROM (
            SELECT id, path, display_name, bpm, key, scale, genres, moods,
                   metadata_source, format, file_mtime, favorite, notes,
                   (
                       SELECT GROUP_CONCAT(DISTINCT UPPER(t2.format))
                       FROM tracks t2
                       WHERE {title_key_t2} = {title_key_tracks}
                         AND t2.format != ''
                   ) AS formats,
                   ROW_NUMBER() OVER (
                       PARTITION BY {title_key}
                       ORDER BY {_DEDUPE_ORDER}
                   ) AS _rn
            FROM tracks
            {where}
        )
        WHERE _rn = 1
        {order}
        {limit_sql}
        {offset_sql}
    """

    rows = conn.execute(sql, params).fetchall()
    return [row_to_track(row) for row in rows]
