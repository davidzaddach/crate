"""SQLite library index."""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from crate.index.scanner import (
    file_created_at_from_stat,
    normalize_file_format,
    normalize_track_title,
    song_group_key,
    title_key_sql,
)
from crate.index.trash import asd_path_for_audio, move_to_trash, restore_from_trash
from crate.models.track_metadata import TrackMetadata

DEFAULT_CRATE_DIR = Path.home() / ".crate"
DEFAULT_DB_PATH = DEFAULT_CRATE_DIR / "library.db"
BEATS_PATH_KEY = "beats_path"
RECENT_IMPORT_FOLDERS_KEY = "recent_import_folders"
GUI_SETTINGS_KEY = "gui_settings"
MAX_RECENT_IMPORT_FOLDERS = 12
FILE_CREATED_AT_DISK_MIGRATION_KEY = "migration_file_created_at_from_disk"
TRACK_TAG_META_MIGRATION_KEY = "migration_track_artist_composer"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    artist TEXT NOT NULL DEFAULT '',
    composer TEXT NOT NULL DEFAULT '',
    bpm INTEGER,
    key TEXT,
    scale TEXT,
    key_strength REAL,
    genres TEXT NOT NULL DEFAULT '[]',
    moods TEXT NOT NULL DEFAULT '[]',
    instruments TEXT NOT NULL DEFAULT '[]',
    user_tags TEXT NOT NULL DEFAULT '[]',
    favorite INTEGER NOT NULL DEFAULT 0,
    analysis_status TEXT NOT NULL DEFAULT 'pending',
    metadata_source TEXT NOT NULL DEFAULT 'analysis',
    fields_from_tags TEXT NOT NULL DEFAULT '[]',
    fields_from_analysis TEXT NOT NULL DEFAULT '[]',
    analyzed_at TEXT,
    imported_at TEXT NOT NULL,
    file_mtime REAL NOT NULL,
    file_created_at REAL,
    format TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_tracks_bpm ON tracks(bpm);
CREATE INDEX IF NOT EXISTS idx_tracks_key ON tracks(key, scale);

CREATE TABLE IF NOT EXISTS track_instrumentals (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    marked INTEGER NOT NULL DEFAULT 0,
    generated TEXT
);

CREATE TABLE IF NOT EXISTS song_playback_preferences (
    song_group_key TEXT PRIMARY KEY,
    format TEXT NOT NULL CHECK(format IN ('WAV', 'MP3', 'Beat'))
);

CREATE TABLE IF NOT EXISTS albums (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    artist TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS album_tracks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    album_id INTEGER NOT NULL,
    track_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    added_at TEXT NOT NULL,
    UNIQUE(album_id, track_id),
    FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE CASCADE,
    FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_album_tracks_album ON album_tracks(album_id);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Legacy tables kept for lossless migration (not used by new code)
CREATE TABLE IF NOT EXISTS album_slots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    album_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    title TEXT NOT NULL,
    role TEXT,
    notes TEXT,
    target_bpm_min INTEGER,
    target_bpm_max INTEGER,
    target_moods TEXT NOT NULL DEFAULT '[]',
    selected_track_id INTEGER,
    UNIQUE(album_id, position),
    FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE CASCADE,
    FOREIGN KEY (selected_track_id) REFERENCES tracks(id)
);

