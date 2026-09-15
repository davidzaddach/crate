"""Format track metadata for CLI output."""

from __future__ import annotations

from rich.console import Console
from rich.table import Table

from crate.models.track_metadata import TrackMetadata

console = Console()


def print_track_metadata(meta: TrackMetadata) -> None:
    table = Table(show_header=False, box=None, padding=(0, 1))
    table.add_row("[bold]File[/bold]", meta.display_name)
    table.add_row("[bold]Source[/bold]", meta.metadata_source)
    table.add_row(
        "[bold]BPM[/bold]",
        _field_line(meta.bpm, "bpm", meta),
    )
    table.add_row(
        "[bold]Key[/bold]",
        _field_line(meta.key_full or "—", "key", meta),
    )
    table.add_row(
        "[bold]Genre[/bold]",
        _field_line(", ".join(meta.genres) if meta.genres else "—", "genre", meta),
    )
    table.add_row(
        "[bold]Mood[/bold]",
        _field_line(", ".join(meta.moods) if meta.moods else "—", "mood", meta),
    )
    if meta.instruments:
        table.add_row(
            "[bold]Instruments[/bold]",
            _field_line(", ".join(meta.instruments), "instruments", meta),
        )
    console.print(table)


def _field_line(value: object, field: str, meta: TrackMetadata) -> str:
    text = str(value)
    if field in meta.fields_from_tags:
        return f"{text} [dim](file_tags)[/dim]"
    if field in meta.fields_from_analysis:
        return f"{text} [cyan](analysis)[/cyan]"
    if field == "instruments" and "instruments" in meta.fields_from_analysis:
        return f"{text} [cyan](analysis)[/cyan]"
    return text
