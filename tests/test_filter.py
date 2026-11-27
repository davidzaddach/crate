"""Tests for file format normalization and library filtering."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from crate.index.db import (
    FILE_CREATED_AT_DISK_MIGRATION_KEY,
    _migrate_file_created_at,
    connect,
    upsert_track,
)
from crate.index.scanner import (
    file_created_at_from_stat,
    normalize_file_format,
    normalize_track_title,
    song_group_key,
)
from crate.models.track_metadata import TrackMetadata
from crate.search.filter import QueryFilters, count_query_tracks, query_tracks


def _seed_track(
    conn,
    path: str,
    *,
    bpm: int = 140,
    genres: list[str] | None = None,
    moods: list[str] | None = None,
    instruments: list[str] | None = None,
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
        moods=moods or [],
        instruments=instruments or [],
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

    def test_filter_by_name(self) -> None:
        filters = QueryFilters(name="trap")
        tracks = query_tracks(self.conn, filters)
        self.assertEqual(len(tracks), 2)
        self.assertEqual({t.display_name for t in tracks}, {"trap1.wav", "trap2.mp3"})

    def test_filter_by_name_matches_stem_without_extension(self) -> None:
        filters = QueryFilters(name="trap1")
        tracks = query_tracks(self.conn, filters)
        self.assertEqual(len(tracks), 1)
        self.assertEqual(tracks[0].display_name, "trap1.wav")

    def test_filter_by_name_matches_song_group_key(self) -> None:
        _seed_track(self.conn, "/beats/boardbistro_140BPM_Amin.wav", bpm=140, genres=["Trap"])
        filters = QueryFilters(name="boardbistro")
        tracks = query_tracks(self.conn, filters)
        self.assertEqual(len(tracks), 1)
        self.assertEqual(tracks[0].display_name, "boardbistro_140BPM_Amin.wav")


class InstrumentFilterTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = connect(Path(self.tmp.name) / "test.db")
        _seed_track(
            self.conn,
            "/beats/piano.wav",
            genres=["Hip Hop"],
            instruments=["Piano"],
        )
        _seed_track(
            self.conn,
            "/beats/drums.wav",
            genres=["Hip Hop"],
            instruments=["Drums", "Bass"],
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_filter_by_instrument(self) -> None:
        filters = QueryFilters(instrument="Piano")
        tracks = query_tracks(self.conn, filters)
        self.assertEqual(len(tracks), 1)
        self.assertEqual(tracks[0].display_name, "piano.wav")
        self.assertEqual(tracks[0].instruments, ["Piano"])

    def test_filter_by_shared_instrument(self) -> None:
        filters = QueryFilters(instrument="Bass")
        tracks = query_tracks(self.conn, filters)
        self.assertEqual(len(tracks), 1)
        self.assertEqual(tracks[0].display_name, "drums.wav")


class DedupeByTitleTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = connect(Path(self.tmp.name) / "test.db")
        _seed_track(
            self.conn,
            "/beats/My Beat.wav",
            format="wav",
            file_mtime=1_700_000_000.0,
        )
        conn = self.conn
        conn.execute(
            """
            INSERT INTO tracks (
                path, display_name, bpm, key, scale, genres, moods, instruments,
                metadata_source, fields_from_tags, fields_from_analysis,
                analysis_status, imported_at, file_mtime, format, song_group_key
            ) VALUES (?, ?, 140, 'A', 'minor', '[]', '[]', '[]',
                      'analysis', '[]', '[]', 'done', '2026-01-01', ?, 'mp3', ?)
            """,
            (
                "/beats/My Beat.mp3",
                "My Beat.mp3",
                1_800_000_000.0,
                song_group_key("My Beat.mp3"),
            ),
        )
        conn.commit()

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_same_title_returns_one_row_prefers_wav(self) -> None:
        tracks = query_tracks(self.conn, QueryFilters())
        self.assertEqual(len(tracks), 1)
        self.assertEqual(tracks[0].format, "wav")
        self.assertEqual(tracks[0].formats, ["WAV", "MP3"])

    def test_count_dedupes_by_title(self) -> None:
        self.assertEqual(count_query_tracks(self.conn, QueryFilters()), 1)

    def test_normalize_track_title_strips_extension(self) -> None:
        self.assertEqual(normalize_track_title("My Beat.wav"), "my beat")
        self.assertEqual(normalize_track_title("My Beat.mp3"), "my beat")


class SortFilterTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "test.db"
        self.conn = connect(self.db_path)
        _seed_track(self.conn, "/beats/old.wav", file_mtime=1_700_000_000.0)
        _seed_track(self.conn, "/beats/new.mp3", file_mtime=1_800_000_000.0)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_sort_by_file_created_at_desc(self) -> None:
        self.conn.execute(
            "UPDATE tracks SET file_created_at = ? WHERE path = ?",
            (1_700_000_000.0, "/beats/old.wav"),
        )
        self.conn.execute(
            "UPDATE tracks SET file_created_at = ? WHERE path = ?",
            (1_800_000_000.0, "/beats/new.mp3"),
        )
        self.conn.commit()
        tracks = query_tracks(
            self.conn, QueryFilters(sort_by="file_created_at", sort_dir="desc")
        )
        self.assertEqual([t.display_name for t in tracks], ["new.mp3", "old.wav"])

    def test_sort_by_imported_at_alias_uses_file_created_at(self) -> None:
        self.conn.execute(
            "UPDATE tracks SET file_created_at = ? WHERE path = ?",
            (1_700_000_000.0, "/beats/old.wav"),
        )
        self.conn.execute(
            "UPDATE tracks SET file_created_at = ? WHERE path = ?",
            (1_800_000_000.0, "/beats/new.mp3"),
        )
        self.conn.commit()
        tracks = query_tracks(
            self.conn, QueryFilters(sort_by="imported_at", sort_dir="desc")
        )
        self.assertEqual([t.display_name for t in tracks], ["new.mp3", "old.wav"])

    def test_sort_by_display_name_asc(self) -> None:
        tracks = query_tracks(
            self.conn, QueryFilters(sort_by="display_name", sort_dir="asc")
        )
        self.assertEqual([t.display_name for t in tracks], ["new.mp3", "old.wav"])


class FileCreatedAtMigrationTests(unittest.TestCase):
    def test_migration_reads_birthtime_from_disk(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            db_path = tmp_path / "test.db"
            audio = tmp_path / "beat.wav"
            audio.write_bytes(b"RIFF" + b"\x00" * 40)
            expected = file_created_at_from_stat(audio.stat())

            conn = connect(db_path)
            _seed_track(conn, str(audio), file_mtime=audio.stat().st_mtime)
            conn.execute("UPDATE tracks SET file_created_at = file_mtime")
            conn.execute(
                "DELETE FROM app_settings WHERE key = ?",
                (FILE_CREATED_AT_DISK_MIGRATION_KEY,),
            )
            conn.commit()

            _migrate_file_created_at(conn)
            row = conn.execute("SELECT file_created_at FROM tracks").fetchone()
            self.assertEqual(float(row["file_created_at"]), expected)


if __name__ == "__main__":
    unittest.main()