CREATE TABLE IF NOT EXISTS album_candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    album_slot_id INTEGER NOT NULL,
    track_id INTEGER NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(album_slot_id, track_id),
    FOREIGN KEY (album_slot_id) REFERENCES album_slots(id) ON DELETE CASCADE,
    FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
);
"""


def _table_columns(conn: sqlite3.Connection, table: str) -> list[str]:
    return [row[1] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _migrate_album_tracklist(conn: sqlite3.Connection) -> None:
    """Migrate legacy pool/slots/candidates into simple album_tracks with position."""
    cols = _table_columns(conn, "album_tracks")
    if not cols:
        return
    if "position" in cols and "pool_position" not in cols:
        return

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS album_tracks_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            album_id INTEGER NOT NULL,
            track_id INTEGER NOT NULL,
            position INTEGER NOT NULL,
            added_at TEXT NOT NULL,
            UNIQUE(album_id, track_id),
            FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE CASCADE,
            FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
        )
        """
    )

    album_ids = [int(row["id"]) for row in conn.execute("SELECT id FROM albums").fetchall()]
    for album_id in album_ids:
        ordered: list[tuple[int, str]] = []
        seen: set[int] = set()

        slot_rows = conn.execute(
            """
            SELECT selected_track_id, position FROM album_slots
            WHERE album_id = ? AND selected_track_id IS NOT NULL
            ORDER BY position
            """,
            (album_id,),
        ).fetchall()
        for row in slot_rows:
            track_id = int(row["selected_track_id"])
            if track_id not in seen:
                ordered.append((track_id, _now()))
                seen.add(track_id)

        if "pool_position" in cols:
            pool_rows = conn.execute(
                """
                SELECT track_id, added_at FROM album_tracks
                WHERE album_id = ?
                ORDER BY pool_position, added_at
                """,
                (album_id,),
            ).fetchall()
            for row in pool_rows:
                track_id = int(row["track_id"])
                if track_id not in seen:
                    ordered.append((track_id, row["added_at"] or _now()))
                    seen.add(track_id)

        candidate_rows = conn.execute(
            """
            SELECT DISTINCT c.track_id, c.created_at
            FROM album_candidates c
            JOIN album_slots s ON s.id = c.album_slot_id
            WHERE s.album_id = ?
            ORDER BY c.created_at
            """,
            (album_id,),
        ).fetchall()
        for row in candidate_rows:
            track_id = int(row["track_id"])
            if track_id not in seen:
                ordered.append((track_id, row["created_at"] or _now()))
                seen.add(track_id)

        for position, (track_id, added_at) in enumerate(ordered, start=1):
            conn.execute(
                """
                INSERT OR IGNORE INTO album_tracks_new
                    (album_id, track_id, position, added_at)
                VALUES (?, ?, ?, ?)
                """,
                (album_id, track_id, position, added_at),
            )

    conn.execute("DROP TABLE IF EXISTS album_tracks")
    conn.execute("ALTER TABLE album_tracks_new RENAME TO album_tracks")
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_album_tracks_album ON album_tracks(album_id)"
    )
    conn.commit()


def _migrate_track_format(conn: sqlite3.Connection) -> None:
    cols = _table_columns(conn, "tracks")
    if not cols:
        return
    if "format" not in cols:
        conn.execute("ALTER TABLE tracks ADD COLUMN format TEXT NOT NULL DEFAULT ''")
        conn.commit()
    rows = conn.execute(
        "SELECT id, path FROM tracks WHERE format IS NULL OR format = ''"
    ).fetchall()
    if not rows:
        return
    for row in rows:
        fmt = normalize_file_format(row["path"])
        conn.execute("UPDATE tracks SET format = ? WHERE id = ?", (fmt, row["id"]))
    conn.commit()
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tracks_format ON tracks(format)")
    conn.commit()
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tracks_format ON tracks(format)")
    conn.commit()


def _migrate_track_format(conn: sqlite3.Connection) -> None:
    cols = _table_columns(conn, "tracks")
    if not cols:
        return
    if "format" not in cols:
        conn.execute("ALTER TABLE tracks ADD COLUMN format TEXT NOT NULL DEFAULT ''")
        conn.commit()
    rows = conn.execute(
        "SELECT id, path FROM tracks WHERE format IS NULL OR format = ''"
    ).fetchall()
    if not rows:
        return
    for row in rows:
        fmt = normalize_file_format(row["path"])
        conn.execute("UPDATE tracks SET format = ? WHERE id = ?", (fmt, row["id"]))
    conn.commit()


def get_crate_dir() -> Path:
    data_dir = os.environ.get("CRATE_DATA_DIR")
    if data_dir:
        return Path(data_dir).expanduser()
    return DEFAULT_CRATE_DIR


def _migrate_track_notes(conn: sqlite3.Connection) -> None:
    cols = _table_columns(conn, "tracks")
    if not cols:
        return
    if "notes" not in cols:
        conn.execute("ALTER TABLE tracks ADD COLUMN notes TEXT NOT NULL DEFAULT ''")
        conn.commit()


