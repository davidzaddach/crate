"""Tests for tag write and rename file operations."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from unittest.mock import patch

from crate.index.db import connect, get_track_by_id, upsert_track
from crate.index.file_apply import (
    analyze_tags_for_tracks,
    manual_rename_track_stem,
    rename_track_files,
    save_tags_to_files,
)
from crate.models.track_metadata import TrackMetadata


class FileApplyTests(unittest.TestCase):
    def test_rename_updates_db_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            db_path = tmp_path / "lib.db"
            conn = connect(db_path)

            audio = tmp_path / "My Beat.wav"
            asd = tmp_path / "My Beat.wav.asd"
            audio.write_bytes(b"RIFF" + b"\x00" * 40)
            asd.write_bytes(b"asd")

            meta = TrackMetadata(
                path=str(audio),
                display_name=audio.name,
                bpm=140,
                key="A",
                scale="minor",
                format="wav",
                metadata_source="analysis",
            )
            upsert_track(conn, meta, audio.stat().st_mtime)
            row = conn.execute("SELECT id FROM tracks WHERE path = ?", (str(audio),)).fetchone()
            track_id = int(row["id"])

            result = rename_track_files(conn, [track_id])
            self.assertEqual(result["renamed"], 1)

            updated = get_track_by_id(conn, track_id)
            assert updated is not None
            new_path = Path(updated["path"])
            self.assertTrue(new_path.is_file())
            self.assertEqual(new_path.name, "My Beat_140BPM_Amin.wav")
            self.assertEqual(updated["display_name"], new_path.name)
            self.assertFalse(asd.is_file())
            self.assertTrue((tmp_path / "My Beat_140BPM_Amin.wav.asd").is_file())

    def test_manual_rename_expands_song_group(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            conn = connect(tmp_path / "lib.db")
            wav = tmp_path / "My Beat.wav"
            mp3 = tmp_path / "My Beat.mp3"
            wav.write_bytes(b"wav")
            mp3.write_bytes(b"mp3")
            for path in (wav, mp3):
                meta = TrackMetadata(
                    path=str(path),
                    display_name=path.name,
                    bpm=140,
                    key="A",
                    scale="minor",
                    format=path.suffix.lstrip("."),
                    metadata_source="analysis",
                )
                upsert_track(conn, meta, 1.0)
            wav_id = int(
                conn.execute("SELECT id FROM tracks WHERE path = ?", (str(wav),)).fetchone()["id"]
            )

            result = manual_rename_track_stem(conn, [wav_id], "Renamed Beat")
            self.assertEqual(result["renamed"], 2)
            self.assertTrue((tmp_path / "Renamed Beat.wav").is_file())
            self.assertTrue((tmp_path / "Renamed Beat.mp3").is_file())

    def test_rename_preserves_file_created_at(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            conn = connect(tmp_path / "lib.db")
            audio = tmp_path / "My Beat.wav"
            audio.write_bytes(b"RIFF" + b"\x00" * 40)
            meta = TrackMetadata(
                path=str(audio),
                display_name=audio.name,
                bpm=140,
                key="A",
                scale="minor",
                format="wav",
                metadata_source="analysis",
            )
            upsert_track(conn, meta, 1_700_000_000.0, 1_600_000_000.0)
            track_id = int(
                conn.execute("SELECT id FROM tracks WHERE path = ?", (str(audio),)).fetchone()["id"]
            )

            rename_track_files(conn, [track_id])

            updated = get_track_by_id(conn, track_id)
            assert updated is not None
            self.assertEqual(float(updated["file_created_at"]), 1_600_000_000.0)

    @patch("crate.index.file_apply.write_finder_comment")
    @patch("crate.index.file_apply.write_tags", return_value=True)
    def test_save_tags_writes_artist_from_meta(self, mock_write, _mock_comment) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            conn = connect(tmp_path / "lib.db")
            audio = tmp_path / "My Beat.wav"
            audio.write_bytes(b"data")
            meta = TrackMetadata(
                path=str(audio),
                display_name=audio.name,
                bpm=140,
                key="A",
                scale="minor",
                format="wav",
                metadata_source="analysis",
            )
            upsert_track(conn, meta, 1.0)
            track_id = int(
                conn.execute("SELECT id FROM tracks WHERE path = ?", (str(audio),)).fetchone()["id"]
            )

            result = save_tags_to_files(
                conn,
                [track_id],
                tag_meta={"artist": "Test Artist", "composer": "Test Composer"},
            )
            self.assertEqual(result["tagged"], 1)
            mock_write.assert_called_once()
            write_meta = mock_write.call_args.kwargs["meta"]
            self.assertEqual(write_meta["artist"], "Test Artist")
            self.assertEqual(write_meta["composer"], "Test Composer")

            updated = get_track_by_id(conn, track_id)
            assert updated is not None
            self.assertEqual(updated["artist"], "Test Artist")
            self.assertEqual(updated["composer"], "Test Composer")

    @patch("crate.index.file_apply.save_tags_to_files", return_value={"tagged": 1, "errors": []})
    @patch("crate.index.file_apply.reanalyze_track")
    def test_analyze_tags_fills_missing_fields(self, mock_reanalyze, mock_save) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            conn = connect(tmp_path / "lib.db")
            audio = tmp_path / "Untagged.wav"
            audio.write_bytes(b"data")
            meta = TrackMetadata(
                path=str(audio),
                display_name=audio.name,
                format="wav",
                metadata_source="analysis",
            )
            upsert_track(conn, meta, 1.0)
            track_id = int(
                conn.execute("SELECT id FROM tracks WHERE path = ?", (str(audio),)).fetchone()["id"]
            )
            mock_reanalyze.return_value = TrackMetadata(
                path=str(audio),
                display_name=audio.name,
                bpm=120,
                key="C",
                scale="major",
                format="wav",
                metadata_source="analysis",
            )

            result = analyze_tags_for_tracks(conn, [track_id])
            self.assertEqual(result["analyzed"], 1)
            mock_reanalyze.assert_called_once()
            mock_save.assert_called_once()


if __name__ == "__main__":
    unittest.main()
