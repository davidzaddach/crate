"""Tests for tag removal."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from crate.index.db import connect, upsert_track
from crate.index.file_apply import remove_tags_from_files
from crate.models.track_metadata import TrackMetadata


class RemoveTagsTests(unittest.TestCase):
    @patch("crate.index.file_apply.remove_tags", return_value=True)
    @patch("crate.index.file_apply.clear_finder_comment")
    def test_remove_tags_expands_song_group(
        self, _mock_comment, mock_remove
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            conn = connect(tmp_path / "lib.db")
            paths = [tmp_path / "My Beat.wav", tmp_path / "My Beat.mp3"]
            ids: list[int] = []
            for path in paths:
                path.write_bytes(b"data")
                meta = TrackMetadata(
                    path=str(path),
                    display_name=path.name,
                    bpm=140,
                    key="A",
                    scale="minor",
                    metadata_source="analysis",
                )
                upsert_track(conn, meta, 1.0)
                row = conn.execute(
                    "SELECT id FROM tracks WHERE path = ?", (str(path),)
                ).fetchone()
                ids.append(int(row["id"]))

            result = remove_tags_from_files(conn, [ids[0]])
            self.assertEqual(result["removed"], 2)
            self.assertEqual(mock_remove.call_count, 2)


if __name__ == "__main__":
    unittest.main()
