#!/bin/bash
set -euo pipefail

start_desktop() {
  rm -f /tmp/.X99-lock
  Xvfb :99 -screen 0 1280x800x24 &
  export DISPLAY=:99
  fluxbox >/dev/null 2>&1 &
  x11vnc -display :99 -forever -nopw -listen 0.0.0.0 -rfbport 5900 -shared >/dev/null 2>&1 &
  websockify --web=/usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1 &
  sleep 1
}

case "${1:-gui}" in
  gui)
    start_desktop
    exec uv run crate gui
    ;;
  scan)
    shift
    exec uv run crate scan "${CRATE_BEATS_DIR:-/beats}" "$@"
    ;;
  shell)
    shift
    exec bash "$@"
    ;;
  *)
    exec uv run crate "$@"
    ;;
esac
