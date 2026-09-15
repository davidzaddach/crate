"""Tests for album tracklist operations."""

from __future__ import annotations

import sqlite3
import tempfile
import unittest
from pathlib import Path

from crate.index.albums import (
    add_track_to_album,
    create_album,
    get_album,
    list_albums,
    remove_track_from_album,
    reorder_album_tracks,
    set_active_album_id,
)
from crate.index.db import connect
from crate.index.scanner import normalize_file_format


def _seed_track(conn: sqlite3.Connection, name: str) -> int:
    path = f"/tmp/{name}"
    cur = conn.execute(
        """
        INSERT INTO tracks (
            path, display_name, bpm, key, scale, genres, moods, instruments,
            metadata_source, fields_from_tags, fields_from_analysis,
            analysis_status, imported_at, file_mtime, format
        ) VALUES (?, ?, 140, 'A', 'minor', '[]', '[]', '[]',
                  'analysis', '[]', '[]', 'done', '2026-01-01', 1.0, ?)
        """,
        (path, name, normalize_file_format(path)),
    )
    conn.commit()
    return int(cur.lastrowid)


class AlbumTracklistTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "test.db"
        self.conn = connect(self.db_path)
        self.album = create_album(self.conn, "Project", artist="Artist X")
        self.track_a = _seed_track(self.conn, "Beat A.mp3")
        self.track_b = _seed_track(self.conn, "Beat B.mp3")
        self.track_c = _seed_track(self.conn, "Beat C.mp3")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_add_track_to_album(self) -> None:
        result = add_track_to_album(self.conn, self.album["id"], self.track_a)
        self.assertIsNotNone(result)
        self.assertFalse(result["already_exists"])
        album = get_album(self.conn, self.album["id"])
        self.assertEqual(len(album["tracks"]), 1)
        self.assertEqual(album["tracks"][0]["id"], self.track_a)
        self.assertEqual(album["tracks"][0]["position"], 1)

    def test_prevent_duplicate_add(self) -> None:
        add_track_to_album(self.conn, self.album["id"], self.track_a)
        result = add_track_to_album(self.conn, self.album["id"], self.track_a)
        self.assertTrue(result["already_exists"])
        album = get_album(self.conn, self.album["id"])
        self.assertEqual(len(album["tracks"]), 1)

    def test_remove_track_from_album(self) -> None:
        added = add_track_to_album(self.conn, self.album["id"], self.track_a)
        album_track_id = added["album_track_id"]
        self.assertTrue(remove_track_from_album(self.conn, album_track_id))
        album = get_album(self.conn, self.album["id"])
        self.assertEqual(len(album["tracks"]), 0)
        row = self.conn.execute(
            "SELECT id FROM tracks WHERE id = ?", (self.track_a,)
        ).fetchone()
        self.assertIsNotNone(row)

    def test_reorder_persists(self) -> None:
        a = add_track_to_album(self.conn, self.album["id"], self.track_a)
        b = add_track_to_album(self.conn, self.album["id"], self.track_b)
        c = add_track_to_album(self.conn, self.album["id"], self.track_c)
        self.assertTrue(
            reorder_album_tracks(
                self.conn,
                self.album["id"],
                [c["album_track_id"], a["album_track_id"], b["album_track_id"]],
            )
        )
        conn2 = connect(self.db_path)
        album = get_album(conn2, self.album["id"])
        names = [t["display_name"] for t in album["tracks"]]
        self.assertEqual(names, ["Beat C.mp3", "Beat A.mp3", "Beat B.mp3"])

    def test_track_in_multiple_albums(self) -> None:
        album2 = create_album(self.conn, "Other Project")
        add_track_to_album(self.conn, self.album["id"], self.track_a)
        add_track_to_album(self.conn, album2["id"], self.track_a)
        self.assertEqual(get_album(self.conn, self.album["id"])["track_count"], 1)
        self.assertEqual(get_album(self.conn, album2["id"])["track_count"], 1)

    def test_active_album_and_list(self) -> None:
        set_active_album_id(self.conn, self.album["id"])
        albums = list_albums(self.conn)
        self.assertEqual(len(albums), 1)
        self.assertEqual(albums[0]["label"], "Artist X — Project")


class LegacyMigrationTests(unittest.TestCase):
    def test_migrate_pool_and_slots(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        db_path = Path(tmp.name) / "legacy.db"
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        conn.executescript(
            """
            CREATE TABLE albums (
                id INTEGER PRIMARY KEY, name TEXT, artist TEXT, notes TEXT,
                created_at TEXT, updated_at TEXT
            );
            CREATE TABLE tracks (
                id INTEGER PRIMARY KEY, path TEXT, display_name TEXT,
                bpm INTEGER, key TEXT, scale TEXT, genres TEXT, moods TEXT,
                instruments TEXT, metadata_source TEXT, fields_from_tags TEXT,
                fields_from_analysis TEXT, analysis_status TEXT,
                imported_at TEXT, file_mtime REAL
            );
            CREATE TABLE album_tracks (
                id INTEGER PRIMARY KEY, album_id INTEGER, track_id INTEGER,
                pool_position INTEGER, note TEXT, added_at TEXT,
                UNIQUE(album_id, track_id)
            );
            CREATE TABLE album_slots (
                id INTEGER PRIMARY KEY, album_id INTEGER, position INTEGER,
                title TEXT, selected_track_id INTEGER
            );
            CREATE TABLE album_candidates (
                id INTEGER PRIMARY KEY, album_slot_id INTEGER, track_id INTEGER,
                note TEXT, created_at TEXT
            );
            INSERT INTO albums VALUES (1, 'Legacy', 'Artist', '', 't', 't');
            INSERT INTO tracks VALUES (1, '/a.mp3', 'A', 140, 'A', 'minor', '[]', '[]', '[]', 'analysis', '[]', '[]', 'done', 't', 1);
            INSERT INTO tracks VALUES (2, '/b.mp3', 'B', 150, 'B', 'minor', '[]', '[]', '[]', 'analysis', '[]', '[]', 'done', 't', 1);
            INSERT INTO album_slots VALUES (1, 1, 1, 'Track 1', 1);
            INSERT INTO album_tracks VALUES (1, 1, 2, 1, NULL, 't');
            """
        )
        conn.commit()
        conn.close()

        migrated = connect(db_path)
        album = get_album(migrated, 1)
        self.assertEqual(album["track_count"], 2)
        names = [t["display_name"] for t in album["tracks"]]
        self.assertEqual(names[0], "A")
        self.assertIn("B", names)
        tmp.cleanup()


if __name__ == "__main__":
    unittest.main()
