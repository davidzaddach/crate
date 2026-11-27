"""Set the macOS Dock icon for the Crate GUI."""

from __future__ import annotations

import sys
from pathlib import Path

# macOS app-icon squircle ≈ 22.37 % corner radius at 1024 px
_DOCK_CORNER_RADIUS_RATIO = 0.2237


def _dock_icon_image(icon_path: Path):
    from AppKit import (
        NSBezierPath,
        NSColor,
        NSCompositingOperationSourceOver,
        NSImage,
    )
    from Foundation import NSMakeRect

    source = NSImage.alloc().initWithContentsOfFile_(str(icon_path.resolve()))
    if source is None:
        return None

    width = source.size().width
    height = source.size().height
    bounds = NSMakeRect(0, 0, width, height)
    radius = width * _DOCK_CORNER_RADIUS_RATIO

    composite = NSImage.alloc().initWithSize_(source.size())
    composite.lockFocus()

    NSColor.clearColor().setFill()
    NSBezierPath.fillRect_(bounds)

    rounded = NSBezierPath.bezierPathWithRoundedRect_xRadius_yRadius_(
        bounds, radius, radius
    )
    NSColor.blackColor().setFill()
    rounded.fill()

    NSBezierPath.bezierPathWithRoundedRect_xRadius_yRadius_(bounds, radius, radius).addClip()
    source.drawInRect_fromRect_operation_fraction_(
        bounds,
        bounds,
        NSCompositingOperationSourceOver,
        1.0,
    )

    composite.unlockFocus()
    return composite


def set_macos_dock_icon(icon_path: Path) -> None:
    if sys.platform != "darwin" or not icon_path.is_file():
        return
    try:
        from AppKit import NSApplication

        image = _dock_icon_image(icon_path)
        if image is not None:
            NSApplication.sharedApplication().setApplicationIconImage_(image)
    except Exception:
        pass
