"""Python API exposed to the Crate webview UI."""

from __future__ import annotations

import os
import sqlite3
import stat
import sys
import threading
import unicodedata
from html import escape
from pathlib import Path
from typing import Any

import json

import webview
from webview.dom import DOMEventHandler

from crate.index import instrumentals
from crate.gui.audio_server import start_audio_server
from crate.gui.mobile_sync import MobileSyncServer
from crate.index.albums import (
    add_track_to_album as db_add_track_to_album,
    add_tracks_to_album as db_add_tracks_to_album,
    album_label,
    create_album as db_create_album,
    get_active_album_id as db_get_active_album_id,
    get_album as db_get_album,
    list_albums as db_list_albums,
    remove_track_from_album as db_remove_track_from_album,
    remove_tracks_from_album as db_remove_tracks_from_album,
    remove_tracks_from_all_albums as db_remove_tracks_from_all_albums,
    reorder_album_tracks as db_reorder_album_tracks,
    transfer_album_track as db_transfer_album_track,
    set_active_album_id as db_set_active_album_id,
    update_album as db_update_album,
)
from crate.index.db import (
    connect,
    count_tracks,
    db_session,
    delete_tracks as db_delete_tracks,
    restore_tracks as db_restore_tracks,
    restore_tracks as db_restore_tracks,
    get_beats_path,
    get_recent_import_folders,
    get_db_path,
    get_gui_settings,
    set_gui_settings,
    get_gui_settings,
    set_gui_settings,
    get_filter_options,
    get_track_by_id,
    record_import_folder,
    set_beats_path,
    set_favorite,
    set_track_notes,
    set_track_notes,
    set_track_tags,
)
from crate.index.file_apply import (
    analyze_tags_for_tracks,
    manual_rename_track_stem,
    remove_tags_from_files,
    rename_track_files,
    save_changes_to_files,
    save_tags_to_files,
)
from crate.index.playlist_move import move_playlist, preview_move
from crate.index.importer import import_folder, import_paths
from crate.search.filter import QueryFilters, count_query_tracks, query_tracks, row_to_track


def _format_file_created_date(file_created_at: float | None) -> str:
    if file_created_at is None:
        return ""
    from datetime import datetime

    return datetime.fromtimestamp(file_created_at).strftime("%d.%m.%Y")


def _normalize_path_list(values: object) -> list[str]:
    if values is None:
        return []
    if isinstance(values, str):
        text = values.strip()
        return [text] if text else []
    if isinstance(values, (list, tuple)):
        paths: list[str] = []
        for value in values:
            paths.extend(_normalize_path_list(value))
        return paths
    raise TypeError(f"Expected paths, got {type(values)!r}")


def _normalize_id_list(values: object) -> list[int]:
    """Normalize track/album IDs from pywebview (single int or list)."""
    if values is None:
        return []
    if isinstance(values, bool):
        raise TypeError("invalid ID list")
    if isinstance(values, int):
        return [values]
    if isinstance(values, (list, tuple)):
        normalized: list[int] = []
        for value in values:
            normalized.extend(_normalize_id_list(value))
        return normalized
    raise TypeError(f"Expected IDs, got {type(values)!r}")


def _track_to_dict(track) -> dict[str, Any]:
    return {
        "id": track.id,
        "display_name": track.display_name,
        "artist": track.artist or "",
        "composer": track.composer or "",
        "bpm": track.bpm,
        "key": track.key_full,
        "genres": track.genres,
        "moods": track.moods,
        "instruments": track.instruments,
        "genre": ", ".join(track.genres[:2]) if track.genres else "",
        "mood": ", ".join(track.moods[:2]) if track.moods else "",
        "instruments_label": ", ".join(track.instruments[:2]) if track.instruments else "",
        "favorite": track.favorite,
        "metadata_source": track.metadata_source,
        "created_date": _format_file_created_date(track.file_created_at),
        "file_created_at": track.file_created_at,
        "format": (track.format or "").upper(),
        "formats": track.formats if track.formats is not None else ([(track.format or "").upper()] if track.format else []),
        "notes": track.notes or "",
        "fields_from_tags": track.fields_from_tags or [],
        "albums": track.albums or [],
        "albums_label": ", ".join(track.albums or []),
    }


class TrackNotesWindowApi:
    """Small API exposed to the native, detachable track-notes window."""

    def __init__(self, owner: "LibraryApi", track_id: int) -> None:
        self.owner = owner
        self.track_id = int(track_id)
        self.window: webview.Window | None = None

    def save_notes(self, notes: str) -> dict[str, Any]:
        result = self.owner.set_track_notes(self.track_id, str(notes or ""))
        if result.get("ok"):
            self.owner._notify_track_notes_saved(self.track_id, result["notes"])
            if self.window is not None:
                self.window.destroy()
        return result

    def close_window(self) -> dict[str, bool]:
        if self.window is not None:
            self.window.destroy()
        return {"ok": True}


