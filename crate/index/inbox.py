"""Inbox tracklist — default landing album for newly imported songs."""

from __future__ import annotations

import sqlite3

from crate.index.albums import add_track_to_album, album_label, remove_song_group_from_album

INBOX_ALBUM_KEY = "inbox_album_id"
INBOX_MIGRATION_KEY = "migration_inbox_unassigned"
DEFAULT_INBOX_NAME = "Neu"


def _now_iso() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


def get_inbox_album_id(conn: sqlite3.Connection) -> int | None:
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (INBOX_ALBUM_KEY,)
    ).fetchone()
    if row is None:
        return None
    try:
        album_id = int(row["value"])
    except (TypeError, ValueError):
        return None
    exists = conn.execute("SELECT id FROM albums WHERE id = ?", (album_id,)).fetchone()
    return album_id if exists else None


def is_inbox_album(conn: sqlite3.Connection, album_id: int) -> bool:
    inbox_id = get_inbox_album_id(conn)
    return inbox_id is not None and inbox_id == album_id


def ensure_inbox_album(conn: sqlite3.Connection, *, name: str = DEFAULT_INBOX_NAME) -> int:
    inbox_id = get_inbox_album_id(conn)
    if inbox_id is not None:
        return inbox_id

    now = _now_iso()
    cur = conn.execute(
        """
        INSERT INTO albums (name, artist, notes, created_at, updated_at)
        VALUES (?, '', '', ?, ?)
        """,
        (name, now, now),
    )
    inbox_id = int(cur.lastrowid)
    conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (INBOX_ALBUM_KEY, str(inbox_id)),
    )
    conn.commit()
    return inbox_id


def song_group_exists(conn: sqlite3.Connection, song_group_key: str) -> bool:
    if not song_group_key:
        return False
    row = conn.execute(
        "SELECT 1 FROM tracks WHERE song_group_key = ? LIMIT 1",
        (song_group_key,),
    ).fetchone()
    return row is not None


def song_group_on_any_album(conn: sqlite3.Connection, song_group_key: str) -> bool:
    if not song_group_key:
        return False
    row = conn.execute(
        """
        SELECT 1
        FROM album_tracks at
        JOIN tracks t ON t.id = at.track_id
        WHERE t.song_group_key = ?
        LIMIT 1
        """,
        (song_group_key,),
    ).fetchone()
    return row is not None


def assign_imported_track_to_inbox(
    conn: sqlite3.Connection,
    track_id: int,
    *,
    group_key: str | None = None,
) -> None:
    if group_key is None:
        row = conn.execute(
            "SELECT song_group_key FROM tracks WHERE id = ?", (track_id,)
        ).fetchone()
        group_key = row["song_group_key"] if row else ""
    if song_group_on_any_album(conn, group_key):
        return
    inbox_id = ensure_inbox_album(conn)
    add_track_to_album(conn, inbox_id, track_id)


def remove_from_inbox_if_present(conn: sqlite3.Connection, song_group_key: str) -> None:
    inbox_id = get_inbox_album_id(conn)
    if inbox_id is None or not song_group_key:
        return
    remove_song_group_from_album(conn, inbox_id, song_group_key)


def _unassigned_group_keys(conn: sqlite3.Connection) -> list[str]:
    rows = conn.execute(
        """
        SELECT DISTINCT song_group_key
        FROM tracks
        WHERE song_group_key != ''
          AND song_group_key NOT IN (
              SELECT DISTINCT t.song_group_key
              FROM album_tracks at
              JOIN tracks t ON t.id = at.track_id
          )
        """
    ).fetchall()
    return [row["song_group_key"] for row in rows]


def sync_unassigned_groups_to_inbox(conn: sqlite3.Connection) -> int:
    inbox_id = ensure_inbox_album(conn)
    added = 0
    for group_key in _unassigned_group_keys(conn):
        track_row = conn.execute(
            """
            SELECT id FROM tracks
            WHERE song_group_key = ?
            ORDER BY
                CASE LOWER(format) WHEN 'wav' THEN 0 WHEN 'mp3' THEN 1 ELSE 2 END,
                file_mtime DESC,
                id DESC
            LIMIT 1
            """,
            (group_key,),
        ).fetchone()
        if track_row is None:
            continue
        result = add_track_to_album(conn, inbox_id, int(track_row["id"]))
        if result and not result.get("already_exists"):
            added += 1
    return added


def migrate_unassigned_to_inbox(conn: sqlite3.Connection) -> None:
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (INBOX_MIGRATION_KEY,)
    ).fetchone()
    if row is not None:
        return

    sync_unassigned_groups_to_inbox(conn)

    conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (INBOX_MIGRATION_KEY, "1"),
    )
    conn.commit()


def list_album_labels_for_group(conn: sqlite3.Connection, song_group_key: str) -> list[str]:
    if not song_group_key:
        return []
    rows = conn.execute(
        """
        SELECT DISTINCT a.name, a.artist
        FROM album_tracks at
        JOIN tracks t ON t.id = at.track_id
        JOIN albums a ON a.id = at.album_id
        WHERE t.song_group_key = ?
        ORDER BY a.name COLLATE NOCASE, a.artist COLLATE NOCASE
        """,
        (song_group_key,),
    ).fetchall()
    return [album_label(row["name"], row["artist"] or "") for row in rows]
