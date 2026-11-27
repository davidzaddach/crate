"""Recent import folder history in app settings."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from crate.index.db import (
    connect,
    get_recent_import_folders,
    record_import_folder,
    set_beats_path,
)


class RecentImportFoldersTests(unittest.TestCase):
    def test_record_and_list_recent_folders(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "lib.db"
            folder_a = Path(tmp) / "beats-a"
            folder_b = Path(tmp) / "beats-b"
            folder_a.mkdir()
            folder_b.mkdir()
            conn = connect(db_path)

            record_import_folder(conn, str(folder_a))
            record_import_folder(conn, str(folder_b))
            record_import_folder(conn, str(folder_a))

            paths = get_recent_import_folders(conn)
            self.assertEqual(paths, [str(folder_a.resolve()), str(folder_b.resolve())])

    def test_includes_beats_path_when_missing_from_history(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "lib.db"
            folder = Path(tmp) / "legacy"
            folder.mkdir()
            conn = connect(db_path)
            set_beats_path(conn, str(folder))

            paths = get_recent_import_folders(conn)
            self.assertEqual(paths, [str(folder.resolve())])
