"""Crate CLI entry point."""

from __future__ import annotations

import typer
from rich.console import Console

app = typer.Typer(
    name="crate",
    help="Crate — dig through your music library.",
    no_args_is_help=True,
)
console = Console()


@app.command()
def version() -> None:
    """Show version."""
    from crate import __version__

    console.print(f"crate {__version__}")


@app.command()
def scan_dry(
    path: str = typer.Argument(..., help="Folder to scan for audio files"),
    limit: int | None = typer.Option(None, "--limit", help="Max files to list"),
) -> None:
    """List audio files in a folder (no import)."""
    from pathlib import Path

    from crate.index.scanner import scan_folder

    root = Path(path).expanduser()
    try:
        tracks = scan_folder(root, limit=limit)
    except NotADirectoryError as exc:
        console.print(f"[red]Error:[/red] {exc}")
        raise typer.Exit(code=1) from exc

    console.print(f"Found [bold]{len(tracks)}[/bold] audio files in {root}")
    for track in tracks[:20]:
        console.print(f"  {track.display_name}")
    if len(tracks) > 20:
        console.print(f"  [dim]… and {len(tracks) - 20} more[/dim]")


@app.command()
def scan(
    path: str = typer.Argument(..., help="Folder to import"),
    limit: int | None = typer.Option(None, "--limit", help="Max files to import"),
    no_ml: bool = typer.Option(False, "--no-ml", help="Skip genre/mood ML analysis"),
) -> None:
    """Import folder: hybrid metadata (tags + analysis) into ~/.crate/library.db."""
    from pathlib import Path

    from crate.index.db import connect, count_by_source, count_tracks, get_db_path
    from crate.index.importer import import_folder, print_import_stats

    root = Path(path).expanduser()
    db_path = get_db_path()

    try:
        stats = import_folder(root, limit=limit, use_ml=not no_ml, db_path=db_path)
    except NotADirectoryError as exc:
        console.print(f"[red]Error:[/red] {exc}")
        raise typer.Exit(code=1) from exc

    print_import_stats(stats, db_path)

    if stats.imported or stats.skipped:
        conn = connect(db_path)
        total = count_tracks(conn)
        by_source = count_by_source(conn)
        console.print(f"  [bold]Library total:[/bold] {total} tracks")
        if by_source:
            parts = ", ".join(f"{k}: {v}" for k, v in sorted(by_source.items()))
            console.print(f"  [dim]{parts}[/dim]")


@app.command("import-one")
def import_one(
    path: str = typer.Argument(..., help="Single audio file"),
    no_ml: bool = typer.Option(False, "--no-ml", help="Skip genre/mood ML analysis"),
) -> None:
    """Import one file (hybrid metadata)."""
    from pathlib import Path

    from crate.index.metadata_display import print_track_metadata
    from crate.index.metadata_merge import import_track_metadata

    audio_path = Path(path).expanduser()
    try:
        meta = import_track_metadata(audio_path, use_ml=not no_ml)
    except FileNotFoundError as exc:
        console.print(f"[red]Error:[/red] {exc}")
        raise typer.Exit(code=1) from exc
    except Exception as exc:
        console.print(f"[red]Import failed:[/red] {exc}")
        raise typer.Exit(code=1) from exc

    print_track_metadata(meta)


@app.command()
def query(
    bpm_min: int | None = typer.Option(None, "--bpm-min"),
    bpm_max: int | None = typer.Option(None, "--bpm-max"),
    key: str | None = typer.Option(None, "--key", help='e.g. "A minor"'),
    genre: str | None = typer.Option(None, "--genre"),
    mood: str | None = typer.Option(None, "--mood"),
    format: str | None = typer.Option(None, "--format", help="File format, e.g. wav or mp3"),
    favorite: bool = typer.Option(False, "--favorite", help="Only favorites"),
    limit: int | None = typer.Option(None, "--limit"),
) -> None:
    """Filter tracks from the library database."""
    from crate.index.db import connect, count_tracks, get_db_path
    from crate.search.display import print_track_table
    from crate.search.filter import QueryFilters, query_tracks

    conn = connect()
    if count_tracks(conn) == 0:
        console.print("[yellow]Library is empty. Run[/yellow] [bold]crate scan <folder>[/bold] first.")
        raise typer.Exit(code=1)

    filters = QueryFilters(
        bpm_min=bpm_min,
        bpm_max=bpm_max,
        key=key,
        genre=genre,
        mood=mood,
        format=format,
        favorite=True if favorite else None,
        limit=limit,
    )
    tracks = query_tracks(conn, filters)
    print_track_table(tracks)


