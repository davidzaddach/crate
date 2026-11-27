"""Tests for song group resolution."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from crate.index.db import connect, delete_tracks, upsert_track
from crate.index.song_groups import resolve_song_group_track_ids, track_row_to_analysis
from crate.models.track_metadata import TrackMetadata


def _seed(
    conn,
    path: str,
    *,
    bpm: int = 140,
    key: str = "A",
    scale: str = "minor",
) -> int:
    meta = TrackMetadata(
        path=path,
        display_name=Path(path).name,
        bpm=bpm,
        key=key,
        scale=scale,
        metadata_source="analysis",
    )
    upsert_track(conn, meta, 1.0)
    row = conn.execute("SELECT id FROM tracks WHERE path = ?", (path,)).fetchone()
    return int(row["id"])


class SongGroupTests(unittest.TestCase):
    def test_resolve_partially_renamed_pair(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            conn = connect(Path(tmp) / "lib.db")
            wav_id = _seed(conn, f"{tmp}/My Beat_140BPM_Amin.wav")
            mp3_id = _seed(conn, f"{tmp}/My Beat.mp3")

            expanded = resolve_song_group_track_ids(conn, [wav_id])
            self.assertEqual(expanded, sorted([wav_id, mp3_id]))

    def test_resolve_expands_wav_and_mp3(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            conn = connect(Path(tmp) / "lib.db")
            wav_id = _seed(conn, f"{tmp}/My Beat.wav")
            mp3_id = _seed(conn, f"{tmp}/My Beat.mp3")
            other_id = _seed(conn, f"{tmp}/Other.wav", bpm=120)

            expanded = resolve_song_group_track_ids(conn, [wav_id])
            self.assertEqual(expanded, sorted([wav_id, mp3_id]))
            self.assertNotIn(other_id, expanded)

    def test_delete_expands_song_group_to_all_formats(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            conn = connect(tmp_path / "lib.db")
            wav = tmp_path / "My Beat.wav"
            mp3 = tmp_path / "My Beat.mp3"
            wav.write_bytes(b"wav")
            mp3.write_bytes(b"mp3")
            wav_id = _seed(conn, str(wav))
            mp3_id = _seed(conn, str(mp3))

            result = delete_tracks(conn, [wav_id])
            self.assertEqual(result["deleted"], 2)
            self.assertFalse(wav.is_file())
            self.assertFalse(mp3.is_file())
            self.assertIsNone(
                conn.execute("SELECT id FROM tracks WHERE id = ?", (wav_id,)).fetchone()
            )
            self.assertIsNone(
                conn.execute("SELECT id FROM tracks WHERE id = ?", (mp3_id,)).fetchone()
            )

    def test_track_row_to_analysis(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            conn = connect(Path(tmp) / "lib.db")
            track_id = _seed(conn, f"{tmp}/beat.wav")
            row = conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
            result = track_row_to_analysis(row)
            self.assertIsNotNone(result)
            assert result is not None
            self.assertEqual(result.bpm, 140)
            self.assertEqual(result.key_short, "Amin")


if __name__ == "__main__":
    unittest.main()
