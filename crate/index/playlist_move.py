"""Preview and move playlist files while preserving track IDs."""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import unicodedata
from collections import Counter
from pathlib import Path

from crate.index.scanner import is_stem_export
from crate.index.song_groups import resolve_song_group_track_ids


def preview_move(conn: sqlite3.Connection, album_id: int, folder: str | None) -> dict:
    album = conn.execute("SELECT name FROM albums WHERE id = ?", (album_id,)).fetchone()
    if album is None:
        raise ValueError("Playlist nicht gefunden.")
    members = conn.execute("SELECT track_id FROM album_tracks WHERE album_id = ?", (album_id,))
    ids = resolve_song_group_track_ids(conn, [row[0] for row in members])
    files = []
    for track_id in ids:
        source = Path(conn.execute("SELECT path FROM tracks WHERE id = ?", (track_id,)).fetchone()[0])
        if not is_stem_export(source):
            files.append((track_id, source))
    if not files:
        raise ValueError("Diese Playlist enthält keine verschiebbaren Dateien.")

    parents = Counter(source.parent for _, source in files)
    base = parents.most_common(1)[0][0]
    treblo = Path.home() / "Downloads" / "Treblo"
    if all(source.is_relative_to(treblo) for _, source in files):
        base = treblo
    name = album[0].replace("/", "-") if folder is None else folder
    name = name.strip()
    if not name or name in {".", ".."} or Path(name).name != name or "\0" in name:
        raise ValueError("Bitte einen gültigen Unterordnernamen eingeben.")
    target = base / name
    if target.is_symlink() or (target.exists() and not target.is_dir()):
        raise ValueError(f"Kein gültiger Zielordner: {target}")
    names = Counter(unicodedata.normalize("NFC", source.name).casefold() for _, source in files)
    rows = []
    identities = []
    for track_id, source in files:
        dest = target / source.name
        status = "bereit"
        if source.is_symlink() or not source.is_file():
            status = "Quelle fehlt oder ist ein Link"
        elif names[unicodedata.normalize("NFC", source.name).casefold()] > 1:
            status = "Namenskonflikt innerhalb der Playlist"
        elif source == dest:
            status = "Bereits im Zielordner"
        elif os.path.lexists(dest) or conn.execute("SELECT 1 FROM tracks WHERE path = ?", (str(dest),)).fetchone():
            status = "Ziel bereits vorhanden"
        if source.is_file():
            st = source.stat()
            identities.append((st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns))
        rows.append(dict(id=track_id, source=str(source), target=str(dest), status=status))
    digest = hashlib.sha256(json.dumps([rows, identities]).encode()).hexdigest()
    ready = sum(row["status"] == "bereit" for row in rows)
    allowed = all(row["status"] in {"bereit", "Bereits im Zielordner"} for row in rows)
    return dict(folder=name, target=str(target), rows=rows, token=digest, can_move=bool(ready and allowed))


def move_playlist(conn: sqlite3.Connection, album_id: int, folder: str, token: str) -> dict:
    # Link all destinations before committing paths. At every stage the index
    # points at usable files, even if Crate exits before source cleanup.
    links = []
    try:
        conn.execute("BEGIN IMMEDIATE")
        plan = preview_move(conn, album_id, folder)
        if token != plan["token"] or not plan["can_move"]:
            raise ValueError("Die Vorschau ist nicht mehr gültig. Bitte erneut prüfen.")
        target = Path(plan["target"])
        target.mkdir(exist_ok=True)
        if target.is_symlink():
            raise ValueError("Der Zielordner ist ein Link.")
        for row in plan["rows"]:
            if row["status"] != "bereit":
                continue
            source, dest = Path(row["source"]), Path(row["target"])
            os.link(source, dest)  # Exclusive creation, also on case-insensitive volumes.
            links.append((source, dest))
            conn.execute("UPDATE tracks SET path = ? WHERE id = ?", (str(dest), row["id"]))
        conn.commit()
    except Exception:
        conn.rollback()
        for source, dest in reversed(links):
            if source.exists() and dest.exists() and source.samefile(dest):
                dest.unlink()
        raise

    leftovers = []
    for source, dest in links:
        try:
            if source.samefile(dest):
                source.unlink()
            else:
                leftovers.append(str(source))
        except OSError:
            leftovers.append(str(source))
    return dict(moved=len(links) - len(leftovers), leftovers=leftovers)
