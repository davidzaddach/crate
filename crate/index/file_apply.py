"""Apply beat-analyzer-style tag writes and renames to library files."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from crate.index.db import get_track_by_id, upsert_track
from crate.index.reanalyze import _missing_in_db, reanalyze_track, track_metadata_from_row
from crate.index.scanner import song_group_key
from crate.metadata.remove_tags import clear_finder_comment, remove_tags
from crate.index.renamer import rename_file, rename_file_to_stem
from crate.index.song_groups import resolve_song_group_track_ids, track_row_to_analysis
from crate.metadata.write_tags import write_finder_comment, write_tags


def _update_track_path(conn: sqlite3.Connection, track_id: int, path: Path) -> None:
    stat = path.stat()
    conn.execute(
        """
        UPDATE tracks
        SET path = ?, display_name = ?, file_mtime = ?, song_group_key = ?
        WHERE id = ?
        """,
        (
            str(path.resolve()),
            path.name,
            stat.st_mtime,
            song_group_key(path.name),
            track_id,
        ),
    )


def _iter_group_files(
    conn: sqlite3.Connection, track_ids: list[int]
) -> tuple[list[int], list[str]]:
    expanded = resolve_song_group_track_ids(conn, track_ids)
    errors: list[str] = []
    return expanded, errors


def _normalize_tag_meta(tag_meta: dict[str, str] | None) -> dict[str, str]:
    if not tag_meta:
        return {}
    out: dict[str, str] = {}
    for key in ("artist", "composer"):
        value = str(tag_meta.get(key) or "").strip()
        if value:
            out[key] = value
    return out


def _tag_meta_for_row(
    row: sqlite3.Row, tag_meta: dict[str, str] | None
) -> dict[str, str]:
    """Merge selection-bar overrides with per-track artist/composer from the DB."""
    merged = _normalize_tag_meta(tag_meta)
    if "artist" not in merged:
        artist = (row["artist"] or "").strip()
        if artist:
            merged["artist"] = artist
    if "composer" not in merged:
        composer = (row["composer"] or "").strip()
        if composer:
            merged["composer"] = composer
    return merged


def _update_track_tag_meta(
    conn: sqlite3.Connection,
    track_id: int,
    meta: dict[str, str],
) -> None:
    if not meta:
        return
    row = get_track_by_id(conn, track_id)
    if row is None:
        return
    group_key = row["song_group_key"] or song_group_key(row["display_name"])
    sets: list[str] = []
    params: list[object] = []
    for field in ("artist", "composer"):
        if field in meta:
            sets.append(f"{field} = ?")
            params.append(meta[field])
    if not sets:
        return
    params.append(group_key)
    conn.execute(
        f"UPDATE tracks SET {', '.join(sets)} WHERE song_group_key = ?",
        params,
    )


def manual_rename_track_stem(
    conn: sqlite3.Connection, track_ids: list[int], new_stem: str
) -> dict[str, int | list[str]]:
    expanded, _ = _iter_group_files(conn, track_ids)
    renamed = 0
    errors: list[str] = []

    for track_id in expanded:
        row = get_track_by_id(conn, track_id)
        if row is None:
            continue
        path = Path(row["path"])
        if not path.is_file():
            errors.append(f"Missing file: {path.name}")
            continue
        try:
            new_path = rename_file_to_stem(path, new_stem)
            if new_path != path:
                _update_track_path(conn, track_id, new_path)
                renamed += 1
        except Exception as exc:
            errors.append(f"{path.name}: {exc}")

    conn.commit()
    return {
        "processed": len(expanded),
        "renamed": renamed,
        "errors": errors,
    }


def analyze_tags_for_tracks(
    conn: sqlite3.Connection,
    track_ids: list[int],
    *,
    tag_meta: dict[str, str] | None = None,
) -> dict[str, int | list[str]]:
    expanded, _ = _iter_group_files(conn, track_ids)
    analyzed = 0
    skipped = 0
    errors: list[str] = []

    for track_id in expanded:
        row = get_track_by_id(conn, track_id)
        if row is None:
            continue
        path = Path(row["path"])
        if not path.is_file():
            errors.append(f"Missing file: {path.name}")
            continue
        meta = track_metadata_from_row(row)
        fields = _missing_in_db(meta)
        if not fields:
            skipped += 1
            continue
        try:
            updated = reanalyze_track(meta, fields)
            file_created = row["file_created_at"]
            created = float(file_created) if file_created is not None else None
            upsert_track(conn, updated, float(row["file_mtime"]), created)
            analyzed += 1
        except Exception as exc:
            errors.append(f"{path.name}: {exc}")

    conn.commit()
    saved = save_tags_to_files(conn, track_ids, tag_meta=tag_meta)
    errors.extend(saved.get("errors") or [])
    return {
        "processed": len(expanded),
        "analyzed": analyzed,
        "skipped": skipped,
        "tagged": int(saved.get("tagged") or 0),
        "errors": errors,
    }


def save_tags_to_files(
    conn: sqlite3.Connection,
    track_ids: list[int],
    *,
    tag_meta: dict[str, str] | None = None,
) -> dict[str, int | list[str]]:
    expanded, _ = _iter_group_files(conn, track_ids)
    tagged = 0
    skipped = 0
    errors: list[str] = []

    for track_id in expanded:
        row = get_track_by_id(conn, track_id)
        if row is None:
            continue
        path = Path(row["path"])
        if not path.is_file():
            errors.append(f"Missing file: {path.name}")
            continue
        result = track_row_to_analysis(row)
        if result is None:
            skipped += 1
            errors.append(f"Missing BPM/key: {path.name}")
            continue
        file_meta = _tag_meta_for_row(row, tag_meta)
        try:
            if write_tags(path, result, meta=file_meta or None):
                write_finder_comment(path, result)
                _update_track_tag_meta(conn, track_id, file_meta)
                tagged += 1
            else:
                skipped += 1
                errors.append(f"Unsupported format: {path.name}")
        except Exception as exc:
            errors.append(f"{path.name}: {exc}")

    conn.commit()
    return {
        "processed": len(expanded),
        "tagged": tagged,
        "skipped": skipped,
        "errors": errors,
    }


def rename_track_files(conn: sqlite3.Connection, track_ids: list[int]) -> dict[str, int | list[str]]:
    expanded, _ = _iter_group_files(conn, track_ids)
    renamed = 0
    skipped = 0
    errors: list[str] = []

    for track_id in expanded:
        row = get_track_by_id(conn, track_id)
        if row is None:
            continue
        path = Path(row["path"])
        if not path.is_file():
            errors.append(f"Missing file: {path.name}")
            continue
        result = track_row_to_analysis(row)
        if result is None:
            skipped += 1
            errors.append(f"Missing BPM/key: {path.name}")
            continue
        try:
            new_path = rename_file(path, result)
            if new_path != path:
                _update_track_path(conn, track_id, new_path)
                renamed += 1
        except Exception as exc:
            errors.append(f"{path.name}: {exc}")

    conn.commit()
    return {
        "processed": len(expanded),
        "renamed": renamed,
        "skipped": skipped,
        "errors": errors,
    }


def save_changes_to_files(
    conn: sqlite3.Connection,
    track_ids: list[int],
    *,
    tag_meta: dict[str, str] | None = None,
) -> dict[str, int | list[str]]:
    expanded, _ = _iter_group_files(conn, track_ids)
    tagged = 0
    renamed = 0
    skipped = 0
    errors: list[str] = []

    for track_id in expanded:
        row = get_track_by_id(conn, track_id)
        if row is None:
            continue
        path = Path(row["path"])
        if not path.is_file():
            errors.append(f"Missing file: {path.name}")
            continue
        result = track_row_to_analysis(row)
        if result is None:
            skipped += 1
            errors.append(f"Missing BPM/key: {path.name}")
            continue
        file_meta = _tag_meta_for_row(row, tag_meta)
        try:
            if write_tags(path, result, meta=file_meta or None):
                _update_track_tag_meta(conn, track_id, file_meta)
                tagged += 1
            else:
                errors.append(f"Could not write tags: {path.name}")
            new_path = rename_file(path, result)
            if new_path != path:
                _update_track_path(conn, track_id, new_path)
                path = new_path
                renamed += 1
            write_finder_comment(path, result)
        except Exception as exc:
            errors.append(f"{path.name}: {exc}")

    conn.commit()
    return {
        "processed": len(expanded),
        "tagged": tagged,
        "renamed": renamed,
        "skipped": skipped,
        "errors": errors,
    }


def remove_tags_from_files(
    conn: sqlite3.Connection, track_ids: list[int]
) -> dict[str, int | list[str]]:
    expanded, _ = _iter_group_files(conn, track_ids)
    removed = 0
    errors: list[str] = []

    for track_id in expanded:
        row = get_track_by_id(conn, track_id)
        if row is None:
            continue
        path = Path(row["path"])
        if not path.is_file():
            errors.append(f"Missing file: {path.name}")
            continue
        try:
            if remove_tags(path):
                clear_finder_comment(path)
                _update_track_tag_meta(conn, track_id, {"artist": "", "composer": ""})
                removed += 1
            else:
                errors.append(f"Could not remove tags: {path.name}")
        except Exception as exc:
            errors.append(f"{path.name}: {exc}")

    conn.commit()
    return {
        "processed": len(expanded),
        "removed": removed,
        "errors": errors,
    }