def _migrate_file_created_at(conn: sqlite3.Connection) -> None:
    cols = _table_columns(conn, "tracks")
    if not cols:
        return
    if "file_created_at" not in cols:
        conn.execute("ALTER TABLE tracks ADD COLUMN file_created_at REAL")
        conn.commit()

    migrated = conn.execute(
        "SELECT 1 FROM app_settings WHERE key = ?",
        (FILE_CREATED_AT_DISK_MIGRATION_KEY,),
    ).fetchone()
    if migrated:
        return

    rows = conn.execute("SELECT id, path, file_mtime, file_created_at FROM tracks").fetchall()
    for row in rows:
        path = Path(row["path"])
        if path.is_file():
            created = file_created_at_from_stat(path.stat())
        elif row["file_created_at"] is not None:
            created = float(row["file_created_at"])
        else:
            created = float(row["file_mtime"])
        conn.execute(
            "UPDATE tracks SET file_created_at = ? WHERE id = ?",
            (created, row["id"]),
        )

    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?, ?)",
        (FILE_CREATED_AT_DISK_MIGRATION_KEY, "1"),
    )
    conn.commit()


def _migrate_track_tag_meta(conn: sqlite3.Connection) -> None:
    from crate.metadata.read_tags import read_tags

    cols = _table_columns(conn, "tracks")
    if not cols:
        return
    if "artist" not in cols:
        conn.execute("ALTER TABLE tracks ADD COLUMN artist TEXT NOT NULL DEFAULT ''")
        conn.commit()
    if "composer" not in cols:
        conn.execute("ALTER TABLE tracks ADD COLUMN composer TEXT NOT NULL DEFAULT ''")
        conn.commit()

    migrated = conn.execute(
        "SELECT 1 FROM app_settings WHERE key = ?",
        (TRACK_TAG_META_MIGRATION_KEY,),
    ).fetchone()
    if migrated:
        return

    rows = conn.execute("SELECT id, path FROM tracks").fetchall()
    for row in rows:
        path = Path(row["path"])
        if not path.is_file():
            continue
        tags = read_tags(path)
        conn.execute(
            "UPDATE tracks SET artist = ?, composer = ? WHERE id = ?",
            (tags.artist, tags.composer, row["id"]),
        )

    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?, ?)",
        (TRACK_TAG_META_MIGRATION_KEY, "1"),
    )
    conn.commit()


SONG_GROUP_KEY_V2_MIGRATION_KEY = "migration_song_group_key_v2"


def _migrate_song_group_key_v2(conn: sqlite3.Connection) -> None:
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (SONG_GROUP_KEY_V2_MIGRATION_KEY,)
    ).fetchone()
    if row is not None:
        return

    rows = conn.execute("SELECT id, display_name FROM tracks").fetchall()
    for track_row in rows:
        key = song_group_key(track_row["display_name"])
        conn.execute(
            "UPDATE tracks SET song_group_key = ? WHERE id = ?",
            (key, track_row["id"]),
        )
    conn.commit()

    from crate.index.inbox import sync_unassigned_groups_to_inbox

    sync_unassigned_groups_to_inbox(conn)

    conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (SONG_GROUP_KEY_V2_MIGRATION_KEY, "1"),
    )
    conn.commit()


SONG_GROUP_KEY_V4_MIGRATION_KEY = "migration_song_group_key_v4"


def _migrate_song_group_key_v4(conn: sqlite3.Connection) -> None:
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (SONG_GROUP_KEY_V4_MIGRATION_KEY,)
    ).fetchone()
    if row is not None:
        return

    rows = conn.execute("SELECT id, display_name FROM tracks").fetchall()
    for track_row in rows:
        key = song_group_key(track_row["display_name"])
        conn.execute(
            "UPDATE tracks SET song_group_key = ? WHERE id = ?",
            (key, track_row["id"]),
        )
    conn.commit()

    from crate.index.albums import dedupe_album_tracks_same_group

    dedupe_album_tracks_same_group(conn)

    conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (SONG_GROUP_KEY_V4_MIGRATION_KEY, "1"),
    )
    conn.commit()


