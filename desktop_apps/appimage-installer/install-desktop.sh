#!/usr/bin/env bash
set -euo pipefail

APP_ID="io.github.andranik136.AppImageInstaller"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
DESKTOP_DIR="$DATA_DIR/applications"
ICON_SCALABLE_DIR="$DATA_DIR/icons/hicolor/scalable/apps"
ICON_256_DIR="$DATA_DIR/icons/hicolor/256x256/apps"

mkdir -p "$DESKTOP_DIR" "$ICON_SCALABLE_DIR" "$ICON_256_DIR"

cp "$APP_DIR/assets/$APP_ID.svg" "$ICON_SCALABLE_DIR/$APP_ID.svg"
if [[ -f "$APP_DIR/assets/$APP_ID.png" ]]; then
  cp "$APP_DIR/assets/$APP_ID.png" "$ICON_256_DIR/$APP_ID.png"
fi

cat > "$DESKTOP_DIR/$APP_ID.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=AppImage Installer
Comment=Drag and drop .AppImage files to install them into KDE Plasma
Exec="$APP_DIR/run.sh" %f
Icon=$APP_ID
Terminal=false
Categories=Utility;
MimeType=application/x-iso9660-appimage;application/vnd.appimage;
Keywords=appimage;installer;desktop;kde;bazzite;
StartupWMClass=$APP_ID
EOF

chmod +x "$APP_DIR/run.sh" "$DESKTOP_DIR/$APP_ID.desktop"

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$DESKTOP_DIR" || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$DATA_DIR/icons/hicolor" || true
fi
if command -v kbuildsycoca6 >/dev/null 2>&1; then
  kbuildsycoca6 || true
fi

echo "Installed SVG icon to: $ICON_SCALABLE_DIR/$APP_ID.svg"
echo "Installed PNG icon to: $ICON_256_DIR/$APP_ID.png"
echo "Installed desktop launcher to: $DESKTOP_DIR/$APP_ID.desktop"
