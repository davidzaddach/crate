"""Remove metadata tags from audio files."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from mutagen import File as MutagenFile


def remove_tags(audio_path: Path) -> bool:
    """Clear all metadata tags from an audio file."""
    audio = MutagenFile(str(audio_path), easy=False)
    if audio is None:
        return False
    if audio.tags is not None:
        audio.tags.clear()
        audio.save()
    return True


def clear_finder_comment(audio_path: Path) -> None:
    """Clear the macOS Finder comment for a file."""
    if sys.platform != "darwin":
        return
    posix = str(audio_path.resolve())
    try:
        subprocess.run(
            [
                "osascript",
                "-e",
                f'tell application "Finder" to set comment of '
                f'(POSIX file "{posix}" as alias) to ""',
            ],
            capture_output=True,
            timeout=30,
        )
    except Exception:
        pass
