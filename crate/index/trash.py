"""Move files to the system trash where supported."""

from __future__ import annotations

import sys
from pathlib import Path


def asd_path_for_audio(path: Path) -> Path:
    """Return the Ableton Live analysis sidecar path for an audio file."""
    return path.with_name(f"{path.name}.asd")


def move_to_trash(path: Path) -> str | None:
    """Move a file to Trash (macOS) or delete it on unsupported platforms.

    Returns the trash path when moved to Trash, an empty string when permanently
    deleted, or None when the file did not exist or could not be removed.
    """
    resolved = path.expanduser().resolve()
    if not resolved.is_file():
        return None

    if sys.platform == "darwin":
        try:
            from Foundation import NSFileManager, NSURL

            manager = NSFileManager.defaultManager()
            file_url = NSURL.fileURLWithPath_(str(resolved))
            ok, resulting_url, _error = manager.trashItemAtURL_resultingItemURL_error_(
                file_url, None, None
            )
            if ok and resulting_url is not None:
                return str(resulting_url.path())
        except Exception:
            pass

    resolved.unlink(missing_ok=True)
    return "" if not resolved.exists() else None


def restore_from_trash(trash_path: str, original_path: Path) -> bool:
    """Restore a trashed file to its original location."""
    resolved_orig = original_path.expanduser().resolve()
    if resolved_orig.is_file():
        return True

    trash = Path(trash_path).expanduser().resolve()
    if not trash.is_file():
        return False

    if sys.platform == "darwin":
        try:
            from Foundation import NSFileManager, NSURL

            resolved_orig.parent.mkdir(parents=True, exist_ok=True)
            manager = NSFileManager.defaultManager()
            ok, _error = manager.moveItemAtURL_toURL_error_(
                NSURL.fileURLWithPath_(str(trash)),
                NSURL.fileURLWithPath_(str(resolved_orig)),
                None,
            )
            return bool(ok)
        except Exception:
            return False

    return False
