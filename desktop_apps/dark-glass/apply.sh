#!/usr/bin/env bash
set -euo pipefail

THEME_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  echo "Usage: $0 [--layout]"
  echo "  (default)  Install and activate Dark Glass colors, Plasma style, wallpaper, Breeze outline, & Konsole profile"
  echo "  --layout   Also apply the centered floating dock Global Theme layout"
  exit 0
fi

if [[ "${1:-}" == "--layout" || "${1:-}" == "--apply-layout" ]]; then
  exec "$THEME_DIR/install.sh" --apply-layout
elif [[ $# -gt 0 ]]; then
  echo "Unknown option: $1" >&2
  exit 1
fi

exec "$THEME_DIR/install.sh" --apply
