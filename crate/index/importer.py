"""Import scanned audio files into the library database."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from rich.console import Console
from rich.progress import BarColumn, Progress, SpinnerColumn, TextColumn, TimeElapsedColumn

from crate.index.db import connect, get_track_by_path, needs_reimport, upsert_track
from crate.index.metadata_merge import import_track_metadata
from crate.index.scanner import scan_folder

console = Console()


@dataclass
class ImportStats:
    scanned: int = 0
    skipped: int = 0
    imported: int = 0
    from_file_tags: int = 0
    hybrid: int = 0
    from_analysis: int = 0
    failed: int = 0


def import_folder(
    root: Path,
    *,
    limit: int | None = None,
    use_ml: bool = True,
    db_path: Path | None = None,
    on_progress: Callable[[str, int, int], None] | None = None,
) -> ImportStats:
    tracks = scan_folder(root, limit=limit)
    stats = ImportStats(scanned=len(tracks))

    if not tracks:
        return stats

    conn = connect(db_path)

    with Progress(
        SpinnerColumn(),
        TextColumn("[progress.description]{task.description}"),
        BarColumn(),
        TextColumn("{task.completed}/{task.total}"),
        TimeElapsedColumn(),
        console=console,
    ) as progress:
        task = progress.add_task("Importing", total=len(tracks))

        for index, scanned in enumerate(tracks):
            if on_progress:
                on_progress(scanned.display_name, index, len(tracks))

            path_str = str(scanned.path)
            existing = get_track_by_path(conn, path_str)

            if existing and not needs_reimport(existing, scanned.file_mtime):
                stats.skipped += 1
                progress.advance(task)
                continue

            try:
                meta = import_track_metadata(scanned.path, use_ml=use_ml)
                upsert_track(conn, meta, scanned.file_mtime)
                stats.imported += 1
                if meta.metadata_source == "file_tags":
                    stats.from_file_tags += 1
                elif meta.metadata_source == "hybrid":
                    stats.hybrid += 1
                else:
                    stats.from_analysis += 1
            except Exception as exc:
                stats.failed += 1
                if on_progress is None:
                    console.print(f"[red]Failed[/red] {scanned.display_name}: {exc}")

            progress.advance(task)

    return stats


def print_import_stats(stats: ImportStats, db_path: Path) -> None:
    console.print()
    console.print(f"[bold]Scan complete[/bold] — database: {db_path}")
    console.print(f"  Scanned:   {stats.scanned}")
    console.print(f"  Imported:  {stats.imported}")
    console.print(f"  Skipped:   {stats.skipped} (unchanged)")
    if stats.failed:
        console.print(f"  [red]Failed:   {stats.failed}[/red]")
    if stats.imported:
        console.print(
            f"  Sources:   {stats.from_file_tags} file_tags, "
            f"{stats.hybrid} hybrid, {stats.from_analysis} analysis"
        )
