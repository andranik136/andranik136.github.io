#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_APPS_DIR="$(dirname "$SCRIPT_DIR")"
OUT_APPIMAGE="$DESKTOP_APPS_DIR/Matrix_System_Monitor-x86_64.AppImage"
APP_ID="io.github.andranik136.MatrixMonitor"

BUILD_ROOT="/tmp/matrix-monitor-appimage-build"
APPDIR="$BUILD_ROOT/AppDir"
APPIMAGETOOL="/tmp/appimagetool-x86_64.AppImage"

rm -rf "$BUILD_ROOT"
mkdir -p "$APPDIR/usr/app"

echo "==> Ensuring standalone Python 3.12 via uv..."
uv python install 3.12
PY_BIN="$(realpath "$(uv python find --managed-python 3.12)")"
PY_ROOT="$(cd "$(dirname "$PY_BIN")/.." && pwd)"

echo "==> Copying standalone Python 3.12 into AppDir..."
mkdir -p "$APPDIR/usr/python"
cp -a "$PY_ROOT/." "$APPDIR/usr/python/"

echo "==> Installing PySide6-Essentials and psutil into bundled Python..."
uv pip install \
    --python "$APPDIR/usr/python/bin/python3.12" \
    --target "$APPDIR/usr/python/lib/python3.12/site-packages" \
    --no-cache \
    PySide6-Essentials psutil

echo "==> Pruning unneeded Python stdlib and Qt6 modules to keep AppImage compact..."
PY_LIB="$APPDIR/usr/python/lib/python3.12"
rm -rf \
    "$PY_LIB/test" \
    "$PY_LIB/tkinter" \
    "$PY_LIB/idlelib" \
    "$PY_LIB/ensurepip" \
    "$PY_LIB/pydoc_data" \
    "$PY_LIB/turtle.py" \
    "$PY_LIB/turtledemo"
find "$APPDIR/usr/python" -type d -name "__pycache__" -prune -exec rm -rf {} +
find "$APPDIR/usr/python" -type f -name "*.a" -delete

SITE_PKGS="$PY_LIB/site-packages"
PYSIDE_DIR="$SITE_PKGS/PySide6"
QT_DIR="$PYSIDE_DIR/Qt"

# Keep only the Qt bindings & shared libraries required for QWidget/QPainter/Wayland/XCB/SVG
find "$PYSIDE_DIR" -maxdepth 1 -type f -name "*.abi3.so" \
    ! -name "QtCore.abi3.so" \
    ! -name "QtGui.abi3.so" \
    ! -name "QtWidgets.abi3.so" \
    ! -name "QtSvg.abi3.so" \
    ! -name "QtDBus.abi3.so" \
    -delete
find "$PYSIDE_DIR" -maxdepth 1 -type f -name "*.pyi" -delete

if [[ -d "$QT_DIR/lib" ]]; then
    find "$QT_DIR/lib" -maxdepth 1 -type f -name "libQt6*" \
        ! -name "libQt6Core*" \
        ! -name "libQt6Gui*" \
        ! -name "libQt6Widgets*" \
        ! -name "libQt6Svg*" \
        ! -name "libQt6DBus*" \
        ! -name "libQt6OpenGL.so*" \
        ! -name "libQt6Wayland*" \
        ! -name "libQt6Xcb*" \
        ! -name "libQt6WlShell*" \
        -delete
fi

rm -rf \
    "$QT_DIR/qml" \
    "$QT_DIR/translations" \
    "$QT_DIR/libexec" \
    "$PYSIDE_DIR/include" \
    "$PYSIDE_DIR/typesystems" \
    "$PYSIDE_DIR/glue"

if [[ -d "$QT_DIR/plugins" ]]; then
    find "$QT_DIR/plugins" -mindepth 1 -maxdepth 1 -type d \
        ! -name "platforms" \
        ! -name "wayland-*" \
        ! -name "platformthemes" \
        ! -name "iconengines" \
        ! -name "imageformats" \
        ! -name "xcbglintegrations" \
        -exec rm -rf {} +
    if [[ -d "$QT_DIR/plugins/imageformats" ]]; then
        find "$QT_DIR/plugins/imageformats" -type f ! -name "*svg*" -delete
    fi
fi

# Strip unneeded executables from PySide6
find "$PYSIDE_DIR" -maxdepth 1 -type f -executable \
    ! -name "*.so*" \
    -delete 2>/dev/null || true

echo "==> Copying Matrix System Monitor application sources..."
cp \
    "$SCRIPT_DIR/main.py" \
    "$SCRIPT_DIR/version.py" \
    "$SCRIPT_DIR/version.json" \
    "$SCRIPT_DIR/updater.py" \
    "$SCRIPT_DIR/settings.py" \
    "$SCRIPT_DIR/theme.py" \
    "$SCRIPT_DIR/metrics.py" \
    "$SCRIPT_DIR/log_stream.py" \
    "$APPDIR/usr/app/"
cp -a "$SCRIPT_DIR/widgets" "$APPDIR/usr/app/"
cp -a "$SCRIPT_DIR/assets" "$APPDIR/usr/app/"
find "$APPDIR/usr/app" -type d -name "__pycache__" -prune -exec rm -rf {} +

echo "==> Writing AppRun, .DirIcon, and .desktop entry..."
cat > "$APPDIR/AppRun" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
APPDIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PYTHONHOME="$APPDIR/usr/python"
export PYTHONNOUSERSITE=1
export QT_PLUGIN_PATH="$APPDIR/usr/python/lib/python3.12/site-packages/PySide6/Qt/plugins"
exec "$APPDIR/usr/python/bin/python3.12" "$APPDIR/usr/app/main.py" "$@"
EOF
chmod +x "$APPDIR/AppRun"

cp "$SCRIPT_DIR/assets/$APP_ID.svg" "$APPDIR/$APP_ID.svg"
cp "$SCRIPT_DIR/assets/$APP_ID.svg" "$APPDIR/.DirIcon"

cat > "$APPDIR/$APP_ID.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Matrix System Monitor
Comment=Retro vibrant phosphor system telemetry, logs, clock, and calendar
Exec=AppRun --fullscreen --screen 1
Icon=$APP_ID
Terminal=false
Categories=System;Monitor;Utility;
Keywords=system;monitor;matrix;logs;telemetry;
StartupWMClass=$APP_ID
EOF

if [[ ! -x "$APPIMAGETOOL" ]]; then
    echo "==> Downloading appimagetool..."
    curl -fL "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage" -o "$APPIMAGETOOL"
    chmod +x "$APPIMAGETOOL"
fi

echo "==> Building $OUT_APPIMAGE..."
ARCH=x86_64 "$APPIMAGETOOL" --appimage-extract-and-run "$APPDIR" "$OUT_APPIMAGE"
chmod +x "$OUT_APPIMAGE"

SHA256="$(sha256sum "$OUT_APPIMAGE" | awk '{print $1}')"
APP_VER="$("$APPDIR/usr/python/bin/python3.12" -c "import sys; sys.path.insert(0, '$SCRIPT_DIR'); import version; print(version.APP_VERSION)")"

"$APPDIR/usr/python/bin/python3.12" - <<PY
import json
from pathlib import Path
p = Path("$SCRIPT_DIR/version.json")
data = json.loads(p.read_text(encoding="utf-8"))
data["version"] = "$APP_VER"
data["sha256"] = "$SHA256"
p.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
PY

echo "==> Done: $OUT_APPIMAGE ($(du -h "$OUT_APPIMAGE" | awk '{print $1}'))"
echo "==> Updated version.json: version=$APP_VER sha256=$SHA256"