def _track_notes_window_html(title: str, notes: str) -> str:
    safe_title = escape(title)
    safe_notes = escape(notes, quote=False)
    return f"""<!doctype html>
<html lang=\"de\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">
<title>Notiz – {safe_title}</title>
<style>
:root {{ color-scheme: dark; --bg:#0a0a0b; --surface:#171719; --line:#303035; --text:#f4f4f5; --muted:#9999a2; --accent:#b8ff3c; }}
* {{ box-sizing:border-box; }} html,body {{ margin:0; min-height:100%; background:var(--bg); color:var(--text); font:14px -apple-system,BlinkMacSystemFont,\"SF Pro Text\",sans-serif; }}
body {{ padding:18px; }} .title {{ color:var(--muted); font-size:13px; margin:0 0 12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; cursor:move; }}
textarea {{ display:block; width:100%; min-height:120px; max-height:70vh; resize:none; overflow-y:auto; padding:12px; border:1px solid var(--line); border-radius:10px; background:var(--surface); color:var(--text); font:inherit; line-height:1.45; }}
.actions {{ display:flex; justify-content:flex-end; gap:8px; margin-top:14px; }} button {{ border:1px solid var(--line); border-radius:9px; padding:9px 14px; background:var(--surface); color:var(--text); font:600 13px inherit; cursor:pointer; }} button.primary {{ background:var(--accent); border-color:var(--accent); color:#080808; }}
#error {{ color:#ff8c8c; min-height:18px; margin-top:8px; }}
</style></head><body>
<p id=\"title\" class=\"title\">{safe_title}</p>
<textarea id=\"notes\" placeholder=\"Kommentar …\">{safe_notes}</textarea>
<div id=\"error\"></div><div class=\"actions\"><button id=\"cancel\">Abbrechen</button><button id=\"save\" class=\"primary\">Speichern</button></div>
<script>
const $ = (id) => document.getElementById(id);
function grow() {{ const field = $("notes"); field.style.height = "auto"; field.style.height = Math.min(field.scrollHeight, Math.floor(innerHeight * .7)) + "px"; }}
$("notes").addEventListener("input", grow); grow();
$("cancel").onclick = () => window.pywebview.api.close_window();
$("save").onclick = async () => {{ $("error").textContent = ""; const result = await window.pywebview.api.save_notes($("notes").value); if (!result.ok) $("error").textContent = result.error || "Speichern fehlgeschlagen"; }};
</script></body></html>"""


