"""Tests for file format normalization and library filtering."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from crate.index.db import connect, upsert_track
from crate.index.scanner import normalize_file_format
from crate.models.track_metadata import TrackMetadata
from crate.search.filter import QueryFilters, count_query_tracks, query_tracks


def _seed_track(
    conn,
    path: str,
    *,
    bpm: int = 140,
    genres: list[str] | None = None,
    format: str = "",
    file_mtime: float = 1.0,
) -> int:
    meta = TrackMetadata(
        path=path,
        display_name=Path(path).name,
        format=format or normalize_file_format(path),
        bpm=bpm,
        key="A",
        scale="minor",
        genres=genres or [],
        moods=[],
        metadata_source="analysis",
    )
    upsert_track(conn, meta, file_mtime)
    row = conn.execute("SELECT id FROM tracks WHERE path = ?", (path,)).fetchone()
    return int(row["id"])


class NormalizeFileFormatTests(unittest.TestCase):
    def test_lowercase_extensions(self) -> None:
        self.assertEqual(normalize_file_format("/music/beat.wav"), "wav")
        self.assertEqual(normalize_file_format("/music/beat.mp3"), "mp3")

    def test_uppercase_extensions(self) -> None:
        self.assertEqual(normalize_file_format("/music/beat.WAV"), "wav")
        self.assertEqual(normalize_file_format("/music/beat.MP3"), "mp3")

    def test_mixed_case_extensions(self) -> None:
        self.assertEqual(normalize_file_format("/music/beat.WaV"), "wav")
        self.assertEqual(normalize_file_format("/music/beat.Mp3"), "mp3")


class FormatFilterTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "test.db"
        self.conn = connect(self.db_path)
        _seed_track(self.conn, "/beats/trap1.wav", bpm=140, genres=["Trap"])
        _seed_track(self.conn, "/beats/trap2.mp3", bpm=142, genres=["Trap"])
        _seed_track(self.conn, "/beats/house.wav", bpm=128, genres=["House"])

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_filter_wav(self) -> None:
        filters = QueryFilters(format="wav")
        tracks = query_tracks(self.conn, filters)
        self.assertEqual(count_query_tracks(self.conn, filters), 2)
        names = {t.display_name for t in tracks}
        self.assertEqual(names, {"trap1.wav", "house.wav"})

    def test_filter_mp3(self) -> None:
        filters = QueryFilters(format="mp3")
        tracks = query_tracks(self.conn, filters)
        self.assertEqual(len(tracks), 1)
        self.assertEqual(tracks[0].display_name, "trap2.mp3")

    def test_combined_filters(self) -> None:
        filters = QueryFilters(
            genre="Trap",
            bpm_min=135,
            bpm_max=145,
            format="wav",
        )
        tracks = query_tracks(self.conn, filters)
        self.assertEqual(len(tracks), 1)
        self.assertEqual(tracks[0].display_name, "trap1.wav")

    def test_no_format_filter_returns_all(self) -> None:
        filters = QueryFilters()
        self.assertEqual(count_query_tracks(self.conn, filters), 3)


class SortFilterTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "test.db"
        self.conn = connect(self.db_path)
        _seed_track(self.conn, "/beats/old.wav", file_mtime=1_700_000_000.0)
        _seed_track(self.conn, "/beats/new.mp3", file_mtime=1_800_000_000.0)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_sort_by_file_mtime_desc(self) -> None:
        tracks = query_tracks(
            self.conn, QueryFilters(sort_by="file_mtime", sort_dir="desc")
        )
        self.assertEqual([t.display_name for t in tracks], ["new.mp3", "old.wav"])

    def test_sort_by_display_name_asc(self) -> None:
        tracks = query_tracks(
            self.conn, QueryFilters(sort_by="display_name", sort_dir="asc")
        )
        self.assertEqual([t.display_name for t in tracks], ["new.mp3", "old.wav"])


if __name__ == "__main__":
    unittest.main()
