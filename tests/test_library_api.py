"""Tests for the GUI library API."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from crate.gui.library_api import LibraryApi
from crate.index.db import connect, get_beats_path, set_beats_path


@patch("crate.gui.library_api.start_audio_server", return_value=(MagicMock(), 12345))
class StartImportTests(unittest.TestCase):
    def test_does_not_update_beats_path_when_import_running(self, _mock_audio) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            folder1 = Path(tmp) / "folder1"
            folder2 = Path(tmp) / "folder2"
            folder1.mkdir()
            folder2.mkdir()
            db_path = Path(tmp) / "lib.db"

            api = LibraryApi()
            api._db_path = db_path
            api._import_state["running"] = True

            conn = connect(db_path)
            set_beats_path(conn, str(folder1))

            result = api.start_import(str(folder2))
            self.assertFalse(result["ok"])
            self.assertEqual(result["error"], "Import already running")
            self.assertEqual(get_beats_path(connect(db_path)), str(folder1.resolve()))


if __name__ == "__main__":
    unittest.main()
