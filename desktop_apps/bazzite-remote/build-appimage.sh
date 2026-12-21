#!/usr/bin/env bash
set -euo pipefail

# Build script for RemoteDesktop-<version>-x86_64.AppImage (Type 2 AppImage)
# Requires: mksquashfs, python3 + Rsvg/cairo, and the static AppImage type2-runtime binary.
# Bundles the pre-built web/dist/ frontend so external computers never need Node, npm, or Podman.

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_VERSION="$(tr -d '[:space:]' < "${REPO_DIR}/VERSION")"
DEFAULT_OUT_APPIMAGE="${REPO_DIR}/../RemoteDesktop-${APP_VERSION}-x86_64.AppImage"
OUT_APPIMAGE="${1:-${DEFAULT_OUT_APPIMAGE}}"
RUNTIME_CACHE="${RUNTIME_CACHE:-/tmp/appimage-type2-runtime-x86_64}"
RUNTIME_URL="https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64"
REBUILD_WEB="${REBUILD_WEB:-0}"

for arg in "$@"; do
    case "${arg}" in
        --rebuild-web) REBUILD_WEB=1 ;;
    esac
done
if [[ "${1:-}" == "--rebuild-web" ]]; then
    OUT_APPIMAGE="${DEFAULT_OUT_APPIMAGE}"
fi

log() {
    printf '[build-appimage] %s\n' "$*"
}

die() {
    printf '[build-appimage] ERROR: %s\n' "$*" >&2
    exit 1
}

command -v mksquashfs >/dev/null 2>&1 || die "mksquashfs not found (install squashfs-tools)."
command -v python3 >/dev/null 2>&1 || die "python3 not found."

# 1. Ensure pre-built web/dist/ is available
if [[ "${REBUILD_WEB}" == "1" || ! -f "${REPO_DIR}/web/dist/index.html" ]]; then
    log "Building web/ production bundle..."
    (cd "${REPO_DIR}/web" && npm run build)
fi
[[ -f "${REPO_DIR}/web/dist/index.html" ]] || die "web/dist/index.html missing."

# 2. Ensure AppImage Type 2 runtime is cached and valid ELF
if [[ ! -s "${RUNTIME_CACHE}" ]]; then
    log "Downloading AppImage type2-runtime to ${RUNTIME_CACHE}..."
    command -v curl >/dev/null 2>&1 || die "curl not found to download AppImage runtime."
    curl -fSL "${RUNTIME_URL}" -o "${RUNTIME_CACHE}"
fi
RUNTIME_SIZE="$(wc -c < "${RUNTIME_CACHE}")"
(( RUNTIME_SIZE > 100000 )) || die "Cached runtime looks too small (${RUNTIME_SIZE} bytes)."
if ! python3 -c "import sys; d=open(sys.argv[1],'rb').read(4); sys.exit(0 if d==b'\x7fELF' else 1)" "${RUNTIME_CACHE}"; then
    die "Cached runtime at ${RUNTIME_CACHE} is not a valid ELF binary."
fi

# 3. Stage clean AppDir
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT
APPDIR="${WORK_DIR}/RemoteDesktop.AppDir"
SHARE="${APPDIR}/usr/share/remote-desktop"

mkdir -p \
    "${SHARE}/control-plane" \
    "${SHARE}/desktop" \
    "${SHARE}/systemd" \
    "${SHARE}/web/dist" \
    "${APPDIR}/usr/share/applications" \
    "${APPDIR}/usr/share/icons/hicolor/256x256/apps" \
    "${APPDIR}/usr/share/icons/hicolor/scalable/apps"

log "Staging files into AppDir..."
cp -a "${REPO_DIR}/VERSION" "${APPDIR}/VERSION"
cp -a "${REPO_DIR}/VERSION" "${SHARE}/VERSION"
cp -a "${REPO_DIR}/README.md" "${SHARE}/README.md"
cp -a "${REPO_DIR}/openapi.yaml" "${SHARE}/openapi.yaml"
install -m 0755 "${REPO_DIR}/bootstrap.sh" "${SHARE}/bootstrap.sh"
install -m 0755 "${REPO_DIR}/install-desktop.sh" "${SHARE}/install-desktop.sh"

