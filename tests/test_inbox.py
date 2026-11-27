"""Tests for inbox tracklist behavior."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from crate.index.albums import (
    add_track_to_album,
    create_album,
    get_album,
    list_albums,
    transfer_album_track,
)
from crate.index.db import connect
from crate.index.inbox import (
    INBOX_MIGRATION_KEY,
    DEFAULT_INBOX_NAME,
    assign_imported_track_to_inbox,
    ensure_inbox_album,
    get_inbox_album_id,
    migrate_unassigned_to_inbox,
    song_group_exists,
)
from crate.index.scanner import normalize_file_format, song_group_key
from crate.search.filter import QueryFilters, query_tracks


def _seed_track(conn, name: str) -> int:
    path = f"/tmp/{name}"
    cur = conn.execute(
        """
        INSERT INTO tracks (
            path, display_name, bpm, key, scale, genres, moods, instruments,
            metadata_source, fields_from_tags, fields_from_analysis,
            analysis_status, imported_at, file_mtime, format, song_group_key
        ) VALUES (?, ?, 140, 'A', 'minor', '[]', '[]', '[]',
                  'analysis', '[]', '[]', 'done', '2026-01-01', 1.0, ?, ?)
        """,
        (path, name, normalize_file_format(path), song_group_key(name)),
    )
    conn.commit()
    return int(cur.lastrowid)


class InboxAlbumTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = connect(Path(self.tmp.name) / "test.db")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_ensure_inbox_creates_neu_album(self) -> None:
        inbox_id = ensure_inbox_album(self.conn)
        album = self.conn.execute(
            "SELECT name FROM albums WHERE id = ?", (inbox_id,)
        ).fetchone()
        self.assertEqual(album["name"], DEFAULT_INBOX_NAME)
        self.assertEqual(get_inbox_album_id(self.conn), inbox_id)

    def test_migrate_unassigned_puts_tracks_in_inbox(self) -> None:
        self.conn.execute(
            "DELETE FROM app_settings WHERE key = ?", (INBOX_MIGRATION_KEY,)
        )
        self.conn.commit()
        track_id = _seed_track(self.conn, "Fresh Beat.mp3")
        migrate_unassigned_to_inbox(self.conn)
        inbox_id = get_inbox_album_id(self.conn)
        album = get_album(self.conn, inbox_id)
        self.assertEqual(len(album["tracks"]), 1)
        self.assertEqual(album["tracks"][0]["id"], track_id)

    def test_add_to_other_album_removes_from_inbox(self) -> None:
        inbox_id = ensure_inbox_album(self.conn)
        other = create_album(self.conn, "Tape 2026")
        track_id = _seed_track(self.conn, "Fresh Beat.mp3")
        add_track_to_album(self.conn, inbox_id, track_id)
        add_track_to_album(self.conn, other["id"], track_id)
        inbox = get_album(self.conn, inbox_id)
        tape = get_album(self.conn, other["id"])
        self.assertEqual(len(inbox["tracks"]), 0)
        self.assertEqual(len(tape["tracks"]), 1)

    def test_filter_unassigned_and_by_album(self) -> None:
        inbox_id = ensure_inbox_album(self.conn)
        other = create_album(self.conn, "Tape 2026")
        in_inbox = _seed_track(self.conn, "Inbox Beat.mp3")
        assigned = _seed_track(self.conn, "Assigned Beat.mp3")
        add_track_to_album(self.conn, inbox_id, in_inbox)
        add_track_to_album(self.conn, other["id"], assigned)

        unassigned = query_tracks(self.conn, QueryFilters(unassigned=True))
        self.assertEqual(len(unassigned), 0)

        inbox_tracks = query_tracks(self.conn, QueryFilters(album_id=inbox_id))
        self.assertEqual(len(inbox_tracks), 1)
        self.assertEqual(inbox_tracks[0].display_name, "Inbox Beat.mp3")

    def test_list_albums_pins_inbox_first(self) -> None:
        create_album(self.conn, "Zebra")
        inbox_id = ensure_inbox_album(self.conn)
        albums = list_albums(self.conn)
        self.assertTrue(albums[0]["is_inbox"])
        self.assertEqual(albums[0]["id"], inbox_id)

    def test_move_from_inbox_to_other_album(self) -> None:
        inbox_id = ensure_inbox_album(self.conn)
        other = create_album(self.conn, "Release")
        track_id = _seed_track(self.conn, "Move Me.mp3")
        added = add_track_to_album(self.conn, inbox_id, track_id)
        result = transfer_album_track(
            self.conn,
            int(added["album_track_id"]),
            other["id"],
            copy=False,
        )
        self.assertIsNotNone(result)
        self.assertEqual(len(get_album(self.conn, inbox_id)["tracks"]), 0)
        self.assertEqual(len(get_album(self.conn, other["id"])["tracks"]), 1)

    def test_song_group_exists(self) -> None:
        _seed_track(self.conn, "Beat A.mp3")
        self.assertTrue(song_group_exists(self.conn, song_group_key("Beat A.mp3")))
        self.assertFalse(song_group_exists(self.conn, song_group_key("New Beat.mp3")))


    def test_assign_imported_track_to_inbox_for_new_group(self) -> None:
        inbox_id = ensure_inbox_album(self.conn)
        track_id = _seed_track(self.conn, "Brand New.mp3")
        assign_imported_track_to_inbox(self.conn, track_id)
        album = get_album(self.conn, inbox_id)
        self.assertEqual(len(album["tracks"]), 1)

    def test_assign_imported_track_skips_existing_group(self) -> None:
        inbox_id = ensure_inbox_album(self.conn)
        first_id = _seed_track(self.conn, "Pair.wav")
        add_track_to_album(self.conn, inbox_id, first_id)
        second_id = _seed_track(self.conn, "Pair.mp3")
        assign_imported_track_to_inbox(self.conn, second_id)
        album = get_album(self.conn, inbox_id)
        self.assertEqual(len(album["tracks"]), 1)