def _migrate_song_group_key(conn: sqlite3.Connection) -> None:
    cols = _table_columns(conn, "tracks")
    if not cols:
        return
    if "song_group_key" not in cols:
        conn.execute(
            "ALTER TABLE tracks ADD COLUMN song_group_key TEXT NOT NULL DEFAULT ''"
        )
        conn.commit()
    rows = conn.execute(
        "SELECT id, display_name FROM tracks WHERE song_group_key = ''"
    ).fetchall()
    for row in rows:
        key = song_group_key(row["display_name"])
        conn.execute(
            "UPDATE tracks SET song_group_key = ? WHERE id = ?",
            (key, row["id"]),
        )
    if rows:
        conn.commit()
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_tracks_song_group_key ON tracks(song_group_key)"
    )
    conn.commit()


def _migrate_track_notes(conn: sqlite3.Connection) -> None:
    cols = _table_columns(conn, "tracks")
    if not cols:
        return
    if "notes" not in cols:
        conn.execute("ALTER TABLE tracks ADD COLUMN notes TEXT NOT NULL DEFAULT ''")
        conn.commit()


def get_db_path() -> Path:
    return get_crate_dir() / "library.db"


def connect(db_path: Path | None = None) -> sqlite3.Connection:
    path = db_path or get_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 15000")
    try:
        conn.execute("PRAGMA journal_mode = WAL")
    except sqlite3.OperationalError:
        pass
    conn.executescript(_SCHEMA)
    _migrate_album_tracklist(conn)
    if "file_missing" not in _table_columns(conn, "tracks"):
        conn.execute("ALTER TABLE tracks ADD COLUMN file_missing INTEGER NOT NULL DEFAULT 0")
        conn.commit()
    _migrate_track_format(conn)
    _migrate_track_notes(conn)
    _migrate_song_group_key(conn)
    _migrate_song_group_key_v2(conn)
    _migrate_song_group_key_v4(conn)
    _migrate_file_created_at(conn)
    _migrate_track_tag_meta(conn)
    from crate.index.inbox import ensure_inbox_album, migrate_unassigned_to_inbox

    ensure_inbox_album(conn)
    migrate_unassigned_to_inbox(conn)
    return conn


@contextmanager
def db_session(db_path: Path | None = None):
    conn = connect(db_path)
    try:
        yield conn
    finally:
        conn.close()


def get_track_by_path(conn: sqlite3.Connection, path: str) -> sqlite3.Row | None:
    row = conn.execute("SELECT * FROM tracks WHERE path = ?", (path,)).fetchone()
    return row


def needs_reimport(row: sqlite3.Row, file_mtime: float) -> bool:
    return row is None or bool(row["file_missing"]) or float(row["file_mtime"]) != file_mtime


def upsert_track(
    conn: sqlite3.Connection,
    meta: TrackMetadata,
    file_mtime: float,
    file_created_at: float | None = None,
) -> None:
    imported_at = datetime.now(timezone.utc).isoformat()
    created_at = file_created_at if file_created_at is not None else file_mtime
    analyzed_at = meta.analyzed_at.isoformat() if meta.analyzed_at else None
    status = "done" if meta.bpm or meta.key or meta.genres or meta.moods else "failed"
    file_format = meta.format or normalize_file_format(meta.path)
    group_key = song_group_key(meta.display_name)

    conn.execute(
        """
        INSERT INTO tracks (
            path, display_name, artist, composer, bpm, key, scale, key_strength,
            genres, moods, instruments, metadata_source,
            fields_from_tags, fields_from_analysis,
            analysis_status, analyzed_at, imported_at, file_mtime, file_created_at, format,
            song_group_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(path) DO UPDATE SET
            file_missing = 0,
            display_name = excluded.display_name,
            artist = excluded.artist,
            composer = excluded.composer,
            bpm = excluded.bpm,
            key = excluded.key,
            scale = excluded.scale,
            key_strength = excluded.key_strength,
            genres = excluded.genres,
            moods = excluded.moods,
            instruments = excluded.instruments,
            metadata_source = excluded.metadata_source,
            fields_from_tags = excluded.fields_from_tags,
            fields_from_analysis = excluded.fields_from_analysis,
            analysis_status = excluded.analysis_status,
            analyzed_at = excluded.analyzed_at,
            imported_at = COALESCE(tracks.imported_at, excluded.imported_at),
            file_mtime = excluded.file_mtime,
            file_created_at = COALESCE(tracks.file_created_at, excluded.file_created_at),
            format = excluded.format,
            song_group_key = excluded.song_group_key
        """,
        (
            meta.path,
            meta.display_name,
            meta.artist or "",
            meta.composer or "",
            meta.bpm,
            meta.key,
            meta.scale,
            meta.key_strength,
            json.dumps(meta.genres),
            json.dumps(meta.moods),
            json.dumps(meta.instruments),
            meta.metadata_source,
            json.dumps(meta.fields_from_tags),
            json.dumps(meta.fields_from_analysis),
            status,
            analyzed_at,
            imported_at,
            file_mtime,
            created_at,
            file_format,
            group_key,
        ),
    )
    conn.commit()


