import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from crate.gui.library_api import LibraryApi
from crate.index.albums import add_track_to_album, create_album
from crate.index.db import connect, upsert_track
from crate.index.importer import import_folder, import_paths
from crate.models.track_metadata import TrackMetadata


class PlaylistMoveTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.folder = self.root / "Downloads" / "Treblo"
        self.folder.mkdir(parents=True)
        home = patch("crate.index.playlist_move.Path.home", return_value=self.root)
        home.start()
        self.addCleanup(home.stop)
        self.db = self.root / "crate.db"
        self.conn = connect(self.db)
        self.addCleanup(self.conn.close)
        with patch("crate.gui.library_api.start_audio_server", return_value=(None, 12345)):
            self.api = LibraryApi()
        self.api._db_path = self.db
        self.album = create_album(self.conn, "Auswahl")["id"]
        self.other = create_album(self.conn, "Weitere")["id"]
        self.wav = self.folder / "Mein Bass - Treblo_92BPM_Csmin.wav"
        self.mp3 = self.folder / "Mein Bass - Treblo.mp3"
        self.stem = self.folder / "Mein Bass - vocals - Treblo.wav"
        for path in (self.wav, self.mp3, self.stem):
            path.write_bytes(path.name.encode())
            upsert_track(self.conn, TrackMetadata(path=str(path), display_name=path.name), 1.0)
        self.ids = {Path(r["path"]): r["id"] for r in self.conn.execute("SELECT id,path FROM tracks")}
        for path in (self.wav, self.stem):
            add_track_to_album(self.conn, self.album, self.ids[path])
        add_track_to_album(self.conn, self.other, self.ids[self.mp3])

    def test_move_and_play_from_both_playlists(self):
        initial = self.api.preview_playlist_move(self.album)
        self.assertEqual(Path(initial["target"]), self.folder / "Auswahl")
        plan = self.api.preview_playlist_move(self.album, "Final")
        target = Path(plan["target"])
        self.assertFalse(target.exists())
        self.assertEqual({r["source"] for r in plan["rows"]}, {str(self.wav), str(self.mp3)})
        result = self.api.confirm_playlist_move(self.album, "Final", plan["token"])
        self.assertEqual(result, {"ok": True, "moved": 2, "leftovers": []})
        for path in (self.wav, self.mp3):
            self.assertFalse(path.exists())
            self.assertEqual(self.api._resolve_audio_path(self.ids[path]), target / path.name)
            self.assertEqual((target / path.name).read_bytes(), path.name.encode())
        for album in (self.album, self.other):
            track = next(t for t in self.api.get_album(album)["tracks"] if t["id"] != self.ids[self.stem])
            self.assertEqual(self.api._resolve_audio_path(track["id"]).parent, target)
        self.assertTrue(self.stem.exists())
        repeat = self.api.preview_playlist_move(self.album, "Final")
        self.assertEqual(Path(repeat["target"]), target)
        self.assertFalse(repeat["can_move"])
        self.assertTrue(all(r["status"] == "Bereits im Zielordner" for r in repeat["rows"]))

    def test_late_conflict_stops_entire_move(self):
        plan = self.api.preview_playlist_move(self.album)
        target = Path(plan["target"])
        target.mkdir()
        existing = target / self.mp3.name
        existing.write_bytes(b"keep")
        self.assertFalse(self.api.confirm_playlist_move(self.album, "Auswahl", plan["token"])["ok"])
        self.assertFalse(self.api.preview_playlist_move(self.album)["can_move"])
        self.assertEqual(existing.read_bytes(), b"keep")
        self.assertFalse((target / self.wav.name).exists())
        self.assertTrue(self.wav.exists())
        self.assertTrue(self.mp3.exists())

    def test_failure_during_move_preserves_files_and_index(self):
        plan = self.api.preview_playlist_move(self.album)
        link = os.link

        def fail_second(source, target):
            if source == self.mp3:
                raise FileExistsError("conflict")
            link(source, target)

        with patch("crate.index.playlist_move.os.link", side_effect=fail_second):
            result = self.api.confirm_playlist_move(self.album, "Auswahl", plan["token"])
        self.assertFalse(result["ok"])
        self.assertEqual(list(Path(plan["target"]).iterdir()), [])
        for path in (self.wav, self.mp3):
            self.assertEqual(self.api._resolve_audio_path(self.ids[path]), path)

    def test_folder_and_drop_filter_by_export_marker(self):
        for vendor in ("Treblo", "Sonauto"):
            for kind in ("vocals", "bass", "drums", "instrumentals"):
                (self.folder / f"Song - {kind} - {vendor} (1)_0BPM_.wav").touch()
        with patch("crate.index.importer._import_scanned_tracks", side_effect=lambda tracks, **kw: tracks):
            folder = import_folder(self.folder)
            dropped = import_paths([*self.folder.iterdir(), self.folder])
        for tracks in (folder, dropped):
            self.assertEqual(sorted(t.path for t in tracks), sorted((self.wav, self.mp3)))
