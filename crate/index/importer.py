"""Import scanned audio files into the library database."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

from rich.console import Console
from rich.progress import BarColumn, Progress, SpinnerColumn, TextColumn, TimeElapsedColumn

from crate.index.albums import add_track_to_album
from crate.index.db import connect, get_track_by_path, needs_reimport, upsert_track
from crate.index.inbox import assign_imported_track_to_inbox
from crate.index.metadata_merge import import_track_metadata
from crate.index.scanner import (
    ScannedTrack,
    scan_folder,
    scanned_track_from_path,
    song_group_key,
)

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


def _assign_after_import(
    conn,
    track_id: int,
    *,
    group_key: str,
    target_album_id: int | None,
) -> None:
    if target_album_id is not None:
        add_track_to_album(conn, target_album_id, track_id)
        return
    assign_imported_track_to_inbox(conn, track_id, group_key=group_key)


def _import_scanned_tracks(
    tracks: list[ScannedTrack],
    *,
    use_ml: bool = True,
    db_path: Path | None = None,
    on_progress: Callable[[str, int, int], None] | None = None,
    target_album_id: int | None = None,
    show_rich_progress: bool = False,
) -> ImportStats:
    stats = ImportStats(scanned=len(tracks))
    if not tracks:
        return stats

    conn = connect(db_path)

    progress_task = None
    progress_bar = None

    def run_import() -> None:
        for index, scanned in enumerate(tracks):
            if on_progress:
                on_progress(scanned.display_name, index, len(tracks))

            path_str = str(scanned.path)
            existing = get_track_by_path(conn, path_str)
            group_key = song_group_key(scanned.display_name)

            if existing and not needs_reimport(existing, scanned.file_mtime):
                stats.skipped += 1
                if target_album_id is not None:
                    _assign_after_import(
                        conn,
                        int(existing["id"]),
                        group_key=group_key,
                        target_album_id=target_album_id,
                    )
                continue

            try:
                meta = import_track_metadata(scanned.path, use_ml=use_ml)
                upsert_track(conn, meta, scanned.file_mtime, scanned.file_created_at)
                row = get_track_by_path(conn, path_str)
                if row is not None:
                    _assign_after_import(
                        conn,
                        int(row["id"]),
                        group_key=group_key,
                        target_album_id=target_album_id,
                    )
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

            if progress_bar is not None and progress_task is not None:
                progress_bar.advance(progress_task)

    if show_rich_progress:
        with Progress(
            SpinnerColumn(),
            TextColumn("[progress.description]{task.description}"),
            BarColumn(),
            TextColumn("{task.completed}/{task.total}"),
            TimeElapsedColumn(),
            console=console,
        ) as progress:
            progress_bar = progress
            progress_task = progress.add_task("Importing", total=len(tracks))
            run_import()
    else:
        run_import()

    return stats


def import_folder(
    root: Path,
    *,
    limit: int | None = None,
    use_ml: bool = True,
    db_path: Path | None = None,
    on_progress: Callable[[str, int, int], None] | None = None,
    target_album_id: int | None = None,
) -> ImportStats:
    tracks = scan_folder(root, limit=limit)
    return _import_scanned_tracks(
        tracks,
        use_ml=use_ml,
        db_path=db_path,
        on_progress=on_progress,
        target_album_id=target_album_id,
        show_rich_progress=on_progress is None,
    )


def import_paths(
    paths: Sequence[str | Path],
    *,
    use_ml: bool = True,
    db_path: Path | None = None,
    on_progress: Callable[[str, int, int], None] | None = None,
    target_album_id: int | None = None,
) -> ImportStats:
    """Import explicit files and/or folders dropped onto the GUI."""
    tracks: list[ScannedTrack] = []
    seen: set[Path] = set()
    for raw in paths:
        path = Path(raw).expanduser()
        if path.is_dir():
            for scanned in scan_folder(path):
                if scanned.path not in seen:
                    seen.add(scanned.path)
                    tracks.append(scanned)
            continue
        scanned = scanned_track_from_path(path)
        if scanned is None:
            continue
        if scanned.path in seen:
            continue
        seen.add(scanned.path)
        tracks.append(scanned)

    return _import_scanned_tracks(
        tracks,
        use_ml=use_ml,
        db_path=db_path,
        on_progress=on_progress,
        target_album_id=target_album_id,
        show_rich_progress=False,
    )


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
