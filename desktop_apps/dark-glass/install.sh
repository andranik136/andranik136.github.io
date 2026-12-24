#!/usr/bin/env bash
set -euo pipefail

THEME_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"

APPLY=false
APPLY_LAYOUT=false

for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=true ;;
    --apply-layout) APPLY=true; APPLY_LAYOUT=true ;;
    -h|--help)
      echo "Usage: $0 [--apply] [--apply-layout]"
      echo "  (default)       Install Dark Glass theme files into XDG_DATA_HOME & XDG_CONFIG_HOME"
      echo "  --apply         Install and activate color scheme, Plasma style, wallpaper, Breeze outline, & Konsole profile"
      echo "  --apply-layout  Install and apply full Global Theme including centered floating panel layout"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

echo "Installing Dark Glass to $DATA_DIR..."

mkdir -p \
  "$DATA_DIR/color-schemes" \
  "$DATA_DIR/plasma/desktoptheme" \
  "$DATA_DIR/plasma/look-and-feel" \
  "$DATA_DIR/wallpapers" \
  "$DATA_DIR/konsole" \
  "$CONFIG_DIR/fastfetch"

cp "$THEME_DIR/color-schemes/DarkGlass.colors" "$DATA_DIR/color-schemes/"
rm -rf "$DATA_DIR/plasma/desktoptheme/Dark-Glass"
cp -r "$THEME_DIR/plasma/desktoptheme/Dark-Glass" "$DATA_DIR/plasma/desktoptheme/"

rm -rf "$DATA_DIR/plasma/look-and-feel/io.github.andranik136.DarkGlass"
cp -r "$THEME_DIR/plasma/look-and-feel/io.github.andranik136.DarkGlass" "$DATA_DIR/plasma/look-and-feel/"

rm -rf "$DATA_DIR/wallpapers/DarkGlass"
cp -r "$THEME_DIR/wallpapers/DarkGlass" "$DATA_DIR/wallpapers/"

cp "$THEME_DIR/konsole/DarkGlass.colorscheme" "$DATA_DIR/konsole/"
cp "$THEME_DIR/konsole/DarkGlass.profile" "$DATA_DIR/konsole/"
cp "$THEME_DIR/fastfetch/dark-glass.jsonc" "$CONFIG_DIR/fastfetch/"

CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}"
rm -f "$CACHE_DIR"/plasma_theme_Dark-Glass*.kcache \
      "$CACHE_DIR"/plasma-svgelements-Dark-Glass* 2>/dev/null || true

echo "Installed theme components:"
echo "  Color Scheme : $DATA_DIR/color-schemes/DarkGlass.colors"
echo "  Plasma Style : $DATA_DIR/plasma/desktoptheme/Dark-Glass"
echo "  Global Theme : $DATA_DIR/plasma/look-and-feel/io.github.andranik136.DarkGlass"
echo "  Wallpaper    : $DATA_DIR/wallpapers/DarkGlass"
echo "  Konsole      : $DATA_DIR/konsole/DarkGlass.{colorscheme,profile}"
echo "  Fastfetch    : $CONFIG_DIR/fastfetch/dark-glass.jsonc"

if [[ "$APPLY" == "true" ]]; then
  echo "Applying KDE Plasma 6 theme settings..."
  if [[ "$APPLY_LAYOUT" == "true" ]]; then
    command -v plasma-apply-lookandfeel >/dev/null 2>&1 && \
      plasma-apply-lookandfeel --resetLayout -a io.github.andranik136.DarkGlass || true
  else
    command -v plasma-apply-colorscheme >/dev/null 2>&1 && \
      plasma-apply-colorscheme DarkGlass || true
    if command -v plasma-apply-desktoptheme >/dev/null 2>&1; then
      plasma-apply-desktoptheme breeze-dark >/dev/null 2>&1 || true
      plasma-apply-desktoptheme Dark-Glass || true
    fi
    command -v plasma-apply-wallpaperimage >/dev/null 2>&1 && \
      plasma-apply-wallpaperimage "$DATA_DIR/wallpapers/DarkGlass/contents/images/3840x2160.jpg" || true
  fi

  if command -v kwriteconfig6 >/dev/null 2>&1; then
    kwriteconfig6 --file breezerc --group Common --key OutlineIntensity OutlineHigh
    kwriteconfig6 --file kwinrc --group org.kde.kdecoration2 --key BorderSize Tiny
    kwriteconfig6 --file konsolerc --group "Desktop Entry" --key DefaultProfile DarkGlass.profile
  fi

  echo "Done! Log out/in or restart kwin if window outline changes do not appear immediately."
else
  echo "Done! Run '$0 --apply' to activate, or select 'Dark Glass' in System Settings."
fi
