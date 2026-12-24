#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"

rm -f "$DATA_DIR/color-schemes/DarkGlass.colors"
rm -rf "$DATA_DIR/plasma/desktoptheme/Dark-Glass"
rm -rf "$DATA_DIR/plasma/look-and-feel/io.github.andranik136.DarkGlass"
rm -rf "$DATA_DIR/wallpapers/DarkGlass"
rm -f "$DATA_DIR/konsole/DarkGlass.colorscheme"
rm -f "$DATA_DIR/konsole/DarkGlass.profile"
rm -f "$CONFIG_DIR/fastfetch/dark-glass.jsonc"

echo "Uninstalled Dark Glass theme files from $DATA_DIR and $CONFIG_DIR."