def count_tracks(conn: sqlite3.Connection) -> int:
    row = conn.execute("SELECT COUNT(*) AS c FROM tracks").fetchone()
    return int(row["c"])


def count_by_source(conn: sqlite3.Connection) -> dict[str, int]:
    rows = conn.execute(
        "SELECT metadata_source, COUNT(*) AS c FROM tracks GROUP BY metadata_source"
    ).fetchall()
    return {row["metadata_source"]: int(row["c"]) for row in rows}


def get_track_by_id(conn: sqlite3.Connection, track_id: int) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()


def _track_row_to_dict(row: sqlite3.Row) -> dict:
    return {key: row[key] for key in row.keys()}


def delete_tracks(conn: sqlite3.Connection, track_ids: list[int]) -> dict[str, int | list[dict]]:
    from crate.index.song_groups import resolve_song_group_track_ids

    expanded = resolve_song_group_track_ids(conn, track_ids)
    deleted = 0
    files_trashed = 0
    snapshots: list[dict] = []
    for track_id in expanded:
        row = get_track_by_id(conn, track_id)
        if row is None:
            continue
        snapshot = _track_row_to_dict(row)
        path = Path(row["path"])
        trash_path = move_to_trash(path)
        if trash_path is not None:
            snapshot["trash_path"] = trash_path
            if trash_path:
                files_trashed += 1
        asd_path = asd_path_for_audio(path)
        asd_trash_path = move_to_trash(asd_path)
        if asd_trash_path is not None:
            snapshot["asd_trash_path"] = asd_trash_path
            if asd_trash_path:
                files_trashed += 1
        conn.execute("DELETE FROM tracks WHERE id = ?", (track_id,))
        snapshots.append(snapshot)
        deleted += 1
    conn.commit()
    return {"deleted": deleted, "files_trashed": files_trashed, "snapshots": snapshots}


def restore_tracks(conn: sqlite3.Connection, snapshots: list[dict]) -> dict[str, int]:
    restored = 0
    files_restored = 0
    max_id = 0
    for snapshot in snapshots:
        data = dict(snapshot)
        trash_path = data.pop("trash_path", None)
        asd_trash_path = data.pop("asd_trash_path", None)
        original_path = Path(data["path"])
        if trash_path:
            if restore_from_trash(str(trash_path), original_path):
                files_restored += 1
            elif not original_path.is_file():
                continue
        elif not original_path.is_file():
            continue

        if asd_trash_path:
            asd_original = asd_path_for_audio(original_path)
            if restore_from_trash(str(asd_trash_path), asd_original):
                files_restored += 1

        cols = list(data.keys())
        placeholders = ", ".join("?" for _ in cols)
        col_names = ", ".join(cols)
        conn.execute(
            f"INSERT INTO tracks ({col_names}) VALUES ({placeholders})",
            [data[col] for col in cols],
        )
        restored += 1
        max_id = max(max_id, int(data["id"]))

    if max_id:
        row = conn.execute(
            "SELECT seq FROM sqlite_sequence WHERE name = 'tracks'"
        ).fetchone()
        current = int(row["seq"]) if row else 0
        if max_id > current:
            if row:
                conn.execute(
                    "UPDATE sqlite_sequence SET seq = ? WHERE name = 'tracks'",
                    (max_id,),
                )
            else:
                conn.execute(
                    "INSERT INTO sqlite_sequence (name, seq) VALUES ('tracks', ?)",
                    (max_id,),
                )

    conn.commit()
    return {"restored": restored, "files_restored": files_restored}


