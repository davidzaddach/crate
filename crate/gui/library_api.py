"""Python API exposed to the Crate webview UI."""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

import webview

from crate.gui.audio_server import start_audio_server
from crate.index.albums import (
    add_track_to_album as db_add_track_to_album,
    add_tracks_to_album as db_add_tracks_to_album,
    album_label,
    create_album as db_create_album,
    get_active_album_id as db_get_active_album_id,
    get_album as db_get_album,
    list_albums as db_list_albums,
    remove_track_from_album as db_remove_track_from_album,
    reorder_album_tracks as db_reorder_album_tracks,
    set_active_album_id as db_set_active_album_id,
    update_album as db_update_album,
)
from crate.index.db import (
    connect,
    count_tracks,
    delete_tracks as db_delete_tracks,
    restore_tracks as db_restore_tracks,
    get_beats_path,
    get_db_path,
    get_gui_settings,
    set_gui_settings,
    get_filter_options,
    get_track_by_id,
    set_beats_path,
    set_favorite,
    set_track_notes,
)
from crate.index.importer import import_folder
from crate.search.filter import QueryFilters, count_query_tracks, query_tracks, row_to_track


def _format_file_date(file_mtime: float | None) -> str:
    if file_mtime is None:
        return ""
    from datetime import datetime

    return datetime.fromtimestamp(file_mtime).strftime("%d.%m.%Y")


def _track_to_dict(track) -> dict[str, Any]:
    return {
        "id": track.id,
        "display_name": track.display_name,
        "bpm": track.bpm,
        "key": track.key_full,
        "genres": track.genres,
        "moods": track.moods,
        "genre": ", ".join(track.genres[:2]) if track.genres else "",
        "mood": ", ".join(track.moods[:2]) if track.moods else "",
        "favorite": track.favorite,
        "metadata_source": track.metadata_source,
        "created_date": _format_file_date(track.file_mtime),
        "file_mtime": track.file_mtime,
        "format": (track.format or "").upper(),
        "formats": track.formats or ([(track.format or "").upper()] if track.format else []),
        "notes": track.notes or "",
    }