for f in main.py portal.py tray.py window.py webrtc_streamer.py display.py audio.py lan.py updater.py requirements.txt; do
    cp -a "${REPO_DIR}/control-plane/${f}" "${SHARE}/control-plane/${f}"
done

install -m 0755 "${REPO_DIR}/desktop/appimage_gui.py" "${SHARE}/desktop/appimage_gui.py"
install -m 0755 "${REPO_DIR}/desktop/bazzite-remote-open.sh" "${SHARE}/desktop/bazzite-remote-open.sh"
cp -a "${REPO_DIR}/desktop/bazzite-remote.desktop" "${SHARE}/desktop/bazzite-remote.desktop"
cp -a "${REPO_DIR}/desktop/bazzite-remote.svg" "${SHARE}/desktop/bazzite-remote.svg"

cp -a "${REPO_DIR}/systemd/bazzite-remote-api.service" "${SHARE}/systemd/bazzite-remote-api.service"
cp -a "${REPO_DIR}/systemd/bazzite-remote-tray.service" "${SHARE}/systemd/bazzite-remote-tray.service"

cp -a "${REPO_DIR}/web/dist/." "${SHARE}/web/dist/"

# 4. Render 256x256 PNG icon from desktop/bazzite-remote.svg
log "Rendering 256x256 icon..."
python3 - "${REPO_DIR}/desktop/bazzite-remote.svg" "${APPDIR}/remote-desktop.png" <<'PY'
import sys
import gi
gi.require_version("Rsvg", "2.0")
from gi.repository import Rsvg
import cairo

svg_path, out_path = sys.argv[1], sys.argv[2]
size = 256
with open(svg_path, "rb") as fh:
    handle = Rsvg.Handle.new_from_data(fh.read())
surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
ctx = cairo.Context(surface)
vp = Rsvg.Rectangle()
vp.x = 0
vp.y = 0
vp.width = size
vp.height = size
handle.render_document(ctx, vp)
surface.write_to_png(out_path)
PY

cp -a "${APPDIR}/remote-desktop.png" "${APPDIR}/usr/share/icons/hicolor/256x256/apps/remote-desktop.png"
cp -a "${REPO_DIR}/desktop/bazzite-remote.svg" "${APPDIR}/usr/share/icons/hicolor/scalable/apps/remote-desktop.svg"
ln -sf "remote-desktop.png" "${APPDIR}/.DirIcon"

# 5. Write AppImage root .desktop entry
cat >"${APPDIR}/remote-desktop.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Remote Desktop
GenericName=Remote Desktop
Comment=Low-latency remote desktop over Tailscale HTTPS
Exec=AppRun
Icon=remote-desktop
Terminal=false
Categories=Network;RemoteAccess;Utility;
StartupWMClass=remote-desktop-installer
EOF
cp -a "${APPDIR}/remote-desktop.desktop" "${APPDIR}/usr/share/applications/remote-desktop.desktop"

# 6. Write executable AppRun entrypoint
cat >"${APPDIR}/AppRun" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

APPDIR="$(cd "$(dirname "$0")" && pwd)"
SHARE="${APPDIR}/usr/share/remote-desktop"
DATA_DIR="${HOME}/.local/share/bazzite-remote"
CONFIG_DIR="${HOME}/.config/bazzite-remote"
VERSION_STAMP="${DATA_DIR}/.version"
LAUNCHER="${HOME}/.local/bin/bazzite-remote"
API_SERVICE="bazzite-remote-api.service"
TRAY_SERVICE="bazzite-remote-tray.service"
LOCAL_URL="http://127.0.0.1:8787/"

usage() {
    cat <<'USAGE'
Remote Desktop (Bazzite Linux / KDE Wayland)

Usage: RemoteDesktop-<version>-x86_64.AppImage [OPTION]

Options:
  (no option)   Open the setup GUI, or launch Remote Desktop if already installed & running
  --setup       Always open the GTK 4 setup / management window
  --install     Install or update directly in this terminal
  --open        Ensure services are running and open the web dashboard
  --status      Show systemd service status and Tailscale URL
  --uninstall   Remove Remote Desktop user-space files, launchers, and services
  -h, --help    Show this help message
USAGE
}

