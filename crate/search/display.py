"""Display query results in the terminal."""

from __future__ import annotations

from rich.console import Console
from rich.table import Table

from crate.search.filter import TrackRow

console = Console()


def print_track_table(tracks: list[TrackRow], title: str = "Results") -> None:
    if not tracks:
        console.print("[yellow]No tracks found.[/yellow]")
        return

    table = Table(title=f"{title} ({len(tracks)})", show_lines=False)
    table.add_column("Name", max_width=40)
    table.add_column("BPM", justify="right", width=5)
    table.add_column("Key", width=12)
    table.add_column("Genre", max_width=20)
    table.add_column("Mood", max_width=20)
    table.add_column("Src", width=8)

    for track in tracks:
        table.add_row(
            track.display_name,
            str(track.bpm) if track.bpm else "—",
            track.key_full or "—",
            ", ".join(track.genres[:2]) if track.genres else "—",
            ", ".join(track.moods[:2]) if track.moods else "—",
            track.metadata_source,
        )

    console.print(table)
