import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from crate.index import instrumentals
from crate.index.db import connect, upsert_track
from crate.models.track_metadata import TrackMetadata


class InstrumentalTests(unittest.TestCase):
    def test_exports_marks_and_multiple_arrangements(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            conn = connect(folder / "library.db")
            songs = []
            for name in ("Song", "Song (Piano)"):
                for ext in ("mp3", "wav"):
                    path = folder / f"{name} - Treblo.{ext}"
                    path.touch()
                    upsert_track(conn, TrackMetadata(path=str(path), display_name=path.name), 1.0)
                (folder / f"{name} - instrumentals - Treblo.wav").touch()
            groups = instrumentals.variants(conn)
            for key, rows in groups.items():
                expected = "Song (Piano)" if "piano" in key else "Song"
                self.assertEqual(instrumentals.playback(rows), folder / f"{expected} - instrumentals - Treblo.wav")
                songs.append({"id": rows[0]["id"]})
            instrumentals.annotate(conn, songs)
            self.assertTrue(all(s["has_instrumental"] for s in songs))
            ids = [s["id"] for s in songs]
            instrumentals.mark(conn, ids, True)
            instrumentals.annotate(conn, songs)
            self.assertTrue(all(s["instrumental_piece"] and not s["has_instrumental"] for s in songs))
            instrumentals.mark(conn, ids, False)
            instrumentals.annotate(conn, songs)
            self.assertTrue(all(s["has_instrumental"] for s in songs))
            conn.close()

    def test_generator_publishes_only_completed_wav(self):
        def separate(command, **kwargs):
            self.assertEqual(command[command.index("--single_stem") + 1], "Instrumental")
            self.assertEqual(command[command.index("--output_format") + 1], "WAV")
            (Path(command[command.index("--output_dir") + 1]) / "Instrumental.wav").write_bytes(b"X" * 50)
            return SimpleNamespace(returncode=0)

        with tempfile.TemporaryDirectory() as tmp, patch.object(instrumentals.shutil, "which", return_value="/bin/sh"), patch.object(instrumentals.subprocess, "run", side_effect=separate):
            target = instrumentals.generate(Path(tmp) / "Song.wav", Path(tmp))
            self.assertEqual(target.read_bytes(), b"X" * 50)
