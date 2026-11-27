"""Tests for trash helper."""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from crate.index.trash import asd_path_for_audio, move_to_trash


class TrashTests(unittest.TestCase):
    def test_asd_path_for_audio(self) -> None:
        self.assertEqual(
            asd_path_for_audio(Path("/music/My Beat.wav")),
            Path("/music/My Beat.wav.asd"),
        )

    def test_move_to_trash_unlinks_on_non_macos(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            audio = Path(tmp) / "beat.wav"
            audio.write_bytes(b"test")
            with mock.patch("crate.index.trash.sys.platform", "linux"):
                self.assertEqual(move_to_trash(audio), "")
                self.assertFalse(audio.exists())

    @unittest.skipUnless(sys.platform == "darwin", "macOS trash integration")
    def test_move_to_trash_on_macos(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            audio = Path(tmp) / "beat.wav"
            audio.write_bytes(b"test")
            trash_path = move_to_trash(audio)
            self.assertTrue(trash_path)
            self.assertFalse(audio.exists())


if __name__ == "__main__":
    unittest.main()
