"""Launch the Crate desktop GUI."""

from __future__ import annotations

from pathlib import Path

import webview

from crate.gui.dock_icon import set_macos_dock_icon
from crate.gui.library_api import LibraryApi

ASSETS_DIR = Path(__file__).parent / "assets"
INDEX_HTML = ASSETS_DIR / "index.html"
LOGO_PATH = ASSETS_DIR / "logo.png"


def run_gui() -> None:
    if not INDEX_HTML.is_file():
        raise FileNotFoundError(f"GUI assets not found: {INDEX_HTML}")

    api = LibraryApi()
    window = webview.create_window(
        "Crate",
        str(INDEX_HTML),
        js_api=api,
        width=1200,
        height=800,
        min_size=(900, 600),
        background_color="#0a0a0b",
    )
    api.set_window(window)

    def on_start() -> None:
        set_macos_dock_icon(LOGO_PATH)

    webview.start(on_start, debug=False)