class LibraryApi:
    def __init__(self) -> None:
        self._window: webview.Window | None = None
        self._notes_window: webview.Window | None = None
        self._notes_window_api: TrackNotesWindowApi | None = None
        self._db_path = get_db_path()
        self._instrumental_lock = threading.Lock()
        self._instrumental_job: dict[str, Any] = {"running": False, "track_id": None, "error": None, "done": 0, "total": 0}
        self._import_lock = threading.Lock()
        self._import_state: dict[str, Any] = {
            "running": False,
            "current": "",
            "done": 0,
            "total": 0,
            "complete": False,
            "error": None,
            "stats": None,
            "target_album_id": None,
            "target_album_label": None,
        }
        self._audio_server, self._audio_port = start_audio_server(self._resolve_audio_path)
        with db_session(self._db_path) as conn:
            gui_settings = get_gui_settings(conn)
            mobile_token = gui_settings.get("mobile_sync_token")
        self._mobile_sync = MobileSyncServer(
            self, Path(__file__).parent / "mobile_assets", token=mobile_token
        )
        if not mobile_token:
            gui_settings["mobile_sync_token"] = self._mobile_sync.token
            with db_session(self._db_path) as conn:
                set_gui_settings(conn, gui_settings)
        self._mobile_sync.start()

    def set_window(self, window: webview.Window) -> None:
        self._window = window

    def start_mobile_sync(self) -> dict[str, Any]:
        return self._mobile_sync.start()

    def stop_mobile_sync(self) -> dict[str, Any]:
        return self._mobile_sync.stop()

    def _notify_track_notes_saved(self, track_id: int, notes: str) -> None:
        if self._window is None:
            return
        try:
            payload = json.dumps(str(notes or ""))
            self._window.evaluate_js(
                f"window.onExternalTrackNoteSaved && window.onExternalTrackNoteSaved({int(track_id)}, {payload});"
            )
        except Exception:
            pass

    def open_track_notes_window(self, track_id: int) -> dict[str, Any]:
        """Open the track note editor as a detachable native window."""
        try:
            track_id = int(track_id)
        except (TypeError, ValueError):
            return {"ok": False, "error": "Ungültige Track-ID"}
        conn = connect(self._db_path)
        row = get_track_by_id(conn, track_id)
        if row is None:
            return {"ok": False, "error": "Track not found"}
        if self._notes_window is not None:
            try:
                self._notes_window.destroy()
            except Exception:
                pass
        title = str(row["display_name"] or "")
        notes_api = TrackNotesWindowApi(self, track_id)
        try:
            window = webview.create_window(
                "Crate – Notiz",
                html=_track_notes_window_html(title, str(row["notes"] or "")),
                js_api=notes_api,
                width=400,
                height=300,
                min_size=(320, 220),
                resizable=True,
                background_color="#0a0a0b",
            )
        except Exception as exc:
            return {"ok": False, "error": str(exc)}
        if window is None:
            return {"ok": False, "error": "Notizfenster konnte nicht geöffnet werden"}
        notes_api.window = window
        self._notes_window = window
        self._notes_window_api = notes_api

        def clear_notes_window() -> None:
            if self._notes_window is window:
                self._notes_window = None
                self._notes_window_api = None

        window.events.closed += clear_notes_window
        return {"ok": True}

    def mobile_sync_status(self) -> dict[str, Any]:
        return {"running": self._mobile_sync.running, "url": self._mobile_sync.url}

    def playlist_entry_order(self, album_id: int) -> list[int]:
        with db_session(self._db_path) as conn:
            album = db_get_album(conn, album_id)
            return [track["album_track_id"] for track in album["tracks"]] if album else []

    def _resolve_audio_path(self, track_id: int, kind: str = "audio") -> Path | None:
        with db_session(self._db_path) as conn:
            row = get_track_by_id(conn, track_id)
            if row is None:
                return None
            rows = instrumentals.variants(conn)[row["song_group_key"]]
            if kind == "preview":
                path = Path(row["path"])
                return path if path.is_file() else None
            if kind == "instrumental":
                if any(item["marked"] for item in rows):
                    return next((Path(item["path"]) for item in rows if Path(item["path"]).is_file()), None)
                return instrumentals.playback(rows)
            preference = conn.execute(
                "SELECT format FROM song_playback_preferences WHERE song_group_key=?",
                (row["song_group_key"],),
            ).fetchone()
            preferred_format = preference["format"] if preference else "WAV"
            if preferred_format == "Beat":
                if any(item["marked"] for item in rows):
                    return next((Path(item["path"]) for item in rows if Path(item["path"]).is_file()), None)
                beat = instrumentals.playback(rows)
                if beat:
                    return beat
            else:
                preferred = conn.execute(
                    """SELECT path FROM tracks WHERE song_group_key=? AND UPPER(format)=?
                       ORDER BY file_missing, id""", (row["song_group_key"], preferred_format)
                )
                for item in preferred:
                    candidate = Path(item["path"])
                    if candidate.is_file():
                        return candidate
            for fallback_format in ("WAV", "MP3"):
                for item in conn.execute(
                    """SELECT path FROM tracks WHERE song_group_key=? AND UPPER(format)=?
                       ORDER BY file_missing, id""", (row["song_group_key"], fallback_format)
                ):
                    candidate = Path(item["path"])
                    if candidate.is_file():
                        return candidate
            path = Path(row["path"])
            if path.is_file():
                return path
            if kind == "audio" and row["file_missing"]:
                for alternate in conn.execute(
                    """SELECT path FROM tracks WHERE song_group_key = ? AND file_missing = 0
                       ORDER BY CASE LOWER(format) WHEN 'wav' THEN 0 WHEN 'mp3' THEN 1 ELSE 2 END, id""",
                    (row["song_group_key"],),
                ):
                    candidate = Path(alternate["path"])
                    if candidate.is_file():
                        return candidate
            return None

    def get_format_preview(self, track_id: int, file_format: str) -> dict | None:
        if file_format in ("Beat", "Beat-Version", "Instrumental"):
            with db_session(self._db_path) as conn:
                row = get_track_by_id(conn, track_id)
                if row and instrumentals.variants(conn)[row["song_group_key"]]:
                    group = instrumentals.variants(conn)[row["song_group_key"]]
                    if any(item["marked"] for item in group):
                        return self.get_track(track_id)
            path = self._resolve_audio_path(track_id, "instrumental")
            if path:
                return {
                    "display_name": ("Beat · " if file_format == "Beat" else "Beat-Version · ")
                                    + self.get_track(track_id)["display_name"],
                    "audio_url": f"http://127.0.0.1:{self._audio_port}/instrumental/{int(track_id)}?v={path.stat().st_mtime_ns}",
                }
            return None
        if file_format not in ("MP3", "WAV"):
            return None
        with db_session(self._db_path) as conn:
            rows = conn.execute(
                """SELECT id, path FROM tracks WHERE song_group_key =
                       (SELECT song_group_key FROM tracks WHERE id = ?)
                   AND UPPER(format) = ? ORDER BY (id = ?) DESC, file_mtime DESC, id DESC""",
                (track_id, file_format, track_id),
            )
            for row in rows:
                path = Path(row["path"])
                try:
                    info = path.stat()
                except FileNotFoundError:
                    continue
                if stat.S_ISREG(info.st_mode):
                    return {
                        "display_name": path.name,
                        "audio_url": f"http://127.0.0.1:{self._audio_port}/preview/{row['id']}"
                                     f"?row={int(track_id)}&v={info.st_ino}-{info.st_ctime_ns}",
                    }
        return None

    def set_playback_preference(self, track_id: int, file_format: str) -> dict:
        if file_format in ("Beat-Version", "Instrumental"):
            file_format = "Beat"
        if file_format not in ("WAV", "MP3", "Beat"):
            return {"ok": False, "error": "Unbekanntes Audioformat."}
        with db_session(self._db_path) as conn:
            row = get_track_by_id(conn, track_id)
            if row is None:
                return {"ok": False, "error": "Song nicht gefunden."}
            group = instrumentals.variants(conn)[row["song_group_key"]]
            if file_format == "Beat":
                available = any(item["marked"] for item in group) or instrumentals.playback(group) is not None
            else:
                available = any(Path(item["path"]).is_file() and
                                Path(item["path"]).suffix.lower() == "." + file_format.lower()
                                for item in group)
            if not available:
                return {"ok": False, "error": file_format + "-Datei nicht gefunden."}
            with conn:
                conn.execute("""INSERT INTO song_playback_preferences(song_group_key,format) VALUES (?,?)
                                ON CONFLICT(song_group_key) DO UPDATE SET format=excluded.format""",
                             (row["song_group_key"], file_format))
        return {"ok": True, "format": file_format}

    def move_existing_beats_to_treblo(self) -> dict:
        destination = Path.home() / "Downloads" / "Treblo"
        try:
            with db_session(self._db_path) as conn:
                moved = instrumentals.move_old_generated_beats(
                    conn, self._db_path.parent / "instrumentals", destination
                )
            return {"ok": True, "moved": moved}
        except (OSError, sqlite3.Error) as exc:
            return {"ok": False, "error": str(exc)}

    def mark_instrumental_pieces(self, ids: list[int], marked: bool) -> None:
        with db_session(self._db_path) as conn:
            instrumentals.mark(conn, _normalize_id_list(ids), marked)

    def create_instrumentals(self, track_ids: list[int]) -> dict:
        ids = list(dict.fromkeys(_normalize_id_list(track_ids)))
        if not ids:
            return {"ok": False, "error": "Keine Songs ausgewählt."}
        with self._instrumental_lock:
            if self._instrumental_job["running"]:
                return {"ok": False, "error": "Eine Beat-Erstellung läuft bereits."}
            jobs = []
            skipped = 0
            with db_session(self._db_path) as conn:
                for track_id in ids:
                    track = get_track_by_id(conn, track_id)
                    if track is None:
                        skipped += 1
                        continue
                    rows = instrumentals.variants(conn)[track["song_group_key"]]
                    if any(row["marked"] for row in rows) or instrumentals.playback(rows):
                        skipped += 1
                        continue
                    source = next((row for row in rows if Path(row["path"]).is_file()), None)
                    if source is None:
                        skipped += 1
                        continue
                    jobs.append((int(source["id"]), Path(source["path"])))
            if not jobs:
                return {"ok": True, "already_exists": True, "skipped": skipped}
            self._instrumental_job = {
                "running": True, "track_id": None, "error": None, "done": 0,
                "total": len(jobs), "skipped": skipped,
            }
        threading.Thread(target=self._run_instrumental_jobs, args=(jobs,), daemon=True).start()
        return {"ok": True, "started": True, "total": len(jobs), "skipped": skipped}

    def create_instrumental(self, track_id: int) -> dict:
        return self.create_instrumentals([track_id])

    def _run_instrumental_jobs(self, jobs: list[tuple[int, Path]]) -> None:
        errors = []
        for track_id, source_path in jobs:
            output = None
            try:
                output = instrumentals.generate(source_path, self._db_path.parent)
                with db_session(self._db_path) as conn, conn:
                    conn.execute("""INSERT INTO track_instrumentals(track_id,generated) VALUES (?,?)
                                    ON CONFLICT(track_id) DO UPDATE SET generated=excluded.generated""",
                                 (track_id, str(output)))
            except Exception as exc:
                if output:
                    output.unlink(missing_ok=True)
                errors.append(source_path.name + ": " + str(exc))
            finally:
                self._instrumental_job["done"] += 1
        self._instrumental_job["error"] = "\n".join(errors) if errors else None
        self._instrumental_job["running"] = False

    def instrumental_job_status(self) -> dict:
        return dict(self._instrumental_job)

    def refresh_track_files(self, track_id: int) -> dict[str, int]:
        missing = 0
        checked = 0
        with db_session(self._db_path) as conn, conn:
            rows = conn.execute(
                """SELECT id, path FROM tracks WHERE song_group_key =
                   (SELECT song_group_key FROM tracks WHERE id = ?)""", (track_id,)
            ).fetchall()
            for row in rows:
                path = Path(row["path"])
                try:
                    available = stat.S_ISREG(path.stat().st_mode)
                except FileNotFoundError:
                    available = False
                except OSError:
                    continue
                checked += 1
                missing += int(not available)
                conn.execute("UPDATE tracks SET file_missing = ? WHERE id = ? AND path = ?",
                             (int(not available), row["id"], str(path)))
        return {"checked": checked, "missing": missing, "unknown": len(rows) - checked}

    def _with_audio_url(self, track: dict[str, Any]) -> dict[str, Any]:
        track["audio_url"] = f"http://127.0.0.1:{self._audio_port}/audio/{track['id']}"
        return track

    def get_app_state(self) -> dict[str, Any]:
        from crate.index.inbox import get_inbox_album_id

        conn = connect(self._db_path)
        total = count_tracks(conn)
        beats_path = get_beats_path(conn)
        inbox_album_id = get_inbox_album_id(conn)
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
            "inbox_album_id": inbox_album_id,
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

    def get_tracks(
        self,
        search: str | None = None,
        bpm_min: object = None,
        bpm_max: object = None,
        key: str | None = None,
        genre: str | None = None,
        mood: str | None = None,
        instrument: str | None = None,
        format: str | None = None,
        tracklist: str | None = None,
        favorite: bool = False,
        sort_by: str | None = None,
        sort_dir: str = "asc",
        filters: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        conn = connect(self._db_path)
        data: dict[str, Any] = dict(filters or {})
        explicit = {
            "search": search,
            "bpm_min": bpm_min,
            "bpm_max": bpm_max,
            "key": key,
            "genre": genre,
            "mood": mood,
            "instrument": instrument,
            "format": format,
            "tracklist": tracklist,
            "sort_by": sort_by,
            "sort_dir": sort_dir,
        }
        for field, value in explicit.items():
            if value not in (None, ""):
                data[field] = value
        if favorite:
            data["favorite"] = True
        query = self._filters_from_dict(data)
        total = count_query_tracks(conn, query)
        tracks = [_track_to_dict(t) for t in query_tracks(conn, query)]
        instrumentals.annotate(conn, tracks)
        return {
            "tracks": tracks,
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
        try:
            normalized = _normalize_id_list(track_ids)
        except (TypeError, ValueError):
            return {"ok": False, "error": "Invalid track IDs"}
        if not normalized:
            return {"ok": False, "error": "No tracks selected"}
        try:
            with db_session(self._db_path) as conn:
                result = db_delete_tracks(conn, normalized)
            return {"ok": True, **result}
        except sqlite3.OperationalError:
            return {"ok": False, "error": "Database busy — try again"}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def restore_tracks(self, snapshots: list[dict[str, Any]]) -> dict[str, Any]:
        if not snapshots:
            return {"ok": False, "error": "Nothing to restore"}
        try:
            with db_session(self._db_path) as conn:
                result = db_restore_tracks(conn, snapshots)
            return {"ok": True, **result}
        except sqlite3.OperationalError:
            return {"ok": False, "error": "Database busy — try again"}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def set_track_notes(self, track_id: int, notes: str) -> dict[str, Any]:
        conn = connect(self._db_path)
        if get_track_by_id(conn, track_id) is None:
            return {"ok": False, "error": "Track not found"}
        set_track_notes(conn, track_id, notes)
        return {"ok": True, "notes": notes}

    def set_track_tags(self, track_id: int, tags: dict[str, Any]) -> dict[str, Any]:
        conn = connect(self._db_path)
        if get_track_by_id(conn, track_id) is None:
            return {"ok": False, "error": "Track not found"}
        if not tags or not isinstance(tags, dict):
            return {"ok": False, "error": "No tags provided"}
        set_track_tags(conn, track_id, tags)
        return {"ok": True, "tags": tags}

    def rename_track_stem(self, track_id: int, new_stem: str) -> dict[str, Any]:
        stem = (new_stem or "").strip()
        if not stem:
            return {"ok": False, "error": "Filename is empty"}
        conn = connect(self._db_path)
        if get_track_by_id(conn, track_id) is None:
            return {"ok": False, "error": "Track not found"}
        result = manual_rename_track_stem(conn, [track_id], stem)
        if result.get("errors"):
            return {"ok": False, "error": "; ".join(result["errors"][:3])}
        return {"ok": True, **result}

    def analyze_tags(
        self,
        track_ids: list[int],
        artist: str | None = None,
        composer: str | None = None,
        tag_meta: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        if not track_ids:
            return {"ok": False, "error": "No tracks selected"}
        conn = connect(self._db_path)
        result = analyze_tags_for_tracks(
            conn,
            track_ids,
            tag_meta=self._tag_meta_from_args(artist, composer, tag_meta),
        )
        return {"ok": True, **result}

    def save_tags(
        self,
        track_ids: list[int],
        artist: str | None = None,
        composer: str | None = None,
        tag_meta: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        if not track_ids:
            return {"ok": False, "error": "No tracks selected"}
        conn = connect(self._db_path)
        result = save_tags_to_files(
            conn,
            track_ids,
            tag_meta=self._tag_meta_from_args(artist, composer, tag_meta),
        )
        return {"ok": True, **result}

    def rename_files(self, track_ids: list[int]) -> dict[str, Any]:
        if not track_ids:
            return {"ok": False, "error": "No tracks selected"}
        conn = connect(self._db_path)
        result = rename_track_files(conn, track_ids)
        return {"ok": True, **result}

    def save_changes(
        self,
        track_ids: list[int],
        artist: str | None = None,
        composer: str | None = None,
        tag_meta: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        if not track_ids:
            return {"ok": False, "error": "No tracks selected"}
        conn = connect(self._db_path)
        result = save_changes_to_files(
            conn,
            track_ids,
            tag_meta=self._tag_meta_from_args(artist, composer, tag_meta),
        )
        return {"ok": True, **result}

    def remove_tags(self, track_ids: list[int]) -> dict[str, Any]:
        if not track_ids:
            return {"ok": False, "error": "No tracks selected"}
        conn = connect(self._db_path)
        result = remove_tags_from_files(conn, track_ids)
        return {"ok": True, **result}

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

    # Do not use #album-main: a blanket dragover there steals HTML5 drop target from the tracklist.
    _FILE_DROP_ZONES = (
        "#import-split",
        "#tracklist-filter-list",
        "#album-list",
        "#library-main",
        "#empty-state",
        "#topbar-playlist",
        "#album-empty",
    )
    _FILE_DROP_TRACKLIST_SELECTOR = "#album-tracklist"

    @staticmethod
    def _paths_from_drop_event(event: dict[str, Any]) -> list[str]:
        dt = event.get("dataTransfer") or {}
        files = dt.get("files") or []
        paths: list[str] = []
        for item in files:
            if not isinstance(item, dict):
                continue
            path = item.get("pywebviewFullPath") or item.get("path")
            if isinstance(path, str) and path.strip():
                paths.append(path)
        return paths

    def _on_native_file_drop(self, event: dict[str, Any]) -> None:
        paths = self._paths_from_drop_event(event)
        if not paths or self._window is None:
            return
        encoded = json.dumps(paths)
        self._window.evaluate_js(
            f"if (window.__crateHandleFileDrop) window.__crateHandleFileDrop({encoded});"
        )

    def setup_file_drop(self) -> dict[str, Any]:
        """Register pywebview native file-drop handlers (macOS Finder paths)."""
        window = self._window
        if window is None:
            return {"ok": False, "error": "Window not ready"}
        registered = 0
        dragover = DOMEventHandler(lambda _event: None, prevent_default=True)
        drop_handler = DOMEventHandler(self._on_native_file_drop, prevent_default=True)
        for selector in self._FILE_DROP_ZONES:
            element = window.dom.get_element(selector)
            if element is None:
                continue
            element.on("dragover", dragover)
            element.on("drop", drop_handler)
            registered += 1
        # Tracklist: drop only (no native dragover — it breaks in-playlist reorder).
        tracklist = window.dom.get_element(self._FILE_DROP_TRACKLIST_SELECTOR)
        if tracklist is not None:
            tracklist.on("drop", drop_handler)
            registered += 1
        return {"ok": True, "zones": registered}

    def finder_drop_paths(self, names: list[str]) -> list[str]:
        """Resolve the files in the current Finder drag without reading the clipboard."""
        if sys.platform != "darwin" or not names:
            return []
        from AppKit import NSPasteboard, NSPasteboardURLReadingFileURLsOnlyKey, NSDragPboard
        from Foundation import NSURL

        board = NSPasteboard.pasteboardWithName_(NSDragPboard)
        urls = board.readObjectsForClasses_options_(
            [NSURL], {NSPasteboardURLReadingFileURLsOnlyKey: True}
        ) or []
        paths = [str(url.path()) for url in urls if url.isFileURL()]
        # Reject stale or partially resolved drags, including repeated basenames.
        if sorted(unicodedata.normalize("NFC", Path(p).name) for p in paths) != sorted(
            unicodedata.normalize("NFC", name) for name in names
        ):
            return []
        return paths

    def choose_audio_files(self) -> list[str]:
        if self._window is None:
            return []
        from crate.index.scanner import AUDIO_EXTENSIONS

        patterns = ";".join("*" + ext for ext in sorted(AUDIO_EXTENSIONS))
        result = self._window.create_file_dialog(
            webview.FileDialog.OPEN, allow_multiple=True, file_types=(f"Audio ({patterns})",)
        )
        return list(result or [])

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

    def _begin_import(
        self,
        *,
        target_album_id: int | None = None,
        target_album_label: str | None = None,
    ) -> dict[str, Any] | None:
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
                "target_album_id": target_album_id,
                "target_album_label": target_album_label,
            }
        return None

    def start_import(self, folder_path: str, no_ml: bool = False) -> dict[str, Any]:
        root = Path(folder_path).expanduser()
        if not root.is_dir():
            return {"ok": False, "error": f"Folder not found: {root}"}

        blocked = self._begin_import()
        if blocked is not None:
            return blocked

        try:
            with db_session(self._db_path) as conn:
                if not get_beats_path(conn):
                    set_beats_path(conn, str(root))
                record_import_folder(conn, str(root))
        except (OSError, sqlite3.Error) as exc:
            self._import_failed(exc)
            return {"ok": False, "error": str(exc)}

        thread = threading.Thread(
            target=self._run_import,
            args=(folder_path, not no_ml, None),
            daemon=True,
        )
        thread.start()
        return {"ok": True}

    def list_import_folders(self) -> list[dict[str, str]]:
        conn = connect(self._db_path)
        folders: list[dict[str, str]] = []
        for path in get_recent_import_folders(conn):
            label = Path(path).name or path
            folders.append({"path": path, "label": label})
        return folders

    def start_import_paths(
        self,
        paths: object,
        album_id: object = None,
        no_ml: bool = False,
    ) -> dict[str, Any]:
        try:
            normalized_paths = _normalize_path_list(paths)
        except TypeError:
            return {"ok": False, "error": "Invalid file paths"}
        if not normalized_paths:
            return {"ok": False, "error": "No audio files to import"}

        target_album_id: int | None = None
        target_album_label: str | None = None
        if album_id not in (None, ""):
            try:
                target_album_id = int(album_id)
            except (TypeError, ValueError):
                return {"ok": False, "error": "Invalid playlist"}
            conn = connect(self._db_path)
            album = db_get_album(conn, target_album_id)
            if album is None:
                return {"ok": False, "error": "Playlist not found"}
            target_album_label = album["label"]

        blocked = self._begin_import(
            target_album_id=target_album_id,
            target_album_label=target_album_label,
        )
        if blocked is not None:
            return blocked

        thread = threading.Thread(
            target=self._run_import_paths,
            args=(normalized_paths, not no_ml, target_album_id),
            daemon=True,
        )
        thread.start()
        return {"ok": True}

    def get_import_status(self) -> dict[str, Any]:
        with self._import_lock:
            return dict(self._import_state)

    def _finish_import(self, stats) -> None:
        with self._import_lock:
            self._import_state["stats"] = {
                "scanned": stats.scanned,
                "imported": stats.imported,
                "skipped": stats.skipped,
                "failed": stats.failed,
            }
            self._import_state["complete"] = True
            self._import_state["running"] = False

    def _import_failed(self, exc: Exception) -> None:
        with self._import_lock:
            self._import_state["error"] = str(exc)
            self._import_state["running"] = False
            self._import_state["complete"] = True

    def _on_import_progress(self, current: str, done: int, total: int) -> None:
        with self._import_lock:
            self._import_state["current"] = current
            self._import_state["done"] = done
            self._import_state["total"] = max(total, 1)

    def _run_import(
        self,
        folder_path: str,
        use_ml: bool,
        target_album_id: int | None,
    ) -> None:
        root = Path(folder_path).expanduser()
        try:
            stats = import_folder(
                root,
                use_ml=use_ml,
                db_path=self._db_path,
                on_progress=self._on_import_progress,
                target_album_id=target_album_id,
            )
            self._finish_import(stats)
        except Exception as exc:
            self._import_failed(exc)

    def _run_import_paths(
        self,
        paths: list[str],
        use_ml: bool,
        target_album_id: int | None,
    ) -> None:
        try:
            stats = import_paths(
                paths,
                use_ml=use_ml,
                db_path=self._db_path,
                on_progress=self._on_import_progress,
                target_album_id=target_album_id,
            )
            self._finish_import(stats)
        except Exception as exc:
            self._import_failed(exc)

    # --- Albums ---

    def list_albums(self) -> list[dict[str, Any]]:
        conn = connect(self._db_path)
        return db_list_albums(conn)

    def create_album(
        self, name: str, artist: str = "", notes: str = ""
    ) -> dict[str, Any]:
        conn = connect(self._db_path)
        album = db_create_album(conn, name, artist=artist or None, notes=notes or None)
        return album or {"ok": False, "error": "Could not create playlist"}

    def get_album(self, album_id: int) -> dict[str, Any] | None:
        conn = connect(self._db_path)
        album = db_get_album(conn, album_id)
        if album is None:
            return None
        instrumentals.annotate(conn, album["tracks"])
        for track in album.get("tracks", []):
            self._with_audio_url(track)
        return album

    def preview_playlist_move(self, album_id: int, folder: str | None = None) -> dict:
        try:
            with db_session(self._db_path) as conn:
                return {"ok": True, **preview_move(conn, album_id, folder)}
        except (ValueError, OSError, sqlite3.Error) as exc:
            return {"ok": False, "error": str(exc)}

    def confirm_playlist_move(self, album_id: int, folder: str, token: str) -> dict:
        try:
            with db_session(self._db_path) as conn:
                return {"ok": True, **move_playlist(conn, album_id, folder, token)}
        except (ValueError, OSError, sqlite3.Error) as exc:
            return {"ok": False, "error": str(exc)}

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
            return {"ok": False, "error": "Playlist not found"}
        return {"ok": True, "album": album}

    def set_active_album(self, album_id: int) -> dict[str, Any]:
        conn = connect(self._db_path)
        album = db_get_album(conn, album_id)
        if album is None:
            return {"ok": False, "error": "Playlist not found"}
        db_set_active_album_id(conn, album_id)
        return {"ok": True, "album": {"id": album["id"], "label": album["label"]}}

    def add_many_to_tracklist(
        self,
        album_id: int,
        track_ids: list[int],
        position: object = None,
    ) -> dict[str, Any]:
        try:
            normalized = _normalize_id_list(track_ids)
            album_id = int(album_id)
            pos = int(position) if position not in (None, "") else None
        except (TypeError, ValueError):
            return {"ok": False, "error": "Invalid arguments"}
        if not normalized:
            return {"ok": False, "error": "No tracks selected"}
        conn = connect(self._db_path)
        result = db_add_tracks_to_album(conn, album_id, normalized, position=pos, clear_inbox=False)
        if result is None:
            return {"ok": False, "error": "Playlist not found"}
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
        result = db_add_track_to_album(conn, album_id, track_id, position=position, clear_inbox=False)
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

    def remove_tracks_from_tracklist(
        self, album_id: int, track_ids: list[int]
    ) -> dict[str, Any]:
        try:
            normalized = _normalize_id_list(track_ids)
            album_id = int(album_id)
        except (TypeError, ValueError):
            return {"ok": False, "error": "Invalid track IDs"}
        if not normalized:
            return {"ok": False, "error": "No tracks selected"}
        try:
            with db_session(self._db_path) as conn:
                album = db_get_album(conn, album_id)
                if album is None:
                    return {"ok": False, "error": "Tracklist not found"}
                result = db_remove_tracks_from_album(conn, album_id, normalized)
            return {"ok": True, "album_label": album["label"], **result}
        except sqlite3.OperationalError:
            return {"ok": False, "error": "Database busy — try again"}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def remove_tracks_from_tracklists(self, track_ids: list[int]) -> dict[str, Any]:
        try:
            normalized = _normalize_id_list(track_ids)
        except (TypeError, ValueError):
            return {"ok": False, "error": "Invalid track IDs"}
        if not normalized:
            return {"ok": False, "error": "No tracks selected"}
        try:
            with db_session(self._db_path) as conn:
                result = db_remove_tracks_from_all_albums(conn, normalized)
            return {"ok": True, **result}
        except sqlite3.OperationalError:
            return {"ok": False, "error": "Database busy — try again"}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def playlist_entries_for_tracks(self, album_id: int, track_ids: list[int]) -> list[dict]:
        entries = []
        with db_session(self._db_path) as conn:
            for track_id in _normalize_id_list(track_ids):
                row = conn.execute(
                    """SELECT at.id AS album_track_id FROM album_tracks at
                       JOIN tracks t ON t.id = at.track_id
                       WHERE at.album_id = ? AND t.song_group_key =
                           (SELECT song_group_key FROM tracks WHERE id = ?)
                       ORDER BY at.position, at.id LIMIT 1""", (album_id, track_id),
                ).fetchone()
                if row is None:
                    raise ValueError("Der Song gehört nicht mehr zur Quellplaylist.")
                entries.append(dict(row))
        return entries

    def _transfer_to_tracklist(
        self,
        album_track_id: object,
        target_album_id: object,
        *,
        copy: bool,
        position: object = None,
    ) -> dict[str, Any]:
        try:
            track_entry_id = int(album_track_id)
            target_id = int(target_album_id)
            pos = int(position) if position not in (None, "") else None
        except (TypeError, ValueError):
            return {"ok": False, "error": "Invalid arguments"}
        try:
            with db_session(self._db_path) as conn:
                result = db_transfer_album_track(
                    conn,
                    track_entry_id,
                    target_id,
                    copy=copy,
                    position=pos,
                )
                if result is None:
                    return {"ok": False, "error": "Could not transfer track"}
                album = db_get_album(conn, target_id)
            label = album["label"] if album else album_label("", "")
            return {"ok": True, "album_label": label, **result}
        except sqlite3.OperationalError:
            return {"ok": False, "error": "Database busy — try again"}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def move_to_tracklist(
        self,
        album_track_id: int,
        target_album_id: int,
        position: int | None = None,
    ) -> dict[str, Any]:
        return self._transfer_to_tracklist(
            album_track_id, target_album_id, copy=False, position=position
        )

    def copy_to_tracklist(
        self,
        album_track_id: int,
        target_album_id: int,
        position: int | None = None,
    ) -> dict[str, Any]:
        return self._transfer_to_tracklist(
            album_track_id, target_album_id, copy=True, position=position
        )

    def sync_offline_playlist_order(self, album_id, base, order, full_base=None):
        if (
            not isinstance(base, list) or not isinstance(order, list)
            or not base or any(type(item) is not int for item in base + order)
            or len(set(base)) != len(base) or sorted(base) != sorted(order)
            or (full_base is not None and (
                not isinstance(full_base, list) or any(type(item) is not int for item in full_base)
            ))
        ):
            return {"ok": False, "error": "Ungültige Playlist-Reihenfolge."}
        try:
            with db_session(self._db_path) as conn, conn:
                conn.execute("BEGIN IMMEDIATE")
                album = db_get_album(conn, album_id)
                current = [track["album_track_id"] for track in album["tracks"]] if album else []
                visible = set(base)
                projected = [item for item in current if item in visible]
                if projected == order:
                    return {"ok": True, "order": current}
                if projected != base or (full_base is not None and current != full_base):
                    return {"ok": True, "conflict": True}
                desired = iter(order)
                updated = [next(desired) if item in visible else item for item in current]
                if db_reorder_album_tracks(conn, album_id, updated):
                    return {"ok": True, "order": updated}
        except sqlite3.OperationalError:
            pass
        return {"ok": False, "error": "Die Reihenfolge konnte nicht abgeglichen werden."}

    def sync_offline_playlist_move(
        self, source, target, entry, anchor, after, source_base, target_base, *, relative=False
    ):
        bases = (source_base, target_base)
        if entry == anchor or (source == target and (not relative or anchor is None)):
            return {"ok": False, "error": "Ungültiges Playlist-Ziel."}
        if not relative and (any(
            not isinstance(base, list) or any(type(item) is not int for item in base)
            for base in bases
        ) or entry not in source_base or (anchor is not None and anchor not in target_base)):
            return {"ok": False, "error": "Ungültiges Playlist-Ziel."}
        try:
            with db_session(self._db_path) as conn, conn:
                conn.execute("BEGIN IMMEDIATE")
                source_album = db_get_album(conn, source)
                target_album = source_album if source == target else db_get_album(conn, target)
                if not source_album or not target_album:
                    return {"ok": True, "conflict": True, "reason": "Eine Playlist wurde am Mac gelöscht."}
                current_source, current_target = (
                    [track["album_track_id"] for track in album["tracks"]]
                    for album in (source_album, target_album)
                )
                if relative and source != target and entry in current_target:
                    return {"ok": True, "orders": {str(source): current_source, str(target): current_target}}
                base_source, base_target = (current_source, current_target) if relative else bases
                if entry not in base_source:
                    return {"ok": True, "conflict": True, "reason": "Der Song ist nicht mehr in der Ausgangsplaylist."}
                if anchor is not None and anchor not in base_target:
                    return {"ok": True, "conflict": True, "reason": "Der Song an der Zielposition fehlt in der Playlist."}
                source_order = [item for item in base_source if item != entry]
                target_order = source_order if source == target else list(base_target)
                index = len(target_order) if anchor is None else target_order.index(anchor) + int(after)
                target_order.insert(index, entry)
                orders = {str(source): source_order, str(target): target_order}
                if (current_source, current_target) == (source_order, target_order):
                    return {"ok": True, "orders": orders}
                if not relative and (current_source, current_target) != bases:
                    return {"ok": True, "conflict": True}
                if source == target:
                    if not db_reorder_album_tracks(conn, source, target_order, commit=False):
                        raise ValueError("Die Playlist konnte nicht gespeichert werden.")
                    return {"ok": True, "orders": orders}
                group = conn.execute(
                    "SELECT t.song_group_key FROM album_tracks a JOIN tracks t ON t.id = a.track_id WHERE a.id = ?",
                    (entry,),
                ).fetchone()["song_group_key"]
                if conn.execute(
                    """SELECT 1 FROM album_tracks a JOIN tracks t ON t.id = a.track_id
                       WHERE a.album_id = ? AND t.song_group_key = ?""",
                    (target, group),
                ).fetchone():
                    return {"ok": True, "conflict": True, "reason": "Der Song ist bereits in der Zielplaylist."}
                conn.execute(
                    """UPDATE album_tracks SET album_id = ? WHERE album_id = ?
                       AND track_id IN (SELECT id FROM tracks WHERE song_group_key = ?)""",
                    (target, source, group),
                )
                for album_id, order in ((source, source_order), (target, target_order)):
                    if not db_reorder_album_tracks(conn, album_id, order, commit=False):
                        raise ValueError("Die Playlist konnte nicht gespeichert werden.")
                return {"ok": True, "orders": orders}
        except (sqlite3.Error, ValueError):
            return {"ok": False, "error": "Das Verschieben konnte nicht abgeglichen werden."}

    def swap_tracklist_positions(
        self, album_id: int, first_id: int, second_id: int, placement: str = "swap"
    ) -> dict[str, Any]:
        try:
            with db_session(self._db_path) as conn, conn:
                conn.execute("BEGIN IMMEDIATE")
                tracks = db_get_album(conn, album_id)
                order = [track["album_track_id"] for track in tracks["tracks"]] if tracks else []
                if first_id not in order or second_id not in order:
                    return {"ok": False, "error": "Die Playlist hat sich geändert. Bitte neu laden."}
                first, second = order.index(first_id), order.index(second_id)
                if placement in ("before", "after") and first_id != second_id:
                    order.pop(first)
                    order.insert(order.index(second_id) + (placement == "after"), first_id)
                else:
                    order[first], order[second] = order[second], order[first]
                if db_reorder_album_tracks(conn, album_id, order):
                    return {"ok": True, "order": order}
        except sqlite3.OperationalError:
            return {"ok": False, "error": "Speichern fehlgeschlagen. Bitte erneut versuchen."}
        return {"ok": False, "error": "Die Reihenfolge konnte nicht gespeichert werden."}

    def reorder_tracklist(
        self, album_id: int, ordered_album_track_ids: list[int]
    ) -> dict[str, Any]:
        try:
            album_id = int(album_id)
            normalized = _normalize_id_list(ordered_album_track_ids)
        except (TypeError, ValueError):
            return {"ok": False, "error": "Invalid arguments"}
        try:
            with db_session(self._db_path) as conn:
                if not db_reorder_album_tracks(conn, album_id, normalized):
                    return {"ok": False, "error": "Could not reorder tracklist"}
            return {"ok": True}
        except sqlite3.OperationalError:
            return {"ok": False, "error": "Database busy — try again"}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    @staticmethod
    def _tag_meta_from_args(
        artist: str | None,
        composer: str | None,
        tag_meta: dict[str, str] | None,
    ) -> dict[str, str] | None:
        meta: dict[str, str] = {}
        if isinstance(tag_meta, dict):
            for key in ("artist", "composer"):
                value = str(tag_meta.get(key) or "").strip()
                if value:
                    meta[key] = value
        if artist is not None and str(artist).strip():
            meta["artist"] = str(artist).strip()
        if composer is not None and str(composer).strip():
            meta["composer"] = str(composer).strip()
        return meta or None

    def _parse_tracklist_filter(
        self, data: dict[str, Any]
    ) -> tuple[int | None, bool | None]:
        value = data.get("tracklist")
        if value in (None, ""):
            legacy_unassigned = data.get("unassigned")
            if legacy_unassigned in (True, "true", "True", 1, "1"):
                return None, True
            legacy_album_id = data.get("album_id")
            if legacy_album_id not in (None, ""):
                try:
                    return int(legacy_album_id), None
                except (TypeError, ValueError):
                    return None, None
            return None, None
        if value == "unassigned":
            return None, True
        try:
            return int(value), None
        except (TypeError, ValueError):
            return None, None

    def _filters_from_dict(self, data: dict[str, Any]) -> QueryFilters:
        bpm_min = data.get("bpm_min")
        bpm_max = data.get("bpm_max")
        album_id, unassigned = self._parse_tracklist_filter(data)
        name = str(data.get("search") or data.get("name") or "").strip()
        return QueryFilters(
            name=name or None,
            bpm_min=int(bpm_min) if bpm_min not in (None, "") else None,
            bpm_max=int(bpm_max) if bpm_max not in (None, "") else None,
            key=data.get("key") or None,
            genre=data.get("genre") or None,
            mood=data.get("mood") or None,
            instrument=data.get("instrument") or None,
            format=data.get("format") or None,
            album_id=album_id,
            unassigned=unassigned,
            favorite=True if data.get("favorite") else None,
            sort_by=data.get("sort_by") or None,
            sort_dir=str(data.get("sort_dir") or "asc"),
            limit=int(data.get("limit")) if data.get("limit") not in (None, "") else None,
            offset=int(data.get("offset") or 0),
        )