@app.command("list")
def list_tracks(
    missing: str | None = typer.Option(
        None,
        "--missing",
        help="Show tracks missing: bpm, key, genre, mood",
    ),
    limit: int | None = typer.Option(50, "--limit"),
) -> None:
    """List tracks or show those with missing metadata."""
    from crate.index.db import connect, count_tracks
    from crate.search.display import print_track_table
    from crate.search.filter import QueryFilters, query_tracks

    conn = connect()
    if count_tracks(conn) == 0:
        console.print("[yellow]Library is empty.[/yellow]")
        raise typer.Exit(code=1)

    filters = QueryFilters(missing=missing, limit=limit)
    title = f"Missing {missing}" if missing else "All tracks"
    tracks = query_tracks(conn, filters)
    print_track_table(tracks, title=title)


@app.command()
def reanalyze(
    missing: str | None = typer.Option(
        "ml",
        "--missing",
        help="Fill missing fields in DB: ml (genre+mood), genre, mood, bpm, key",
    ),
    failed: bool = typer.Option(False, "--failed", help="Retry failed tracks"),
    path: str | None = typer.Option(None, "--path", help="Single track by file path"),
    source: str | None = typer.Option(
        None,
        "--source",
        help="Only tracks with metadata_source: file_tags, analysis, hybrid",
    ),
) -> None:
    """Re-run analysis and update DB only (never writes to audio files)."""
    from pathlib import Path

    from crate.index.db import connect, count_tracks, get_db_path
    from crate.index.reanalyze import print_reanalyze_stats, reanalyze_library

    if count_tracks(connect()) == 0:
        console.print("[yellow]Library is empty.[/yellow]")
        raise typer.Exit(code=1)

    resolved_path = None
    if path:
        resolved_path = str(Path(path).expanduser().resolve())

    if missing == "ml" and failed:
        console.print("[red]Use either --missing or --failed, not both.[/red]")
        raise typer.Exit(code=1)

    stats = reanalyze_library(
        missing=None if failed else missing,
        failed=failed,
        path=resolved_path,
        source=source,
    )
    print_reanalyze_stats(stats)

    if stats.updated:
        console.print(f"  [dim]Database: {get_db_path()}[/dim]")


def _parse_track_ids(ids: str) -> list[int]:
    parts = [part.strip() for part in ids.split(",") if part.strip()]
    if not parts:
        raise typer.BadParameter("Provide at least one track ID")
    return [int(part) for part in parts]


def _tag_meta_options(
    artist: str | None, composer: str | None
) -> dict[str, str] | None:
    meta: dict[str, str] = {}
    if artist and artist.strip():
        meta["artist"] = artist.strip()
    if composer and composer.strip():
        meta["composer"] = composer.strip()
    return meta or None


@app.command("save-tags")
def save_tags_cmd(
    ids: str = typer.Option(..., "--ids", help="Comma-separated track IDs"),
    artist: str | None = typer.Option(None, "--artist"),
    composer: str | None = typer.Option(None, "--composer"),
) -> None:
    """Write BPM, key, genre, mood, and instruments tags to audio files."""
    from crate.index.db import connect, get_db_path
    from crate.index.file_apply import save_tags_to_files

    track_ids = _parse_track_ids(ids)
    conn = connect(get_db_path())
    result = save_tags_to_files(
        conn, track_ids, tag_meta=_tag_meta_options(artist, composer)
    )
    console.print(
        f"Tagged {result['tagged']} file(s)"
        + (f", skipped {result['skipped']}" if result.get("skipped") else "")
    )
    for error in result.get("errors") or []:
        console.print(f"  [yellow]{error}[/yellow]")
    if not result.get("tagged") and result.get("errors"):
        raise typer.Exit(code=1)