def set_track_notes(conn: sqlite3.Connection, track_id: int, notes: str) -> bool:
    row = get_track_by_id(conn, track_id)
    if row is None:
        return False
    group_key = row["song_group_key"] or song_group_key(row["display_name"])
    conn.execute(
        "UPDATE tracks SET notes = ? WHERE song_group_key = ?",
        (notes, group_key),
    )
    conn.commit()
    return True


def _split_tag_list(value: str) -> list[str]:
    if not value or value.strip() == "-":
        return []
    return [part.strip() for part in value.split(",") if part.strip() and part.strip() != "-"]


def set_track_tags(
    conn: sqlite3.Connection,
    track_id: int,
    tags: dict[str, object],
) -> bool:
    row = get_track_by_id(conn, track_id)
    if row is None:
        return False
    group_key = row["song_group_key"] or song_group_key(row["display_name"])

    sets: list[str] = []
    params: list[object] = []
    if "artist" in tags:
        sets.append("artist = ?")
        params.append(str(tags["artist"] or "").strip())
    if "composer" in tags:
        sets.append("composer = ?")
        params.append(str(tags["composer"] or "").strip())
    for field in ("genres", "moods", "instruments"):
        if field not in tags:
            continue
        raw = tags[field]
        if isinstance(raw, str):
            values = _split_tag_list(raw)
        elif isinstance(raw, list):
            values = [str(part).strip() for part in raw if str(part).strip()]
        else:
            values = []
        sets.append(f"{field} = ?")
        params.append(json.dumps(values))

    if not sets:
        return True

    params.append(group_key)
    conn.execute(
        f"UPDATE tracks SET {', '.join(sets)} WHERE song_group_key = ?",
        params,
    )
    conn.commit()
    return True


def set_track_notes(conn: sqlite3.Connection, track_id: int, notes: str) -> bool:
    row = get_track_by_id(conn, track_id)
    if row is None:
        return False
    title_key = normalize_track_title(row["display_name"])
    conn.execute(
        f"UPDATE tracks SET notes = ? WHERE {title_key_sql('display_name')} = ?",
        (notes, title_key),
    )
    conn.commit()
    return True


def set_favorite(conn: sqlite3.Connection, track_id: int, favorite: bool) -> bool:
    cur = conn.execute(
        "UPDATE tracks SET favorite = ? WHERE id = ?",
        (1 if favorite else 0, track_id),
    )
    conn.commit()
    return cur.rowcount > 0


def get_beats_path(conn: sqlite3.Connection) -> str | None:
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (BEATS_PATH_KEY,)
    ).fetchone()
    if row is None:
        return None
    value = (row["value"] or "").strip()
    return value or None


def set_beats_path(conn: sqlite3.Connection, path: str) -> None:
    resolved = str(Path(path).expanduser().resolve())
    conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (BEATS_PATH_KEY, resolved),
    )
    conn.commit()


def _load_recent_import_folder_paths(conn: sqlite3.Connection) -> list[str]:
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (RECENT_IMPORT_FOLDERS_KEY,)
    ).fetchone()
    if row is None:
        return []
    try:
        data = json.loads(row["value"] or "[]")
    except json.JSONDecodeError:
        return []
    if not isinstance(data, list):
        return []
    paths: list[str] = []
    for item in data:
        if isinstance(item, str) and item.strip():
            paths.append(item.strip())
    return paths


def _save_recent_import_folder_paths(conn: sqlite3.Connection, paths: list[str]) -> None:
    conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (RECENT_IMPORT_FOLDERS_KEY, json.dumps(paths)),
    )
    conn.commit()


def record_import_folder(conn: sqlite3.Connection, path: str) -> None:
    resolved = str(Path(path).expanduser().resolve())
    stored = [p for p in _load_recent_import_folder_paths(conn) if p != resolved]
    stored.insert(0, resolved)
    _save_recent_import_folder_paths(conn, stored[:MAX_RECENT_IMPORT_FOLDERS])


def get_recent_import_folders(conn: sqlite3.Connection) -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    for candidate in _load_recent_import_folder_paths(conn):
        if candidate in seen:
            continue
        if Path(candidate).is_dir():
            seen.add(candidate)
            ordered.append(candidate)
    beats = get_beats_path(conn)
    if beats and beats not in seen and Path(beats).is_dir():
        ordered.insert(0, beats)
    return ordered


