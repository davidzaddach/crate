"""Tests for song group key normalization."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from crate.index.db import connect, upsert_track
from crate.index.scanner import song_group_key
from crate.models.track_metadata import TrackMetadata
from crate.search.filter import QueryFilters, count_query_tracks, query_tracks


class SongGroupKeyTests(unittest.TestCase):
    def test_strips_bpm_and_key_suffix(self) -> None:
        self.assertEqual(song_group_key("My Beat.wav"), "my beat")
        self.assertEqual(song_group_key("My Beat_140BPM_Amin.mp3"), "my beat")
        self.assertEqual(song_group_key("My Beat_140BPM_Amin.wav"), "my beat")

    def test_versioned_exports_stay_separate(self) -> None:
        self.assertEqual(song_group_key("boardbistro_102BPM_Gmin.mp3"), "boardbistro")
        self.assertEqual(song_group_key("boardbistro102bpm1.mp3"), "boardbistro102bpm1")
        self.assertEqual(song_group_key("boardbistro102bpm2.mp3"), "boardbistro102bpm2")

    def test_folds_umlauts_and_spacing_for_same_beat(self) -> None:
        left = song_group_key("Heideglühn rmx 3a beat_101BPM_Bmin.mp3")
        right = song_group_key("Heidegluehn rmx3a beat_101BPM_Bmin.mp3")
        self.assertEqual(left, right)

    def test_glued_bpm_variants_stay_separate(self) -> None:
        self.assertEqual(song_group_key("nalognet82bpm.mp3"), "nalognet82bpm")
        self.assertEqual(song_group_key("nalognet88bpm.wav"), "nalognet88bpm")
        self.assertNotEqual(
            song_group_key("nalognet82bpm.mp3"),
            song_group_key("nalognet88bpm.mp3"),
        )

    def test_library_dedupes_partially_renamed_pair(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            conn = connect(Path(tmp) / "lib.db")
            for path in (f"{tmp}/My Beat.wav", f"{tmp}/My Beat_140BPM_Amin.mp3"):
                meta = TrackMetadata(
                    path=path,
                    display_name=Path(path).name,
                    bpm=140,
                    key="A",
                    scale="minor",
                    metadata_source="analysis",
                )
                upsert_track(conn, meta, 1.0)

            self.assertEqual(count_query_tracks(conn, QueryFilters()), 1)
            tracks = query_tracks(conn, QueryFilters())
            self.assertEqual(len(tracks), 1)
            self.assertEqual(tracks[0].formats, ["WAV", "MP3"])


if __name__ == "__main__":
    unittest.main()
