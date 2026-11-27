"""Tests for album tracklist operations."""

from __future__ import annotations

import sqlite3
import tempfile
import unittest
from pathlib import Path

from crate.index.albums import (
    add_track_to_album,
    add_tracks_to_album,
    create_album,
    get_album,
    list_albums,
    remove_track_from_album,
    remove_tracks_from_album,
    remove_tracks_from_all_albums,
    reorder_album_tracks,
    set_active_album_id,
    transfer_album_track,
)
from crate.index.db import connect, delete_tracks, get_gui_settings, restore_tracks, set_gui_settings, delete_tracks, get_gui_settings, restore_tracks, set_gui_settings
from crate.index.scanner import normalize_file_format, song_group_key


def _seed_track(conn: sqlite3.Connection, name: str) -> int:
    path = f"/tmp/{name}"
    cur = conn.execute(
        """
        INSERT INTO tracks (
            path, display_name, bpm, key, scale, genres, moods, instruments,
            metadata_source, fields_from_tags, fields_from_analysis,
            analysis_status, imported_at, file_mtime, format, song_group_key
        ) VALUES (?, ?, 140, 'A', 'minor', '[]', '[]', '[]',
                  'analysis', '[]', '[]', 'done', '2026-01-01', 1.0, ?, ?)
        """,
        (path, name, normalize_file_format(path), song_group_key(name)),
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

    def test_add_multiple_tracks_to_album(self) -> None:
        result = add_tracks_to_album(
            self.conn, self.album["id"], [self.track_a, self.track_b, self.track_c]
        )
        self.assertEqual(result["added"], 3)
        self.assertEqual(result["skipped"], 0)
        album = get_album(self.conn, self.album["id"])
        self.assertEqual(len(album["tracks"]), 3)

    def test_bulk_add_at_start_preserves_order(self) -> None:
        existing = add_track_to_album(self.conn, self.album["id"], self.track_c)
        self.assertIsNotNone(existing)
        result = add_tracks_to_album(
            self.conn,
            self.album["id"],
            [self.track_a, self.track_b],
            position=1,
        )
        self.assertEqual(result["added"], 2)
        album = get_album(self.conn, self.album["id"])
        names = [t["display_name"] for t in album["tracks"]]
        self.assertEqual(names, ["Beat A.mp3", "Beat B.mp3", "Beat C.mp3"])

    def test_bulk_add_skips_duplicates(self) -> None:
        add_track_to_album(self.conn, self.album["id"], self.track_a)
        result = add_tracks_to_album(
            self.conn, self.album["id"], [self.track_a, self.track_b]
        )
        self.assertEqual(result["added"], 1)
        self.assertEqual(result["skipped"], 1)

    def test_add_multiple_tracks_to_album(self) -> None:
        result = add_tracks_to_album(
            self.conn, self.album["id"], [self.track_a, self.track_b, self.track_c]
        )
        self.assertEqual(result["added"], 3)
        self.assertEqual(result["skipped"], 0)
        album = get_album(self.conn, self.album["id"])
        self.assertEqual(len(album["tracks"]), 3)

    def test_bulk_add_skips_duplicates(self) -> None:
        add_track_to_album(self.conn, self.album["id"], self.track_a)
        result = add_tracks_to_album(
            self.conn, self.album["id"], [self.track_a, self.track_b]
        )
        self.assertEqual(result["added"], 1)
        self.assertEqual(result["skipped"], 1)

    def test_prevent_duplicate_add(self) -> None:
        add_track_to_album(self.conn, self.album["id"], self.track_a)
        result = add_track_to_album(self.conn, self.album["id"], self.track_a)
        self.assertTrue(result["already_exists"])
        album = get_album(self.conn, self.album["id"])
        self.assertEqual(len(album["tracks"]), 1)

    def test_playlist_plays_each_arrangements_preferred_file(self) -> None:
        expected = []
        entries = []
        for name in ("Leerer Raum (Piano)", "Leerer Raum"):
            mp3 = _seed_track(self.conn, f"{name}.mp3")
            entry = add_track_to_album(self.conn, self.album["id"], mp3)
            entries.append(entry["album_track_id"])
            expected.append(_seed_track(self.conn, f"{name}.wav"))
        tracks = get_album(self.conn, self.album["id"])["tracks"]
        self.assertEqual([track["id"] for track in tracks], expected)
        self.assertEqual([track["album_track_id"] for track in tracks], entries)

    def test_dedupes_wav_and_mp3_in_album(self) -> None:
        wav_id = _seed_track(self.conn, "My Beat.wav")
        mp3_id = _seed_track(self.conn, "My Beat.mp3")
        add_track_to_album(self.conn, self.album["id"], wav_id)
        result = add_track_to_album(self.conn, self.album["id"], mp3_id)
        self.assertTrue(result["already_exists"])
        album = get_album(self.conn, self.album["id"])
        self.assertEqual(len(album["tracks"]), 1)
        self.assertEqual(album["tracks"][0]["formats"], ["WAV", "MP3"])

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

    def test_remove_tracks_from_all_albums(self) -> None:
        album_b = create_album(self.conn, "Other")
        add_track_to_album(self.conn, self.album["id"], self.track_a)
        add_track_to_album(self.conn, album_b["id"], self.track_a)
        result = remove_tracks_from_all_albums(self.conn, [self.track_a])
        self.assertEqual(result["removed"], 2)
        self.assertEqual(len(result["snapshots"]), 2)

    def test_remove_tracks_from_album(self) -> None:
        add_track_to_album(self.conn, self.album["id"], self.track_a)
        add_track_to_album(self.conn, self.album["id"], self.track_b)
        result = remove_tracks_from_album(
            self.conn, self.album["id"], [self.track_a, self.track_b]
        )
        self.assertEqual(result["removed"], 2)
        self.assertEqual(len(result["snapshots"]), 2)
        album = get_album(self.conn, self.album["id"])
        self.assertEqual(len(album["tracks"]), 0)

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

    def test_move_track_to_other_album(self) -> None:
        album2 = create_album(self.conn, "Other Project")
        added = add_track_to_album(self.conn, self.album["id"], self.track_a)
        result = transfer_album_track(
            self.conn,
            added["album_track_id"],
            album2["id"],
            copy=False,
        )
        self.assertIsNotNone(result)
        self.assertFalse(result["copied"])
        self.assertEqual(get_album(self.conn, self.album["id"])["track_count"], 0)
        self.assertEqual(get_album(self.conn, album2["id"])["track_count"], 1)

    def test_move_track_already_on_target_removes_from_source(self) -> None:
        album2 = create_album(self.conn, "Other Project")
        add_track_to_album(self.conn, self.album["id"], self.track_a)
        add_track_to_album(self.conn, album2["id"], self.track_a)
        source_entry = self.conn.execute(
            "SELECT id FROM album_tracks WHERE album_id = ? LIMIT 1",
            (self.album["id"],),
        ).fetchone()
        result = transfer_album_track(
            self.conn,
            int(source_entry["id"]),
            album2["id"],
            copy=False,
        )
        self.assertIsNotNone(result)
        self.assertTrue(result.get("moved"))
        self.assertEqual(get_album(self.conn, self.album["id"])["track_count"], 0)
        self.assertEqual(get_album(self.conn, album2["id"])["track_count"], 1)

    def test_copy_track_to_other_album(self) -> None:
        album2 = create_album(self.conn, "Other Project")
        added = add_track_to_album(self.conn, self.album["id"], self.track_a)
        result = transfer_album_track(
            self.conn,
            added["album_track_id"],
            album2["id"],
            copy=True,
        )
        self.assertIsNotNone(result)
        self.assertTrue(result["copied"])
        self.assertEqual(get_album(self.conn, self.album["id"])["track_count"], 1)
        self.assertEqual(get_album(self.conn, album2["id"])["track_count"], 1)

    def test_track_in_multiple_albums(self) -> None:
        album2 = create_album(self.conn, "Other Project")
        add_track_to_album(self.conn, self.album["id"], self.track_a)
        add_track_to_album(self.conn, album2["id"], self.track_a)
        self.assertEqual(get_album(self.conn, self.album["id"])["track_count"], 1)
        self.assertEqual(get_album(self.conn, album2["id"])["track_count"], 1)

    def test_active_album_and_list(self) -> None:
        set_active_album_id(self.conn, self.album["id"])
        albums = list_albums(self.conn)
        self.assertEqual(len(albums), 2)
        project = next(album for album in albums if album["id"] == self.album["id"])
        self.assertEqual(project["label"], "Artist X — Project")


class DeleteTracksTests(unittest.TestCase):
    def test_delete_track_removes_file_and_db_row(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        audio = Path(tmp.name) / "gone.wav"
        audio.write_bytes(b"test")
        conn = connect(Path(tmp.name) / "lib.db")
        cur = conn.execute(
            """
            INSERT INTO tracks (
                path, display_name, bpm, key, scale, genres, moods, instruments,
                metadata_source, fields_from_tags, fields_from_analysis,
                analysis_status, imported_at, file_mtime, format
            ) VALUES (?, ?, 140, 'A', 'minor', '[]', '[]', '[]',
                      'analysis', '[]', '[]', 'done', '2026-01-01', 1.0, 'wav')
            """,
            (str(audio), audio.name),
        )
        conn.commit()
        track_id = int(cur.lastrowid)
        self.assertTrue(audio.is_file())

        result = delete_tracks(conn, [track_id])
        self.assertEqual(result["deleted"], 1)
        self.assertEqual(result["files_trashed"], 1)
        self.assertFalse(audio.is_file())
        self.assertIsNone(conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone())

        tmp.cleanup()

    def test_delete_track_moves_asd_sidecar_to_trash(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        audio = Path(tmp.name) / "beat.wav"
        asd = Path(tmp.name) / "beat.wav.asd"
        audio.write_bytes(b"test")
        asd.write_bytes(b"asd")
        conn = connect(Path(tmp.name) / "lib.db")
        cur = conn.execute(
            """
            INSERT INTO tracks (
                path, display_name, bpm, key, scale, genres, moods, instruments,
                metadata_source, fields_from_tags, fields_from_analysis,
                analysis_status, imported_at, file_mtime, format
            ) VALUES (?, ?, 140, 'A', 'minor', '[]', '[]', '[]',
                      'analysis', '[]', '[]', 'done', '2026-01-01', 1.0, 'wav')
            """,
            (str(audio), audio.name),
        )
        conn.commit()
        track_id = int(cur.lastrowid)

        result = delete_tracks(conn, [track_id])
        self.assertEqual(result["deleted"], 1)
        self.assertFalse(audio.is_file())
        self.assertFalse(asd.is_file())
        snapshot = result["snapshots"][0]
        self.assertIn("asd_trash_path", snapshot)

        tmp.cleanup()

    def test_delete_missing_file_still_removes_db_row(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        conn = connect(Path(tmp.name) / "lib.db")
        track_id = _seed_track(conn, str(Path(tmp.name) / "missing.wav"))

        result = delete_tracks(conn, [track_id])
        self.assertEqual(result["deleted"], 1)
        self.assertEqual(result["files_trashed"], 0)

        tmp.cleanup()

    def test_restore_tracks_reinserts_row_when_file_exists(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        audio = Path(tmp.name) / "back.wav"
        audio.write_bytes(b"test")
        conn = connect(Path(tmp.name) / "lib.db")
        cur = conn.execute(
            """
            INSERT INTO tracks (
                path, display_name, bpm, key, scale, genres, moods, instruments,
                metadata_source, fields_from_tags, fields_from_analysis,
                analysis_status, imported_at, file_mtime, format
            ) VALUES (?, ?, 140, 'A', 'minor', '[]', '[]', '[]',
                      'analysis', '[]', '[]', 'done', '2026-01-01', 1.0, 'wav')
            """,
            (str(audio), audio.name),
        )
        conn.commit()
        track_id = int(cur.lastrowid)
        row = conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
        snapshot = {key: row[key] for key in row.keys()}
        snapshot["trash_path"] = ""

        conn.execute("DELETE FROM tracks WHERE id = ?", (track_id,))
        conn.commit()

        result = restore_tracks(conn, [snapshot])
        self.assertEqual(result["restored"], 1)
        self.assertIsNotNone(
            conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone()
        )

        tmp.cleanup()


class DeleteTracksTests(unittest.TestCase):
    def test_delete_track_removes_file_and_db_row(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        audio = Path(tmp.name) / "gone.wav"
        audio.write_bytes(b"test")
        conn = connect(Path(tmp.name) / "lib.db")
        cur = conn.execute(
            """
            INSERT INTO tracks (
                path, display_name, bpm, key, scale, genres, moods, instruments,
                metadata_source, fields_from_tags, fields_from_analysis,
                analysis_status, imported_at, file_mtime, format
            ) VALUES (?, ?, 140, 'A', 'minor', '[]', '[]', '[]',
                      'analysis', '[]', '[]', 'done', '2026-01-01', 1.0, 'wav')
            """,
            (str(audio), audio.name),
        )
        conn.commit()
        track_id = int(cur.lastrowid)
        self.assertTrue(audio.is_file())

        result = delete_tracks(conn, [track_id])
        self.assertEqual(result["deleted"], 1)
        self.assertEqual(result["files_trashed"], 1)
        self.assertFalse(audio.is_file())
        self.assertIsNone(conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone())

        tmp.cleanup()

    def test_delete_missing_file_still_removes_db_row(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        conn = connect(Path(tmp.name) / "lib.db")
        track_id = _seed_track(conn, str(Path(tmp.name) / "missing.wav"))

        result = delete_tracks(conn, [track_id])
        self.assertEqual(result["deleted"], 1)
        self.assertEqual(result["files_trashed"], 0)

        tmp.cleanup()

    def test_restore_tracks_reinserts_row_when_file_exists(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        audio = Path(tmp.name) / "back.wav"
        audio.write_bytes(b"test")
        conn = connect(Path(tmp.name) / "lib.db")
        cur = conn.execute(
            """
            INSERT INTO tracks (
                path, display_name, bpm, key, scale, genres, moods, instruments,
                metadata_source, fields_from_tags, fields_from_analysis,
                analysis_status, imported_at, file_mtime, format
            ) VALUES (?, ?, 140, 'A', 'minor', '[]', '[]', '[]',
                      'analysis', '[]', '[]', 'done', '2026-01-01', 1.0, 'wav')
            """,
            (str(audio), audio.name),
        )
        conn.commit()
        track_id = int(cur.lastrowid)
        row = conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
        snapshot = {key: row[key] for key in row.keys()}
        snapshot["trash_path"] = ""

        conn.execute("DELETE FROM tracks WHERE id = ?", (track_id,))
        conn.commit()

        result = restore_tracks(conn, [snapshot])
        self.assertEqual(result["restored"], 1)
        self.assertIsNotNone(
            conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone()
        )

        tmp.cleanup()


class GuiSettingsTests(unittest.TestCase):
    def test_save_and_load_gui_settings(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        conn = connect(Path(tmp.name) / "settings.db")
        set_gui_settings(conn, {"view": "albums", "volume": "70"})
        loaded = get_gui_settings(conn)
        self.assertEqual(loaded["view"], "albums")
        self.assertEqual(loaded["volume"], "70")
        tmp.cleanup()


class GuiSettingsTests(unittest.TestCase):
    def test_save_and_load_gui_settings(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        conn = connect(Path(tmp.name) / "settings.db")
        set_gui_settings(conn, {"view": "albums", "volume": "70"})
        loaded = get_gui_settings(conn)
        self.assertEqual(loaded["view"], "albums")
        self.assertEqual(loaded["volume"], "70")
        tmp.cleanup()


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