def get_gui_settings(conn: sqlite3.Connection) -> dict:
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (GUI_SETTINGS_KEY,)
    ).fetchone()
    if row is None:
        return {}
    try:
        data = json.loads(row["value"] or "{}")
    except json.JSONDecodeError:
        return {}
    return data if isinstance(data, dict) else {}


def set_gui_settings(conn: sqlite3.Connection, settings: dict) -> None:
    conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (GUI_SETTINGS_KEY, json.dumps(settings)),
    )
    conn.commit()


def get_beats_path(conn: sqlite3.Connection) -> str | None:
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (BEATS_PATH_KEY,)
    ).fetchone()
    if row is None:
        return None
    value = (row["value"] or "").strip()
    return value or None


def set_beats_path(conn: sqlite3.Connection, path: str) -> None:
    resolved = str(Path(path).expanduser().resolve())
    conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (BEATS_PATH_KEY, resolved),
    )
    conn.commit()


def get_gui_settings(conn: sqlite3.Connection) -> dict:
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (GUI_SETTINGS_KEY,)
    ).fetchone()
    if row is None:
        return {}
    try:
        data = json.loads(row["value"] or "{}")
    except json.JSONDecodeError:
        return {}
    return data if isinstance(data, dict) else {}


def set_gui_settings(conn: sqlite3.Connection, settings: dict) -> None:
    conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (GUI_SETTINGS_KEY, json.dumps(settings)),
    )
    conn.commit()


def get_filter_options(conn: sqlite3.Connection) -> dict:
    keys: list[str] = []
    key_rows = conn.execute(
        """
        SELECT DISTINCT key, scale FROM tracks
        WHERE key IS NOT NULL AND key != ''
          AND scale IS NOT NULL AND scale != ''
        ORDER BY key COLLATE NOCASE, scale COLLATE NOCASE
        """
    ).fetchall()
    for row in key_rows:
        keys.append(f"{row['key']} {row['scale']}")

    genres: set[str] = set()
    moods: set[str] = set()
    instruments: set[str] = set()
    for row in conn.execute("SELECT genres, moods, instruments FROM tracks").fetchall():
        for g in json.loads(row["genres"] or "[]"):
            if g:
                genres.add(g)
        for m in json.loads(row["moods"] or "[]"):
            if m:
                moods.add(m)
        for i in json.loads(row["instruments"] or "[]"):
            if i:
                instruments.add(i)

    bpm_row = conn.execute(
        """
        SELECT MIN(bpm) AS bpm_min, MAX(bpm) AS bpm_max
        FROM tracks
        WHERE bpm IS NOT NULL AND bpm > 0
        """
    ).fetchone()
    bpm_min_bound = int(bpm_row["bpm_min"]) if bpm_row and bpm_row["bpm_min"] is not None else 60
    bpm_max_bound = int(bpm_row["bpm_max"]) if bpm_row and bpm_row["bpm_max"] is not None else 200
    if bpm_min_bound >= bpm_max_bound:
        bpm_min_bound, bpm_max_bound = 60, 200

    from crate.index.albums import list_albums

    albums = [
        {
            "id": album["id"],
            "label": album["label"],
            "track_count": album["track_count"],
            "is_inbox": album.get("is_inbox", False),
        }
        for album in list_albums(conn)
    ]

    unassigned_row = conn.execute(
        """
        SELECT COUNT(*) AS c
        FROM (
            SELECT DISTINCT song_group_key
            FROM tracks
            WHERE song_group_key != ''
              AND song_group_key NOT IN (
                  SELECT DISTINCT t.song_group_key
                  FROM album_tracks at
                  JOIN tracks t ON t.id = at.track_id
                  WHERE t.song_group_key != ''
              )
        )
        """
    ).fetchone()
    unassigned_count = int(unassigned_row["c"]) if unassigned_row else 0

    return {
        "keys": keys,
        "genres": sorted(genres, key=str.lower),
        "moods": sorted(moods, key=str.lower),
        "instruments": sorted(instruments, key=str.lower),
        "bpm_bounds": {"min": bpm_min_bound, "max": bpm_max_bound},
        "albums": albums,
        "unassigned_count": unassigned_count,
    }