do_open() {
    systemctl --user start "${API_SERVICE}" "${TRAY_SERVICE}" 2>/dev/null || true
    if [[ -x "${LAUNCHER}" ]]; then
        exec "${LAUNCHER}"
    fi
    if command -v xdg-open >/dev/null 2>&1; then
        nohup xdg-open "${LOCAL_URL}" >/dev/null 2>&1 &
    else
        printf 'Open %s in your browser.\n' "${LOCAL_URL}"
    fi
}

do_status() {
    systemctl --user --no-pager status "${API_SERVICE}" "${TRAY_SERVICE}" || true
    if command -v tailscale >/dev/null 2>&1; then
        printf '\nTailscale Serve status:\n'
        tailscale serve status || true
    fi
    printf '\nLocal URL: %s\n' "${LOCAL_URL}"
}

do_uninstall() {
    printf '[remote-desktop] Stopping and disabling services...\n'
    systemctl --user disable --now "${API_SERVICE}" "${TRAY_SERVICE}" 2>/dev/null || true
    rm -f \
        "${HOME}/.config/systemd/user/${API_SERVICE}" \
        "${HOME}/.config/systemd/user/${TRAY_SERVICE}" \
        "${HOME}/.local/bin/bazzite-remote" \
        "${HOME}/.local/share/applications/bazzite-remote.desktop" \
        "${HOME}/Desktop/bazzite-remote.desktop" \
        "${HOME}/.local/share/icons/hicolor/scalable/apps/bazzite-remote.svg"
    rm -rf "${DATA_DIR}" "${CONFIG_DIR}"
    systemctl --user daemon-reload 2>/dev/null || true
    command -v tailscale >/dev/null 2>&1 && tailscale serve off 2>/dev/null || true
    command -v kbuildsycoca6 >/dev/null 2>&1 && kbuildsycoca6 --noincremental >/dev/null 2>&1 || true
    printf '[remote-desktop] Uninstalled cleanly.\n'
}

launch_gui_or_cli() {
    if [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]] && /usr/bin/python3 -c "import gi; gi.require_version('Gtk','4.0'); gi.require_version('Adw','1'); from gi.repository import Gtk, Adw" >/dev/null 2>&1; then
        export REMOTE_DESKTOP_APPDIR="${APPDIR}"
        exec /usr/bin/python3 "${SHARE}/desktop/appimage_gui.py"
    fi
    exec bash "${SHARE}/bootstrap.sh"
}

case "${1:-}" in
    -h|--help)
        usage
        exit 0
        ;;
    --install)
        exec env REMOTE_DESKTOP_NONINTERACTIVE="" bash "${SHARE}/bootstrap.sh"
        ;;
    --setup)
        launch_gui_or_cli
        ;;
    --open)
        do_open
        exit 0
        ;;
    --status)
        do_status
        exit 0
        ;;
    --uninstall)
        do_uninstall
        exit 0
        ;;
    "")
        APP_VER="$(cat "${APPDIR}/VERSION" 2>/dev/null || echo "")"
        INST_VER="$(cat "${VERSION_STAMP}" 2>/dev/null || echo "")"
        if [[ -n "${APP_VER}" && "${APP_VER}" == "${INST_VER}" && -x "${DATA_DIR}/venv/bin/uvicorn" ]] \
            && systemctl --user is-active --quiet "${API_SERVICE}" 2>/dev/null; then
            do_open
            exit 0
        fi
        launch_gui_or_cli
        ;;
    *)
        printf 'Unknown option: %s\n\n' "$1" >&2
        usage >&2
        exit 1
        ;;
esac
EOF
chmod 0755 "${APPDIR}/AppRun"

# 7. Pack SquashFS (gzip for maximum compatibility) and prepend runtime
SQUASHFS="${WORK_DIR}/RemoteDesktop.squashfs"
log "Packing SquashFS payload (gzip)..."
mksquashfs "${APPDIR}" "${SQUASHFS}" -root-owned -noappend -comp gzip -quiet

mkdir -p "$(dirname "${OUT_APPIMAGE}")"
cat "${RUNTIME_CACHE}" "${SQUASHFS}" > "${OUT_APPIMAGE}"
chmod 0755 "${OUT_APPIMAGE}"

log "Built ${OUT_APPIMAGE} ($(wc -c < "${OUT_APPIMAGE}") bytes)"