class LibraryApi:
    def __init__(self) -> None:
        self._window: webview.Window | None = None
        self._db_path = get_db_path()
        self._import_lock = threading.Lock()
        self._import_state: dict[str, Any] = {
            "running": False,
            "current": "",
            "done": 0,
            "total": 0,
            "complete": False,
            "error": None,
            "stats": None,
        }
        self._audio_server, self._audio_port = start_audio_server(self._resolve_audio_path)

    def set_window(self, window: webview.Window) -> None:
        self._window = window

    def _resolve_audio_path(self, track_id: int) -> Path | None:
        conn = connect(self._db_path)
        row = get_track_by_id(conn, track_id)
        if row is None:
            return None
        path = Path(row["path"])
        return path if path.is_file() else None

    def _with_audio_url(self, track: dict[str, Any]) -> dict[str, Any]:
        track["audio_url"] = f"http://127.0.0.1:{self._audio_port}/audio/{track['id']}"
        return track

    def get_app_state(self) -> dict[str, Any]:
        conn = connect(self._db_path)
        total = count_tracks(conn)
        beats_path = get_beats_path(conn)
        active_id = db_get_active_album_id(conn)
        active_album = None
        if active_id is not None:
            album = db_get_album(conn, active_id)
            if album:
                active_album = {
                    "id": album["id"],
                    "label": album["label"],
                    "name": album["name"],
                    "artist": album["artist"],
                }
        return {
            "empty": total == 0,
            "track_count": total,
            "audio_port": self._audio_port,
            "active_album": active_album,
            "beats_path": beats_path,
            "needs_folder_prompt": total == 0 and beats_path is None,
            "gui_settings": get_gui_settings(conn),
        }

    def save_gui_settings(self, settings: dict[str, Any]) -> dict[str, Any]:
        conn = connect(self._db_path)
        current = get_gui_settings(conn)
        if not isinstance(settings, dict):
            return {"ok": False, "error": "Invalid settings"}
        current.update(settings)
        set_gui_settings(conn, current)
        return {"ok": True}

    def get_filter_options(self) -> dict[str, list[str]]:
        conn = connect(self._db_path)
        return get_filter_options(conn)

    def get_tracks(self, filters: dict[str, Any] | None = None) -> dict[str, Any]:
        conn = connect(self._db_path)
        query = self._filters_from_dict(filters or {})
        total = count_query_tracks(conn, query)
        tracks = query_tracks(conn, query)
        return {
            "tracks": [_track_to_dict(t) for t in tracks],
            "total": total,
        }

    def get_track(self, track_id: int) -> dict[str, Any] | None:
        conn = connect(self._db_path)
        row = get_track_by_id(conn, track_id)
        if row is None:
            return None
        track = row_to_track(row)
        data = _track_to_dict(track)
        data["audio_url"] = f"http://127.0.0.1:{self._audio_port}/audio/{track_id}"
        return data

    def delete_tracks(self, track_ids: list[int]) -> dict[str, Any]:
        if not track_ids:
            return {"ok": False, "error": "No tracks selected"}
        conn = connect(self._db_path)
        result = db_delete_tracks(conn, track_ids)
        return {"ok": True, **result}

    def restore_tracks(self, snapshots: list[dict[str, Any]]) -> dict[str, Any]:
        if not snapshots:
            return {"ok": False, "error": "Nothing to restore"}
        conn = connect(self._db_path)
        result = db_restore_tracks(conn, snapshots)
        return {"ok": True, **result}

    def set_track_notes(self, track_id: int, notes: str) -> dict[str, Any]:
        conn = connect(self._db_path)
        if get_track_by_id(conn, track_id) is None:
            return {"ok": False, "error": "Track not found"}
        set_track_notes(conn, track_id, notes)
        return {"ok": True, "notes": notes}

    def set_favorite(self, track_id: int, favorite: bool) -> dict[str, Any]:
        conn = connect(self._db_path)
        if get_track_by_id(conn, track_id) is None:
            return {"ok": False, "error": "Track not found"}
        set_favorite(conn, track_id, favorite)
        return {"ok": True, "favorite": favorite}

    def toggle_favorite(self, track_id: int) -> dict[str, Any]:
        conn = connect(self._db_path)
        row = get_track_by_id(conn, track_id)
        if row is None:
            return {"ok": False, "error": "Track not found"}
        new_value = not bool(row["favorite"])
        set_favorite(conn, track_id, new_value)
        return {"ok": True, "favorite": new_value}

    def choose_folder(self) -> str | None:
        if os.environ.get("CRATE_DOCKER") == "1":
            beats_dir = os.environ.get("CRATE_BEATS_DIR", "/beats")
            path = Path(beats_dir)
            if path.is_dir():
                return str(path)
        if self._window is None:
            return None
        result = self._window.create_file_dialog(webview.FOLDER_DIALOG)
        if result and len(result) > 0:
            return result[0]
        return None

    def start_import(self, folder_path: str, no_ml: bool = False) -> dict[str, Any]:
        root = Path(folder_path).expanduser()
        if not root.is_dir():
            return {"ok": False, "error": f"Folder not found: {root}"}

        with self._import_lock:
            if self._import_state["running"]:
                return {"ok": False, "error": "Import already running"}
            self._import_state = {
                "running": True,
                "current": "",
                "done": 0,
                "total": 0,
                "complete": False,
                "error": None,
                "stats": None,
            }

        conn = connect(self._db_path)
        set_beats_path(conn, str(root))

        thread = threading.Thread(
            target=self._run_import,
            args=(folder_path, not no_ml),
            daemon=True,
        )
        thread.start()
        return {"ok": True}

    def get_import_status(self) -> dict[str, Any]:
        with self._import_lock:
            return dict(self._import_state)

    def _run_import(self, folder_path: str, use_ml: bool) -> None:
        root = Path(folder_path).expanduser()

        def on_progress(current: str, done: int, total: int) -> None:
            with self._import_lock:
                self._import_state["current"] = current
                self._import_state["done"] = done
                self._import_state["total"] = total

        try:
            stats = import_folder(
                root,
                use_ml=use_ml,
                db_path=self._db_path,
                on_progress=on_progress,
            )
            with self._import_lock:
                self._import_state["stats"] = {
                    "scanned": stats.scanned,
                    "imported": stats.imported,
                    "skipped": stats.skipped,
                    "failed": stats.failed,
                }
                self._import_state["complete"] = True
                self._import_state["running"] = False
        except Exception as exc:
            with self._import_lock:
                self._import_state["error"] = str(exc)
                self._import_state["running"] = False
                self._import_state["complete"] = True

    # --- Albums ---

    def list_albums(self) -> list[dict[str, Any]]:
        conn = connect(self._db_path)
        return db_list_albums(conn)

    def create_album(
        self, name: str, artist: str = "", notes: str = ""
    ) -> dict[str, Any]:
        conn = connect(self._db_path)
        album = db_create_album(conn, name, artist=artist or None, notes=notes or None)
        return album or {"ok": False, "error": "Could not create album"}

    def get_album(self, album_id: int) -> dict[str, Any] | None:
        conn = connect(self._db_path)
        album = db_get_album(conn, album_id)
        if album is None:
            return None
        for track in album.get("tracks", []):
            self._with_audio_url(track)
        return album

    def update_album(
        self,
        album_id: int,
        name: str | None = None,
        artist: str | None = None,
        notes: str | None = None,
    ) -> dict[str, Any]:
        conn = connect(self._db_path)
        album = db_update_album(conn, album_id, name=name, artist=artist, notes=notes)
        if album is None:
            return {"ok": False, "error": "Album not found"}
        return {"ok": True, "album": album}

    def set_active_album(self, album_id: int) -> dict[str, Any]:
        conn = connect(self._db_path)
        album = db_get_album(conn, album_id)
        if album is None:
            return {"ok": False, "error": "Album not found"}
        db_set_active_album_id(conn, album_id)
        return {"ok": True, "album": {"id": album["id"], "label": album["label"]}}

    def add_many_to_tracklist(
        self,
        album_id: int,
        track_ids: list[int],
    ) -> dict[str, Any]:
        if not track_ids:
            return {"ok": False, "error": "No tracks selected"}
        conn = connect(self._db_path)
        result = db_add_tracks_to_album(conn, album_id, track_ids)
        if result is None:
            return {"ok": False, "error": "Album not found"}
        album = db_get_album(conn, album_id)
        label = album["label"] if album else album_label("", "")
        return {
            "ok": True,
            "album_label": label,
            **result,
        }

    def add_to_tracklist(
        self,
        album_id: int,
        track_id: int,
        position: int | None = None,
    ) -> dict[str, Any]:
        conn = connect(self._db_path)
        if get_track_by_id(conn, track_id) is None:
            return {"ok": False, "error": "Track not found"}
        result = db_add_track_to_album(conn, album_id, track_id, position=position)
        if result is None:
            return {"ok": False, "error": "Could not add track"}
        album = db_get_album(conn, album_id)
        label = album["label"] if album else album_label("", "")
        return {
            "ok": True,
            "already_exists": result.get("already_exists", False),
            "album_label": label,
            **result,
        }

    def remove_from_tracklist(self, album_track_id: int) -> dict[str, Any]:
        conn = connect(self._db_path)
        if not db_remove_track_from_album(conn, album_track_id):
            return {"ok": False, "error": "Track not found in album"}
        return {"ok": True}

    def reorder_tracklist(
        self, album_id: int, ordered_album_track_ids: list[int]
    ) -> dict[str, Any]:
        conn = connect(self._db_path)
        if not db_reorder_album_tracks(conn, album_id, ordered_album_track_ids):
            return {"ok": False, "error": "Could not reorder tracklist"}
        return {"ok": True}

    def _filters_from_dict(self, data: dict[str, Any]) -> QueryFilters:
        bpm_min = data.get("bpm_min")
        bpm_max = data.get("bpm_max")
        return QueryFilters(
            bpm_min=int(bpm_min) if bpm_min not in (None, "") else None,
            bpm_max=int(bpm_max) if bpm_max not in (None, "") else None,
            key=data.get("key") or None,
            genre=data.get("genre") or None,
            mood=data.get("mood") or None,
            format=data.get("format") or None,
            favorite=True if data.get("favorite") else None,
            sort_by=data.get("sort_by") or None,
            sort_dir=str(data.get("sort_dir") or "asc"),
            limit=int(data.get("limit")) if data.get("limit") not in (None, "") else None,
            offset=int(data.get("offset") or 0),
        )
