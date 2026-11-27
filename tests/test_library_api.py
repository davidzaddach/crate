"""Tests for the GUI library API."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from crate.gui.library_api import LibraryApi
from crate.index.albums import add_track_to_album, create_album
from crate.index.db import connect, get_beats_path, set_beats_path
from crate.index.inbox import ensure_inbox_album
from crate.index.scanner import normalize_file_format, song_group_key


@patch("crate.gui.library_api.start_audio_server", return_value=(MagicMock(), 12345))
class StartImportTests(unittest.TestCase):
    def test_does_not_update_beats_path_when_import_running(self, _mock_audio) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            folder1 = Path(tmp) / "folder1"
            folder2 = Path(tmp) / "folder2"
            folder1.mkdir()
            folder2.mkdir()
            db_path = Path(tmp) / "lib.db"

            api = LibraryApi()
            api._db_path = db_path
            api._import_state["running"] = True

            conn = connect(db_path)
            set_beats_path(conn, str(folder1))

            result = api.start_import(str(folder2))
            self.assertFalse(result["ok"])
            self.assertEqual(result["error"], "Import already running")
            self.assertEqual(get_beats_path(connect(db_path)), str(folder1.resolve()))


@patch("crate.gui.library_api.start_audio_server", return_value=(MagicMock(), 12345))
class TracklistFilterApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "lib.db"
        self.conn = connect(self.db_path)
        self.api = LibraryApi()
        self.api._db_path = self.db_path
        self.inbox_id = ensure_inbox_album(self.conn)
        self.other = create_album(self.conn, "Tape")
        for name in ("Inbox Beat.mp3", "Tape Beat.mp3"):
            path = f"/tmp/{name}"
            self.conn.execute(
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
        self.conn.commit()
        inbox_row = self.conn.execute(
            "SELECT id FROM tracks WHERE path = ?", ("/tmp/Inbox Beat.mp3",)
        ).fetchone()
        tape_row = self.conn.execute(
            "SELECT id FROM tracks WHERE path = ?", ("/tmp/Tape Beat.mp3",)
        ).fetchone()
        add_track_to_album(self.conn, self.inbox_id, int(inbox_row["id"]))
        add_track_to_album(self.conn, self.other["id"], int(tape_row["id"]))

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_explicit_add_preserves_inbox_for_single_and_bulk(self, _mock_audio):
        track = self.api.get_album(self.inbox_id)["tracks"][0]
        self.assertTrue(self.api.add_to_tracklist(self.other["id"], track["id"])["ok"])
        another = self.api.create_album("Another")
        self.assertEqual(self.api.add_many_to_tracklist(another["id"], [track["id"]])["added"], 1)
        for album in (self.inbox_id, self.other["id"], another["id"]):
            self.assertIn(track["id"], [t["id"] for t in self.api.get_album(album)["tracks"]])

    def test_library_transfer_resolves_variant_and_preserves_other_playlists(self, _mock_audio):
        wav = self.conn.execute(
            """INSERT INTO tracks (path, display_name, imported_at, file_mtime, format, song_group_key)
               VALUES ('/tmp/Inbox Beat.wav', 'Inbox Beat.wav', '', 1, 'wav', ?)""",
            (song_group_key("Inbox Beat.mp3"),),
        ).lastrowid
        self.conn.commit()
        entry, = self.api.playlist_entries_for_tracks(self.inbox_id, [wav])
        self.assertTrue(self.api.copy_to_tracklist(entry["album_track_id"], self.other["id"])["ok"])
        destination = self.api.create_album("Neue Playlist")
        self.assertTrue(self.api.move_to_tracklist(entry["album_track_id"], destination["id"])["ok"])
        self.assertEqual(self.api.get_album(self.inbox_id)["track_count"], 0)
        self.assertEqual(self.api.get_album(self.other["id"])["track_count"], 2)
        self.assertEqual(self.api.get_album(destination["id"])["track_count"], 1)

    def test_offline_playlist_operations_replay_in_order(self, _mock_audio):
        source, target = self.inbox_id, self.other["id"]
        first = self.api.get_album(source)["tracks"][0]["album_track_id"]
        anchor = self.api.get_album(target)["tracks"][0]["album_track_id"]

        def add(album_id, name):
            track_id = self.conn.execute(
                """INSERT INTO tracks (path, display_name, imported_at, file_mtime, format, song_group_key)
                   VALUES (?, ?, '', 1, 'mp3', ?)""",
                (f"/tmp/{name}.mp3", name, song_group_key(name)),
            ).lastrowid
            self.conn.commit()
            add_track_to_album(self.conn, album_id, track_id)
            return self.api.get_album(album_id)["tracks"][-1]["album_track_id"]

        second = add(source, "Second")
        inserted_on_mac = add(target, "Inserted on Mac")

        def place(from_id, to_id, entry, relative_to, after=False):
            return self.api.sync_offline_playlist_move(
                from_id, to_id, entry, relative_to, after, None, None, relative=True
            )

        self.assertEqual(place(source, source, second, first)["orders"][str(source)], [second, first])
        moved = place(source, target, second, anchor)
        self.assertEqual(moved["orders"], {str(source): [first], str(target): [second, anchor, inserted_on_mac]})
        self.assertEqual(place(source, target, second, anchor), moved)
        self.assertEqual(
            place(target, target, second, anchor, after=True)["orders"][str(target)],
            [anchor, second, inserted_on_mac],
        )
        self.assertTrue(place(target, target, second, first)["conflict"])
        self.assertEqual(
            [track["album_track_id"] for track in self.api.get_album(target)["tracks"]],
            [anchor, second, inserted_on_mac],
        )

    def test_tracklist_filter_string(self, _mock_audio) -> None:
        all_tracks = self.api.get_tracks()
        inbox_tracks = self.api.get_tracks(tracklist=str(self.inbox_id))
        unassigned = self.api.get_tracks(tracklist="unassigned")
        self.assertEqual(all_tracks["total"], 2)
        self.assertEqual(inbox_tracks["total"], 1)
        self.assertEqual(unassigned["total"], 0)
        self.assertEqual(inbox_tracks["tracks"][0]["display_name"], "Inbox Beat.mp3")
        self.assertIn("Neu", inbox_tracks["tracks"][0]["albums"])

    def test_search_filter(self, _mock_audio) -> None:
        all_tracks = self.api.get_tracks()
        board_tracks = self.api.get_tracks(search="Inbox")
        self.assertEqual(all_tracks["total"], 2)
        self.assertEqual(board_tracks["total"], 1)
        self.assertEqual(board_tracks["tracks"][0]["display_name"], "Inbox Beat.mp3")

    def test_search_filter_kwargs(self, _mock_audio) -> None:
        board_tracks = self.api.get_tracks(search="Tape")
        self.assertEqual(board_tracks["total"], 1)
        self.assertEqual(board_tracks["tracks"][0]["display_name"], "Tape Beat.mp3")

    def test_remove_tracks_from_tracklist_accepts_single_id(self, _mock_audio) -> None:
        tape_track_id = int(
            self.conn.execute(
                "SELECT id FROM tracks WHERE path = ?", ("/tmp/Tape Beat.mp3",)
            ).fetchone()["id"]
        )
        self.conn.close()
        result = self.api.remove_tracks_from_tracklist(self.other["id"], tape_track_id)
        self.assertTrue(result["ok"])
        self.assertEqual(result["removed"], 1)

    def test_remove_tracks_from_tracklist(self, _mock_audio) -> None:
        tape_track_id = int(
            self.conn.execute(
                "SELECT id FROM tracks WHERE path = ?", ("/tmp/Tape Beat.mp3",)
            ).fetchone()["id"]
        )
        self.conn.close()
        result = self.api.remove_tracks_from_tracklist(self.other["id"], [tape_track_id])
        self.assertTrue(result["ok"])
        self.assertEqual(result["removed"], 1)
        self.assertEqual(result["album_label"], "Tape")
        self.assertEqual(len(result["snapshots"]), 1)
        filtered = self.api.get_tracks(tracklist=str(self.other["id"]))
        self.assertEqual(filtered["total"], 0)

    @patch("crate.index.db.move_to_trash", return_value="/tmp/trash")
    def test_delete_tracks_via_api(self, _mock_trash, _mock_audio) -> None:
        track_id = int(
            self.conn.execute(
                "SELECT id FROM tracks WHERE path = ?", ("/tmp/Tape Beat.mp3",)
            ).fetchone()["id"]
        )
        self.conn.close()
        result = self.api.delete_tracks([track_id])
        self.assertTrue(result["ok"])
        self.assertEqual(result["deleted"], 1)

    @patch("crate.gui.library_api.save_tags_to_files")
    def test_save_tags_passes_artist_composer(self, mock_save, _mock_audio) -> None:
        track_id = int(
            self.conn.execute("SELECT id FROM tracks WHERE path = ?", ("/tmp/Inbox Beat.mp3",)).fetchone()["id"]
        )
        result = self.api.save_tags([track_id], "My Artist", "My Composer")
        self.assertTrue(result["ok"])
        mock_save.assert_called_once()
        self.assertEqual(
            mock_save.call_args.kwargs["tag_meta"],
            {"artist": "My Artist", "composer": "My Composer"},
        )


if __name__ == "__main__":
    unittest.main()
