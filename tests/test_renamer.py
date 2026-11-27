"""Tests for file renaming."""

from __future__ import annotations

import unittest
from pathlib import Path

from crate.analysis.analyzer import AnalysisResult
from crate.index.renamer import (
    build_new_filename,
    rename_file,
    rename_file_to_stem,
    sanitize_filename_stem,
    strip_existing_bpm,
)


class RenamerTests(unittest.TestCase):
    def test_strip_existing_bpm(self) -> None:
        self.assertEqual(strip_existing_bpm("My Beat_140BPM"), "My Beat")
        self.assertEqual(strip_existing_bpm("My Beat 140 bpm"), "My Beat")
        self.assertEqual(strip_existing_bpm("My Beat"), "My Beat")

    def test_build_new_filename(self) -> None:
        result = AnalysisResult(
            bpm=140,
            key="A",
            scale="minor",
            key_strength=0.9,
        )
        original = Path("/music/My Beat.wav")
        new_path = build_new_filename(original, result)
        self.assertEqual(new_path.name, "My Beat_140BPM_Amin.wav")

    def test_replace_metadata_suffix_in_either_order(self) -> None:
        result = AnalysisResult(bpm=100, key="D", scale="minor", key_strength=0.9)
        for suffix in ("_Cmin_90BPM", "_90BPM_Cmin", "_Cmin_90BPM_Csmaj_105BPM",
                       " - Bbminor - 90 bpm", "_0BPM_", "_Dmin", "_100BPM_Dmin"):
            with self.subTest(suffix=suffix):
                original = Path(f"90BPM im Club{suffix}.MP3")
                renamed = build_new_filename(original, result)
                self.assertEqual(renamed.name, "90BPM im Club_100BPM_Dmin.MP3")
                self.assertEqual(build_new_filename(renamed, result), renamed)

    def test_rename_file_moves_asd_sidecar(self) -> None:
        import tempfile

        result = AnalysisResult(
            bpm=140,
            key="A",
            scale="minor",
            key_strength=0.9,
        )
        with tempfile.TemporaryDirectory() as tmp:
            original = Path(tmp) / "My Beat.wav"
            asd = Path(tmp) / "My Beat.wav.asd"
            original.write_bytes(b"test")
            asd.write_bytes(b"asd")

            new_path = rename_file(original, result)
            self.assertEqual(new_path.name, "My Beat_140BPM_Amin.wav")
            self.assertFalse(asd.is_file())
            self.assertTrue(Path(tmp, "My Beat_140BPM_Amin.wav.asd").is_file())

    def test_rename_file_to_stem(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            original = Path(tmp) / "Old Name.wav"
            original.write_bytes(b"test")
            new_path = rename_file_to_stem(original, "New Name")
            self.assertEqual(new_path.name, "New Name.wav")
            self.assertFalse(original.is_file())

    def test_sanitize_filename_stem_rejects_empty(self) -> None:
        with self.assertRaises(ValueError):
            sanitize_filename_stem("   ")

    def test_build_new_filename_strips_old_bpm(self) -> None:
        result = AnalysisResult(
            bpm=150,
            key="C",
            scale="major",
            key_strength=0.9,
        )
        original = Path("/music/My Beat_140BPM.wav")
        new_path = build_new_filename(original, result)
        self.assertEqual(new_path.name, "My Beat_150BPM_Cmaj.wav")


if __name__ == "__main__":
    unittest.main()