@app.command("rename-files")
def rename_files_cmd(
    ids: str = typer.Option(..., "--ids", help="Comma-separated track IDs"),
) -> None:
    """Rename files to include BPM and key in the filename."""
    from crate.index.db import connect, get_db_path
    from crate.index.file_apply import rename_track_files

    track_ids = _parse_track_ids(ids)
    conn = connect(get_db_path())
    result = rename_track_files(conn, track_ids)
    console.print(f"Renamed {result['renamed']} file(s)")
    for error in result.get("errors") or []:
        console.print(f"  [yellow]{error}[/yellow]")
    if not result.get("renamed") and result.get("errors"):
        raise typer.Exit(code=1)


@app.command("save-changes")
def save_changes_cmd(
    ids: str = typer.Option(..., "--ids", help="Comma-separated track IDs"),
    artist: str | None = typer.Option(None, "--artist"),
    composer: str | None = typer.Option(None, "--composer"),
) -> None:
    """Write tags and rename files (BPM/key suffix)."""
    from crate.index.db import connect, get_db_path
    from crate.index.file_apply import save_changes_to_files

    track_ids = _parse_track_ids(ids)
    conn = connect(get_db_path())
    result = save_changes_to_files(
        conn, track_ids, tag_meta=_tag_meta_options(artist, composer)
    )
    console.print(
        f"Tagged {result['tagged']}, renamed {result['renamed']}"
        + (f", skipped {result['skipped']}" if result.get("skipped") else "")
    )
    for error in result.get("errors") or []:
        console.print(f"  [yellow]{error}[/yellow]")
    if not result.get("tagged") and not result.get("renamed") and result.get("errors"):
        raise typer.Exit(code=1)


@app.command("remove-tags")
def remove_tags_cmd(
    ids: str = typer.Option(..., "--ids", help="Comma-separated track IDs"),
) -> None:
    """Remove metadata tags from audio files."""
    from crate.index.db import connect, get_db_path
    from crate.index.file_apply import remove_tags_from_files

    track_ids = _parse_track_ids(ids)
    conn = connect(get_db_path())
    result = remove_tags_from_files(conn, track_ids)
    console.print(f"Removed tags from {result['removed']} file(s)")
    for error in result.get("errors") or []:
        console.print(f"  [yellow]{error}[/yellow]")
    if not result.get("removed") and result.get("errors"):
        raise typer.Exit(code=1)


@app.command("rename-stem")
def rename_stem_cmd(
    track_id: int = typer.Argument(..., help="Track ID"),
    stem: str = typer.Argument(..., help="New filename without extension"),
) -> None:
    """Manually rename a track (and its WAV/MP3 pair) on disk."""
    from crate.index.db import connect, get_db_path
    from crate.index.file_apply import manual_rename_track_stem

    conn = connect(get_db_path())
    result = manual_rename_track_stem(conn, [track_id], stem)
    console.print(f"Renamed {result['renamed']} file(s)")
    for error in result.get("errors") or []:
        console.print(f"  [yellow]{error}[/yellow]")
    if not result.get("renamed") and result.get("errors"):
        raise typer.Exit(code=1)


@app.command()
def gui() -> None:
    """Open the Crate library UI."""
    try:
        from crate.gui.app import run_gui
    except ImportError as exc:
        console.print(
            "[red]GUI dependencies missing.[/red] Install with: "
            "[bold]uv sync --extra gui[/bold]"
        )
        raise typer.Exit(code=1) from exc

    run_gui()


if __name__ == "__main__":
    app()
