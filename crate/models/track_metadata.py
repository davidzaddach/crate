"""Track metadata stored in Crate's library database."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone


@dataclass
class TrackMetadata:
    path: str
    display_name: str
    format: str = ""
    bpm: int | None = None
    key: str = ""
    scale: str = ""
    key_strength: float | None = None
    artist: str = ""
    composer: str = ""
    genres: list[str] = field(default_factory=list)
    moods: list[str] = field(default_factory=list)
    instruments: list[str] = field(default_factory=list)
    metadata_source: str = "analysis"  # file_tags | analysis | hybrid
    analyzed_at: datetime | None = None
    fields_from_tags: list[str] = field(default_factory=list)
    fields_from_analysis: list[str] = field(default_factory=list)

    @property
    def key_full(self) -> str:
        if self.key and self.scale:
            return f"{self.key} {self.scale}"
        return self.key or ""
