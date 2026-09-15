"""Re-run analysis for tracks already in the library database."""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from rich.console import Console
from rich.progress import BarColumn, Progress, SpinnerColumn, TextColumn, TimeElapsedColumn

from crate.analysis.analyzer import AnalysisResult, analyze_bpm_key, analyze_genre_mood
from crate.index.db import connect, upsert_track
from crate.index.scanner import normalize_file_format
from crate.models.track_metadata import TrackMetadata

console = Console()


@dataclass
class ReanalyzeStats:
    candidates: int = 0
    updated: int = 0
    skipped: int = 0
    failed: int = 0


def track_metadata_from_row(row: sqlite3.Row) -> TrackMetadata:
    return TrackMetadata(
        path=row["path"],
        display_name=row["display_name"],
        format=row["format"] or normalize_file_format(row["path"]),
        bpm=row["bpm"],
        key=row["key"] or "",
        scale=row["scale"] or "",
        key_strength=row["key_strength"],
        genres=json.loads(row["genres"] or "[]"),
        moods=json.loads(row["moods"] or "[]"),
        instruments=json.loads(row["instruments"] or "[]"),
        metadata_source=row["metadata_source"],
        fields_from_tags=json.loads(row["fields_from_tags"] or "[]"),
        fields_from_analysis=json.loads(row["fields_from_analysis"] or "[]"),
    )


def _recompute_source(meta: TrackMetadata) -> None:
    if meta.fields_from_tags and meta.fields_from_analysis:
        meta.metadata_source = "hybrid"
    elif meta.fields_from_tags:
        meta.metadata_source = "file_tags"
    else:
        meta.metadata_source = "analysis"


def _missing_in_db(meta: TrackMetadata) -> list[str]:
    missing: list[str] = []
    if meta.bpm is None or meta.bpm <= 0:
        missing.append("bpm")
    if not meta.key or not meta.scale:
        missing.append("key")
    if not meta.genres:
        missing.append("genre")
    if not meta.moods:
        missing.append("mood")
    return missing


def _result_from_meta(meta: TrackMetadata) -> AnalysisResult:
    return AnalysisResult(
        bpm=meta.bpm or 0,
        key=meta.key,
        scale=meta.scale,
        key_strength=meta.key_strength or 0.0,
        genre_tags=list(meta.genres),
        mood_tags=list(meta.moods),
        instrument_tags=list(meta.instruments),
    )


def reanalyze_track(meta: TrackMetadata, fields: list[str]) -> TrackMetadata:
    """Fill missing DB fields via Essentia. Does not read or write file tags."""
    path = Path(meta.path)
    if not path.is_file():
        raise FileNotFoundError(f"Audio file not found: {path}")

    result = _result_from_meta(meta)
    to_run = set(fields)

    if to_run & {"bpm", "key"}:
        result = analyze_bpm_key(path)
        if "bpm" in to_run and result.bpm > 0:
            meta.bpm = result.bpm
            if "bpm" not in meta.fields_from_analysis:
                meta.fields_from_analysis.append("bpm")
        if "key" in to_run and result.key and result.scale:
            meta.key = result.key
            meta.scale = result.scale
            meta.key_strength = result.key_strength
            if "key" not in meta.fields_from_analysis:
                meta.fields_from_analysis.append("key")

    if to_run & {"genre", "mood", "instruments"}:
        result = analyze_genre_mood(path, result)
        if "genre" in to_run and result.genre_tags:
            meta.genres = list(result.genre_tags)
            if "genre" not in meta.fields_from_analysis:
                meta.fields_from_analysis.append("genre")
        if "mood" in to_run and result.mood_tags:
            meta.moods = list(result.mood_tags)
            if "mood" not in meta.fields_from_analysis:
                meta.fields_from_analysis.append("mood")
        if result.instrument_tags and (not meta.instruments or "instruments" in to_run):
            meta.instruments = list(result.instrument_tags)
            if "instruments" not in meta.fields_from_analysis:
                meta.fields_from_analysis.append("instruments")

    meta.analyzed_at = datetime.now(timezone.utc)
    _recompute_source(meta)
    return meta


def _select_rows(
    conn: sqlite3.Connection,
    *,
    missing: str | None = None,
    failed: bool = False,
    path: str | None = None,
    source: str | None = None,
) -> list[sqlite3.Row]:
    if path:
        row = conn.execute("SELECT * FROM tracks WHERE path = ?", (path,)).fetchone()
        return [row] if row else []

    clauses: list[str] = []
    params: list[object] = []

    if failed:
        clauses.append("analysis_status = 'failed'")
    if source:
        clauses.append("metadata_source = ?")
        params.append(source)
    if missing == "bpm":
        clauses.append("(bpm IS NULL OR bpm <= 0)")
    elif missing == "key":
        clauses.append("(key IS NULL OR key = '' OR scale IS NULL OR scale = '')")
    elif missing == "genre":
        clauses.append("(genres IS NULL OR genres = '[]')")
    elif missing == "mood":
        clauses.append("(moods IS NULL OR moods = '[]')")
    elif missing == "ml":
        clauses.append("((genres IS NULL OR genres = '[]') OR (moods IS NULL OR moods = '[]'))")

    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    return list(conn.execute(f"SELECT * FROM tracks {where} ORDER BY display_name", params))


def reanalyze_library(
    *,
    missing: str | None = "ml",
    failed: bool = False,
    path: str | None = None,
    source: str | None = None,
    db_path: Path | None = None,
) -> ReanalyzeStats:
    """Re-analyze tracks in DB. Results are written to DB only, not to audio files."""
    conn = connect(db_path)
    rows = _select_rows(
        conn, missing=missing, failed=failed, path=path, source=source
    )
    stats = ReanalyzeStats(candidates=len(rows))

    if not rows:
        return stats

    with Progress(
        SpinnerColumn(),
        TextColumn("[progress.description]{task.description}"),
        BarColumn(),
        TextColumn("{task.completed}/{task.total}"),
        TimeElapsedColumn(),
        console=console,
    ) as progress:
        task = progress.add_task("Re-analyzing", total=len(rows))

        for row in rows:
            meta = track_metadata_from_row(row)
            if path and not missing and not failed:
                fields = _missing_in_db(meta)
            elif missing == "ml":
                fields = [
                    f
                    for f in _missing_in_db(meta)
                    if f in ("genre", "mood", "instruments")
                ]
            elif missing:
                fields = [missing] if missing in _missing_in_db(meta) else []
            elif failed:
                fields = _missing_in_db(meta) or ["bpm", "key", "genre", "mood"]
            else:
                fields = _missing_in_db(meta)

            if not fields:
                stats.skipped += 1
                progress.advance(task)
                continue

            try:
                updated = reanalyze_track(meta, fields)
                upsert_track(conn, updated, float(row["file_mtime"]))
                stats.updated += 1
            except Exception as exc:
                stats.failed += 1
                console.print(f"[red]Failed[/red] {meta.display_name}: {exc}")

            progress.advance(task)

    return stats


def print_reanalyze_stats(stats: ReanalyzeStats) -> None:
    console.print()
    console.print("[bold]Re-analyze complete[/bold]")
    console.print(f"  Candidates: {stats.candidates}")
    console.print(f"  Updated:    {stats.updated}")
    console.print(f"  Skipped:    {stats.skipped}")
    if stats.failed:
        console.print(f"  [red]Failed:     {stats.failed}[/red]")
