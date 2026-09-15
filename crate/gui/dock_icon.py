"""Set the macOS Dock icon for the Crate GUI."""

from __future__ import annotations

import sys
from pathlib import Path


def set_macos_dock_icon(icon_path: Path) -> None:
    if sys.platform != "darwin" or not icon_path.is_file():
        return
    try:
        from AppKit import NSApplication, NSImage

        image = NSImage.alloc().initWithContentsOfFile_(str(icon_path.resolve()))
        if image is not None:
            NSApplication.sharedApplication().setApplicationIconImage_(image)
    except Exception:
        pass
