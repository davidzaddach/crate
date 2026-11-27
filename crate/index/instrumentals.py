"""Find full instrumental exports and generate an instrumental for a song on request."""
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
import os
import re
import shutil
import subprocess
import tempfile

from crate.index.scanner import AUDIO_EXTENSIONS, song_group_key

_EXPORT = re.compile(r"-\s*instrumentals?\s*(?=-\s*(treblo|treb|sonauto|crate)(?=$|[\s_(]))", re.I)
_MODEL = "mel_band_roformer_instrumental_instv7n_gabox.ckpt"


@lru_cache(maxsize=128)
def _exports(folder, modified):
    exports = {}
    for path in sorted(folder.iterdir()):
        if path.suffix.lower() not in AUDIO_EXTENSIONS or not _EXPORT.search(path.stem):
            continue
        key = song_group_key(_EXPORT.sub("", path.stem, count=1) + path.suffix)
        if path.is_file() and (key not in exports or path.suffix.lower() == ".wav"):
            exports[key] = path
    return exports


def variants(conn):
    groups = defaultdict(list)
    rows = conn.execute("""
        SELECT t.id, t.song_group_key, t.path, i.marked, i.generated
        FROM tracks t LEFT JOIN track_instrumentals i ON i.track_id=t.id
        ORDER BY t.file_missing, CASE lower(t.format) WHEN 'wav' THEN 0 WHEN 'mp3' THEN 1 ELSE 2 END,
                 t.file_mtime DESC, t.id DESC
    """)
    for row in rows:
        groups[row["song_group_key"]].append(row)
    return groups


def playback(rows):
    for row in rows:
        path = Path(row["path"])
        if re.search(r"-\s*(treblo|treb|sonauto|crate)(?=$|[\s_(])", path.stem, re.I):
            for folder in (path.parent, path.parent.parent):
                try:
                    export = _exports(folder, folder.stat().st_mtime_ns).get(row["song_group_key"])
                except OSError:
                    continue
                if export and export.is_file():
                    return export
    return next((Path(r["generated"]) for r in rows if r["generated"] and Path(r["generated"]).is_file()), None)


def annotate(conn, tracks):
    groups = variants(conn)
    by_id = {r["id"]: rows for rows in groups.values() for r in rows}
    for track in tracks:
        rows = by_id.get(track["id"], [])
        marked = any(r["marked"] for r in rows)
        track["instrumental_piece"] = marked
        track["has_instrumental"] = not marked and bool(playback(rows))
        pref = conn.execute("SELECT format FROM song_playback_preferences WHERE song_group_key=?",
                            (track.get("song_group_key") or rows[0]["song_group_key"] if rows else "",)).fetchone()
        preferred = pref["format"] if pref else "WAV"
        track["playback_preference"] = (
            ("Beat" if marked else "Beat-Version") if preferred == "Beat" else preferred
        )


def mark(conn, ids, marked):
    with conn:
        for track_id in ids:
            conn.execute("""
                INSERT INTO track_instrumentals(track_id,marked)
                SELECT id, ? FROM tracks WHERE song_group_key =
                    (SELECT song_group_key FROM tracks WHERE id=?)
                ON CONFLICT(track_id) DO UPDATE SET marked=excluded.marked
            """, (int(marked), track_id))


def move_old_generated_beats(conn, old_folder: Path, destination: Path) -> int:
    old_folder = Path(old_folder)
    destination = Path(destination)
    if not old_folder.exists():
        return 0
    if not destination.is_dir():
        raise FileNotFoundError(f"Zielordner nicht gefunden: {destination}")

    rows = conn.execute(
        """SELECT t.path AS source_path, i.generated
           FROM track_instrumentals i JOIN tracks t ON t.id=i.track_id
           WHERE i.generated IS NOT NULL AND i.generated LIKE ?
           ORDER BY t.path""",
        (str(old_folder) + "/%",),
    ).fetchall()
    moves = []
    planned = set()
    for row in rows:
        old_path = Path(row["generated"])
        source_path = Path(row["source_path"])
        if not old_path.is_file():
            raise FileNotFoundError(f"Erzeugter Beat fehlt: {old_path}")
        new_path = destination / f"{source_path.stem} - instrumentals - Crate.wav"
        suffix = 2
        while new_path.exists() or new_path in planned:
            new_path = destination / (
                f"{source_path.stem} - instrumentals - Crate ({suffix}).wav"
            )
            suffix += 1
        planned.add(new_path)
        moves.append((old_path, new_path))

    moved = []
    try:
        for old_path, new_path in moves:
            old_path.rename(new_path)
            moved.append((old_path, new_path))
            conn.execute(
                "UPDATE track_instrumentals SET generated=? WHERE generated=?",
                (str(new_path), str(old_path)),
            )
        conn.commit()
    except Exception:
        conn.rollback()
        for old_path, new_path in reversed(moved):
            if new_path.exists() and not old_path.exists():
                new_path.rename(old_path)
        raise
    return len(moved)

def generate(source, data_dir):
    source = Path(source)
    data_dir = Path(data_dir)
    tool = shutil.which("audio-separator") or str(
        Path.home() / "Library/Application Support/Ableton/Extensions Data"
        / "carson-kompon.audio-separator/.venv/bin/audio-separator"
    )
    if not os.access(tool, os.X_OK):
        raise ValueError("Audio Separator ist auf diesem Mac nicht installiert.")
    folder = source.parent
    with tempfile.TemporaryDirectory(prefix=".crate-beat-", dir=folder) as tmp:
        result = subprocess.run([
            tool, str(source), "-m", _MODEL, "--single_stem", "Instrumental", "--output_format", "WAV",
            "--model_file_dir", str(data_dir / "models"), "--output_dir", tmp,
        ], capture_output=True, text=True)
        files = list(Path(tmp).glob("*.wav"))
        if result.returncode or len(files) != 1 or files[0].stat().st_size <= 44:
            detail = (result.stderr or result.stdout).strip().splitlines()
            raise ValueError("Trennung fehlgeschlagen. " + (detail[-1][:300] if detail else "Keine WAV erzeugt."))
        base_name = f"{source.stem} - instrumentals - Crate.wav"
        target = folder / base_name
        suffix = 2
        while target.exists():
            target = folder / f"{source.stem} - instrumentals - Crate ({suffix}).wav"
            suffix += 1
        files[0].rename(target)
        return target
