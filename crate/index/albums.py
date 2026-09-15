"""Album tracklists — ordered beats per album."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from typing import Any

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
    return {
        "id": int(row["id"]),
        "display_name": row["display_name"],
        "bpm": row["bpm"],
        "key": f"{key} {scale}".strip() if key else "",
        "genres": genres,
        "moods": moods,
        "genre": ", ".join(genres[:2]) if genres else "",
        "mood": ", ".join(moods[:2]) if moods else "",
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
    rows = conn.execute(
        """
        SELECT a.*,
               (SELECT COUNT(*) FROM album_tracks at WHERE at.album_id = a.id) AS track_count
        FROM albums a
        ORDER BY a.updated_at DESC, a.name COLLATE NOCASE
        """
    ).fetchall()
    return [
        {
            "id": int(row["id"]),
            "name": row["name"],
            "artist": row["artist"] or "",
            "notes": row["notes"] or "",
            "label": album_label(row["name"], row["artist"] or ""),
            "track_count": int(row["track_count"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
        for row in rows
    ]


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
        """
        SELECT at.id AS album_track_id, at.position, at.added_at, t.*
        FROM album_tracks at
        JOIN tracks t ON t.id = at.track_id
        WHERE at.album_id = ?
        ORDER BY at.position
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
) -> dict[str, Any] | None:
    if conn.execute("SELECT id FROM albums WHERE id = ?", (album_id,)).fetchone() is None:
        return None
    if conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone() is None:
        return None

    existing = conn.execute(
        "SELECT id FROM album_tracks WHERE album_id = ? AND track_id = ?",
        (album_id, track_id),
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
) -> dict[str, Any] | None:
    if conn.execute("SELECT id FROM albums WHERE id = ?", (album_id,)).fetchone() is None:
        return None

    added = 0
    skipped = 0
    album_track_ids: list[int] = []
    for track_id in track_ids:
        result = add_track_to_album(conn, album_id, track_id)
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


def remove_track_from_album(conn: sqlite3.Connection, album_track_id: int) -> bool:
    row = conn.execute(
        "SELECT album_id, position FROM album_tracks WHERE id = ?", (album_track_id,)
    ).fetchone()
    if row is None:
        return False

    album_id = int(row["album_id"])
    position = int(row["position"])
    conn.execute("DELETE FROM album_tracks WHERE id = ?", (album_track_id,))
    conn.execute(
        """
        UPDATE album_tracks SET position = position - 1
        WHERE album_id = ? AND position > ?
        """,
        (album_id, position),
    )
    conn.execute("UPDATE albums SET updated_at = ? WHERE id = ?", (_now(), album_id))
    conn.commit()
    return True


def reorder_album_tracks(
    conn: sqlite3.Connection,
    album_id: int,
    ordered_album_track_ids: list[int],
) -> bool:
    rows = conn.execute(
        "SELECT id FROM album_tracks WHERE album_id = ? ORDER BY position",
        (album_id,),
    ).fetchall()
    existing_ids = [int(row["id"]) for row in rows]
    if sorted(existing_ids) != sorted(ordered_album_track_ids):
        return False

    for position, album_track_id in enumerate(ordered_album_track_ids, start=1):
        conn.execute(
            "UPDATE album_tracks SET position = ? WHERE id = ? AND album_id = ?",
            (position, album_track_id, album_id),
        )
    conn.execute("UPDATE albums SET updated_at = ? WHERE id = ?", (_now(), album_id))
    conn.commit()
    return True
