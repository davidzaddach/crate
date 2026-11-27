"""Album tracklists — ordered beats per album."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from typing import Any

from crate.search.filter import _DEDUPE_ORDER, _parse_formats

ACTIVE_ALBUM_KEY = "active_album_id"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def album_label(name: str, artist: str = "") -> str:
    artist = (artist or "").strip()
    name = (name or "").strip()
    if artist and name:
        return f"{artist} — {name}"
    return artist or name or "Untitled"


def _track_summary(row: sqlite3.Row) -> dict[str, Any]:
    key = row["key"] or ""
    scale = row["scale"] or ""
    genres = json.loads(row["genres"] or "[]")
    moods = json.loads(row["moods"] or "[]")
    instruments = json.loads(row["instruments"] or "[]")
    formats = _parse_formats(row)
    file_format = (row["format"] or "").upper()
    return {
        "id": int(row["id"]),
        "display_name": row["display_name"],
        "bpm": row["bpm"],
        "key": f"{key} {scale}".strip() if key else "",
        "genres": genres,
        "moods": moods,
        "instruments": instruments,
        "genre": ", ".join(genres[:2]) if genres else "",
        "mood": ", ".join(moods[:2]) if moods else "",
        "instruments_label": ", ".join(instruments[:2]) if instruments else "",
        "favorite": bool(row["favorite"]) if "favorite" in row.keys() else False,
        "notes": row["notes"] or "" if "notes" in row.keys() else "",
        "format": file_format,
        "formats": formats,
    }


def get_active_album_id(conn: sqlite3.Connection) -> int | None:
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (ACTIVE_ALBUM_KEY,)
    ).fetchone()
    if row is None:
        return None
    try:
        album_id = int(row["value"])
    except (TypeError, ValueError):
        return None
    exists = conn.execute("SELECT id FROM albums WHERE id = ?", (album_id,)).fetchone()
    return album_id if exists else None


def set_active_album_id(conn: sqlite3.Connection, album_id: int) -> None:
    if conn.execute("SELECT id FROM albums WHERE id = ?", (album_id,)).fetchone() is None:
        return
    conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (ACTIVE_ALBUM_KEY, str(album_id)),
    )
    conn.commit()


def list_albums(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    from crate.index.inbox import get_inbox_album_id

    inbox_id = get_inbox_album_id(conn)
    rows = conn.execute(
        """
        SELECT a.*,
               (
                   SELECT COUNT(DISTINCT t.song_group_key)
                   FROM album_tracks at
                   JOIN tracks t ON t.id = at.track_id
                   WHERE at.album_id = a.id
               ) AS track_count
        FROM albums a
        ORDER BY a.updated_at DESC, a.name COLLATE NOCASE
        """
    ).fetchall()
    albums = [
        {
            "id": int(row["id"]),
            "name": row["name"],
            "artist": row["artist"] or "",
            "notes": row["notes"] or "",
            "label": album_label(row["name"], row["artist"] or ""),
            "track_count": int(row["track_count"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "is_inbox": inbox_id is not None and int(row["id"]) == inbox_id,
        }
        for row in rows
    ]
    albums.sort(
        key=lambda album: (
            0 if album["is_inbox"] else 1,
            album["label"].lower(),
        )
    )
    return albums


def create_album(
    conn: sqlite3.Connection,
    name: str,
    artist: str | None = None,
    notes: str | None = None,
) -> dict[str, Any]:
    now = _now()
    cur = conn.execute(
        "INSERT INTO albums (name, artist, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        (name.strip(), (artist or "").strip() or None, (notes or "").strip() or None, now, now),
    )
    conn.commit()
    album_id = int(cur.lastrowid)
    set_active_album_id(conn, album_id)
    return get_album(conn, album_id)  # type: ignore[return-value]


def update_album(
    conn: sqlite3.Connection,
    album_id: int,
    *,
    name: str | None = None,
    artist: str | None = None,
    notes: str | None = None,
) -> dict[str, Any] | None:
    row = conn.execute("SELECT id FROM albums WHERE id = ?", (album_id,)).fetchone()
    if row is None:
        return None
    conn.execute(
        """
        UPDATE albums SET
            name = COALESCE(?, name),
            artist = COALESCE(?, artist),
            notes = COALESCE(?, notes),
            updated_at = ?
        WHERE id = ?
        """,
        (
            name.strip() if name else None,
            artist.strip() if artist is not None else None,
            notes.strip() if notes is not None else None,
            _now(),
            album_id,
        ),
    )
    conn.commit()
    return get_album(conn, album_id)


def get_album(conn: sqlite3.Connection, album_id: int) -> dict[str, Any] | None:
    album = conn.execute("SELECT * FROM albums WHERE id = ?", (album_id,)).fetchone()
    if album is None:
        return None

    tracks = list_album_tracks(conn, album_id)
    return {
        "id": int(album["id"]),
        "name": album["name"],
        "artist": album["artist"] or "",
        "notes": album["notes"] or "",
        "label": album_label(album["name"], album["artist"] or ""),
        "created_at": album["created_at"],
        "updated_at": album["updated_at"],
        "tracks": tracks,
        "track_count": len(tracks),
    }


def list_album_tracks(conn: sqlite3.Connection, album_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        f"""
        SELECT album_track_id, position, added_at, id, path, display_name,
               bpm, key, scale, genres, moods, instruments, format, song_group_key, formats, favorite, notes
        FROM (
            SELECT at.id AS album_track_id,
                   MIN(at.position) OVER (PARTITION BY t.song_group_key) AS position,
                   at.added_at,
                   t.id, t.path, t.display_name, t.bpm, t.key, t.scale,
                   t.genres, t.moods, t.instruments, t.format, t.song_group_key, t.favorite, t.notes,
                   (
                       SELECT GROUP_CONCAT(DISTINCT UPPER(t2.format))
                       FROM tracks t2
                       WHERE t2.song_group_key = t.song_group_key
                         AND t2.format != '' AND t2.file_missing = 0
                   ) AS formats,
                   ROW_NUMBER() OVER (
                       PARTITION BY t.song_group_key
                       ORDER BY at.position, at.id
                   ) AS _rn
            FROM album_tracks at
            JOIN tracks member ON member.id = at.track_id
            JOIN tracks t ON t.id = (
                SELECT id FROM tracks
                WHERE song_group_key = member.song_group_key
                ORDER BY {_DEDUPE_ORDER}
                LIMIT 1
            )
            WHERE at.album_id = ?
        )
        WHERE _rn = 1
        ORDER BY position, album_track_id
        """,
        (album_id,),
    ).fetchall()

    results: list[dict[str, Any]] = []
    for row in rows:
        track = _track_summary(row)
        track["album_track_id"] = int(row["album_track_id"])
        track["position"] = int(row["position"])
        track["added_at"] = row["added_at"]
        results.append(track)
    return results


def _renumber_album(conn: sqlite3.Connection, album_id: int) -> None:
    rows = conn.execute(
        """
        SELECT id FROM album_tracks
        WHERE album_id = ?
        ORDER BY position, added_at, id
        """,
        (album_id,),
    ).fetchall()
    for index, row in enumerate(rows, start=1):
        conn.execute(
            "UPDATE album_tracks SET position = ? WHERE id = ?",
            (index, int(row["id"])),
        )


def add_track_to_album(
    conn: sqlite3.Connection,
    album_id: int,
    track_id: int,
    position: int | None = None,
    *,
    clear_inbox: bool = True,
) -> dict[str, Any] | None:
    if conn.execute("SELECT id FROM albums WHERE id = ?", (album_id,)).fetchone() is None:
        return None
    if conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone() is None:
        return None

    existing = conn.execute(
        """
        SELECT at.id FROM album_tracks at
        JOIN tracks t ON t.id = at.track_id
        JOIN tracks t_new ON t_new.id = ?
        WHERE at.album_id = ? AND t.song_group_key = t_new.song_group_key
        """,
        (track_id, album_id),
    ).fetchone()
    if existing:
        return {
            "ok": True,
            "already_exists": True,
            "album_track_id": int(existing["id"]),
        }

    count_row = conn.execute(
        "SELECT COUNT(*) AS c FROM album_tracks WHERE album_id = ?", (album_id,)
    ).fetchone()
    track_count = int(count_row["c"])
    if position is None or position < 1 or position > track_count + 1:
        insert_pos = track_count + 1
    else:
        insert_pos = position
        conn.execute(
            """
            UPDATE album_tracks SET position = position + 1
            WHERE album_id = ? AND position >= ?
            """,
            (album_id, insert_pos),
        )

    group_row = conn.execute(
        "SELECT song_group_key FROM tracks WHERE id = ?", (track_id,)
    ).fetchone()
    group_key = group_row["song_group_key"] if group_row else ""

    cur = conn.execute(
        """
        INSERT INTO album_tracks (album_id, track_id, position, added_at)
        VALUES (?, ?, ?, ?)
        """,
        (album_id, track_id, insert_pos, _now()),
    )
    conn.execute("UPDATE albums SET updated_at = ? WHERE id = ?", (_now(), album_id))
    conn.commit()
    set_active_album_id(conn, album_id)

    from crate.index.inbox import get_inbox_album_id, remove_from_inbox_if_present

    inbox_id = get_inbox_album_id(conn)
    if clear_inbox and inbox_id is not None and album_id != inbox_id and group_key:
        remove_from_inbox_if_present(conn, group_key)

    return {
        "ok": True,
        "already_exists": False,
        "album_track_id": int(cur.lastrowid),
        "position": insert_pos,
    }


def add_tracks_to_album(
    conn: sqlite3.Connection,
    album_id: int,
    track_ids: list[int],
    *,
    position: int | None = None,
    clear_inbox: bool = True,
) -> dict[str, Any] | None:
    if conn.execute("SELECT id FROM albums WHERE id = ?", (album_id,)).fetchone() is None:
        return None

    added = 0
    skipped = 0
    album_track_ids: list[int] = []
    ordered_ids = list(reversed(track_ids)) if position == 1 and len(track_ids) > 1 else track_ids
    for track_id in ordered_ids:
        result = add_track_to_album(conn, album_id, track_id, position=position, clear_inbox=clear_inbox)
        if result is None:
            skipped += 1
        elif result.get("already_exists"):
            skipped += 1
        else:
            added += 1
            album_track_ids.append(int(result["album_track_id"]))

    return {
        "added": added,
        "skipped": skipped,
        "total": len(track_ids),
        "album_track_ids": album_track_ids,
    }


def transfer_album_track(
    conn: sqlite3.Connection,
    album_track_id: int,
    target_album_id: int,
    *,
    copy: bool = False,
    position: int | None = None,
) -> dict[str, Any] | None:
    """Move or copy a tracklist entry to another album."""
    row = conn.execute(
        """
        SELECT at.album_id, at.track_id, t.song_group_key
        FROM album_tracks at
        JOIN tracks t ON t.id = at.track_id
        WHERE at.id = ?
        """,
        (album_track_id,),
    ).fetchone()
    if row is None:
        return None
    if conn.execute("SELECT id FROM albums WHERE id = ?", (target_album_id,)).fetchone() is None:
        return None

    source_album_id = int(row["album_id"])
    track_id = int(row["track_id"])
    group_key = row["song_group_key"] or ""
    if source_album_id == target_album_id:
        return {
            "ok": True,
            "already_exists": True,
            "album_track_id": album_track_id,
            "source_album_id": source_album_id,
            "target_album_id": target_album_id,
            "copied": copy,
        }

    result = add_track_to_album(conn, target_album_id, track_id, position=position, clear_inbox=False)
    if result is None:
        return None

    if copy:
        return {
            **result,
            "source_album_id": source_album_id,
            "target_album_id": target_album_id,
            "copied": True,
        }

    source_remains = conn.execute(
        "SELECT 1 FROM album_tracks WHERE id = ?", (album_track_id,)
    ).fetchone()
    if source_remains and not remove_track_from_album(conn, album_track_id):
        if not result.get("already_exists") and group_key:
            remove_song_group_from_album(conn, target_album_id, group_key)
        return None

    return {
        **result,
        "already_exists": False,
        "source_album_id": source_album_id,
        "target_album_id": target_album_id,
        "copied": False,
        "moved": True,
    }


def remove_song_group_from_album(
    conn: sqlite3.Connection,
    album_id: int,
    song_group_key: str,
) -> bool:
    if not song_group_key:
        return False
    if conn.execute("SELECT id FROM albums WHERE id = ?", (album_id,)).fetchone() is None:
        return False
    had_transaction = conn.in_transaction
    cur = conn.execute(
        """
        DELETE FROM album_tracks
        WHERE album_id = ? AND track_id IN (
            SELECT id FROM tracks WHERE song_group_key = ?
        )
        """,
        (album_id, song_group_key),
    )
    if cur.rowcount <= 0:
        if not had_transaction:
            conn.rollback()  # Release the write lock from the empty DELETE.
        return False
    _renumber_album(conn, album_id)
    conn.execute("UPDATE albums SET updated_at = ? WHERE id = ?", (_now(), album_id))
    conn.commit()
    return True


def remove_tracks_from_album(
    conn: sqlite3.Connection,
    album_id: int,
    track_ids: list[int],
) -> dict[str, int | list[dict[str, int]]]:
    from crate.index.db import get_track_by_id
    from crate.index.scanner import song_group_key

    removed = 0
    snapshots: list[dict[str, int]] = []
    seen_groups: set[str] = set()

    for track_id in track_ids:
        row = get_track_by_id(conn, track_id)
        if row is None:
            continue
        group_key = row["song_group_key"] or song_group_key(row["display_name"])
        if not group_key or group_key in seen_groups:
            continue

        at_row = conn.execute(
            """
            SELECT at.position, t.id AS track_id
            FROM album_tracks at
            JOIN tracks t ON t.id = at.track_id
            WHERE at.album_id = ? AND t.song_group_key = ?
            ORDER BY at.position, at.id
            LIMIT 1
            """,
            (album_id, group_key),
        ).fetchone()
        if at_row is None:
            continue

        seen_groups.add(group_key)
        if remove_song_group_from_album(conn, album_id, group_key):
            removed += 1
            snapshots.append(
                {
                    "album_id": album_id,
                    "track_id": int(at_row["track_id"]),
                    "position": int(at_row["position"]),
                }
            )

    return {"removed": removed, "snapshots": snapshots}


def remove_tracks_from_all_albums(
    conn: sqlite3.Connection,
    track_ids: list[int],
) -> dict[str, int | list[dict[str, int]]]:
    from crate.index.db import get_track_by_id
    from crate.index.scanner import song_group_key

    removed = 0
    snapshots: list[dict[str, int]] = []
    group_keys: set[str] = set()

    for track_id in track_ids:
        row = get_track_by_id(conn, track_id)
        if row is None:
            continue
        key = row["song_group_key"] or song_group_key(row["display_name"])
        if key:
            group_keys.add(key)

    for group_key in sorted(group_keys):
        album_rows = conn.execute(
            """
            SELECT at.album_id, at.position, t.id AS track_id
            FROM album_tracks at
            JOIN tracks t ON t.id = at.track_id
            WHERE t.song_group_key = ?
            ORDER BY at.album_id, at.position, at.id
            """,
            (group_key,),
        ).fetchall()
        seen_albums: set[int] = set()
        for row in album_rows:
            album_id = int(row["album_id"])
            if album_id in seen_albums:
                continue
            seen_albums.add(album_id)
            if remove_song_group_from_album(conn, album_id, group_key):
                removed += 1
                snapshots.append(
                    {
                        "album_id": album_id,
                        "track_id": int(row["track_id"]),
                        "position": int(row["position"]),
                    }
                )

    return {"removed": removed, "snapshots": snapshots}


def _pick_representative_track_id(conn: sqlite3.Connection, track_ids: list[int]) -> int:
    from pathlib import Path

    from crate.index.db import get_track_by_id

    best_id = track_ids[0]
    best_score = (-1, -1, 0.0)
    for track_id in track_ids:
        row = get_track_by_id(conn, track_id)
        if row is None:
            continue
        exists = 1 if Path(row["path"]).is_file() else 0
        fmt = (row["format"] or "").lower()
        fmt_score = 2 if fmt == "wav" else 1 if fmt == "mp3" else 0
        mtime = float(row["file_mtime"] or 0)
        score = (exists, fmt_score, mtime)
        if score > best_score:
            best_score = score
            best_id = int(track_id)
    return best_id


def dedupe_album_tracks_same_group(conn: sqlite3.Connection) -> int:
    rows = conn.execute(
        """
        SELECT at.id AS album_track_id, at.album_id, at.track_id, t.song_group_key
        FROM album_tracks at
        JOIN tracks t ON t.id = at.track_id
        WHERE t.song_group_key != ''
        ORDER BY at.album_id, t.song_group_key, at.position, at.id
        """
    ).fetchall()

    by_group: dict[tuple[int, str], list[sqlite3.Row]] = {}
    for row in rows:
        key = (int(row["album_id"]), row["song_group_key"])
        by_group.setdefault(key, []).append(row)

    removed = 0
    touched_albums: set[int] = set()
    for group_rows in by_group.values():
        if len(group_rows) <= 1:
            continue
        track_ids = [int(row["track_id"]) for row in group_rows]
        keep_id = _pick_representative_track_id(conn, track_ids)
        for row in group_rows:
            if int(row["track_id"]) == keep_id:
                continue
            conn.execute(
                "DELETE FROM album_tracks WHERE id = ?",
                (int(row["album_track_id"]),),
            )
            removed += 1
            touched_albums.add(int(row["album_id"]))

    if removed:
        for album_id in touched_albums:
            _renumber_album(conn, album_id)
        conn.commit()
    return removed


def remove_track_from_album(conn: sqlite3.Connection, album_track_id: int) -> bool:
    row = conn.execute(
        """
        SELECT at.album_id, t.song_group_key
        FROM album_tracks at
        JOIN tracks t ON t.id = at.track_id
        WHERE at.id = ?
        """,
        (album_track_id,),
    ).fetchone()
    if row is None:
        return False
    return remove_song_group_from_album(
        conn, int(row["album_id"]), row["song_group_key"] or ""
    )


def reorder_album_tracks(
    conn: sqlite3.Connection,
    album_id: int,
    ordered_album_track_ids: list[int],
    *,
    commit: bool = True,
) -> bool:
    groups_in_order: list[str] = []
    for album_track_id in ordered_album_track_ids:
        row = conn.execute(
            """
            SELECT t.song_group_key
            FROM album_tracks at
            JOIN tracks t ON t.id = at.track_id
            WHERE at.id = ? AND at.album_id = ?
            """,
            (album_track_id, album_id),
        ).fetchone()
        if row is None:
            return False
        groups_in_order.append(row["song_group_key"])

    all_groups = [
        row["song_group_key"]
        for row in conn.execute(
            """
            SELECT DISTINCT t.song_group_key
            FROM album_tracks at
            JOIN tracks t ON t.id = at.track_id
            WHERE at.album_id = ?
            """,
            (album_id,),
        ).fetchall()
    ]
    if len(all_groups) != len(groups_in_order):
        return False
    if set(all_groups) != set(groups_in_order):
        return False

    for position, group_key in enumerate(groups_in_order, start=1):
        conn.execute(
            """
            UPDATE album_tracks
            SET position = ?
            WHERE album_id = ?
              AND track_id IN (SELECT id FROM tracks WHERE song_group_key = ?)
            """,
            (position, album_id, group_key),
        )
    conn.execute("UPDATE albums SET updated_at = ? WHERE id = ?", (_now(), album_id))
    if commit:
        conn.commit()
    return True
