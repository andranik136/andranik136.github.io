#!/usr/bin/env bash
set -euo pipefail

# Bazzite Remote — KDE Plasma Desktop Integration Installer
# Installs:
#   - Scalable icon (~/.local/share/icons/hicolor/scalable/apps/bazzite-remote.svg)
#   - Launcher helper (~/.local/bin/bazzite-remote)
#   - Application launcher entry (~/.local/share/applications/bazzite-remote.desktop)
#   - Desktop shortcut (~/Desktop/bazzite-remote.desktop)
#   - Native KDE system tray daemon (bazzite-remote-tray.service)
# Strictly user-space only (no rpm-ostree / dnf / sudo).

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

ICON_DIR="${HOME}/.local/share/icons/hicolor/scalable/apps"
BIN_DIR="${HOME}/.local/bin"
APPS_DIR="${HOME}/.local/share/applications"
SYSTEMD_USER_DIR="${HOME}/.config/systemd/user"
CONTROL_PLANE_DEST="${HOME}/.local/share/bazzite-remote/control-plane"

if command -v xdg-user-dir >/dev/null 2>&1; then
    DESKTOP_DIR="$(xdg-user-dir DESKTOP 2>/dev/null || printf '%s/Desktop' "${HOME}")"
else
    DESKTOP_DIR="${HOME}/Desktop"
fi

EXEC_PATH="${BIN_DIR}/bazzite-remote"

log() {
    printf '[bazzite-remote-desktop] %s\n' "$*"
}

main() {
    log "Installing icon, launcher script, and desktop entries..."
    mkdir -p "${ICON_DIR}" "${BIN_DIR}" "${APPS_DIR}" "${DESKTOP_DIR}" "${SYSTEMD_USER_DIR}" "${CONTROL_PLANE_DEST}"

    install -m 0644 "${REPO_DIR}/desktop/bazzite-remote.svg" "${ICON_DIR}/bazzite-remote.svg"
    install -m 0755 "${REPO_DIR}/desktop/bazzite-remote-open.sh" "${EXEC_PATH}"

    local desktop_tmp
    desktop_tmp="$(mktemp)"
    sed "s|@EXEC_PATH@|${EXEC_PATH}|g" "${REPO_DIR}/desktop/bazzite-remote.desktop" >"${desktop_tmp}"

    install -m 0644 "${desktop_tmp}" "${APPS_DIR}/bazzite-remote.desktop"
    install -m 0755 "${desktop_tmp}" "${DESKTOP_DIR}/bazzite-remote.desktop"
    rm -f "${desktop_tmp}"

    # Mark Desktop shortcut as trusted so KDE Plasma launches it without a warning dialog.
    if command -v gio >/dev/null 2>&1; then
        gio set "${DESKTOP_DIR}/bazzite-remote.desktop" metadata::trusted true 2>/dev/null || true
    fi

    log "Installing system tray daemon, native window, and systemd user unit..."
    install -m 0644 "${REPO_DIR}/control-plane/tray.py" "${CONTROL_PLANE_DEST}/tray.py"
    install -m 0755 "${REPO_DIR}/control-plane/window.py" "${CONTROL_PLANE_DEST}/window.py"
    install -m 0644 "${REPO_DIR}/systemd/bazzite-remote-tray.service" "${SYSTEMD_USER_DIR}/bazzite-remote-tray.service"

    # Refresh desktop & icon caches best-effort.
    if command -v update-desktop-database >/dev/null 2>&1; then
        update-desktop-database "${APPS_DIR}" >/dev/null 2>&1 || true
    fi
    if command -v gtk-update-icon-cache >/dev/null 2>&1; then
        gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
    fi
    if command -v kbuildsycoca6 >/dev/null 2>&1; then
        kbuildsycoca6 --noincremental >/dev/null 2>&1 || true
    fi

    log "Enabling and starting bazzite-remote-tray.service..."
    systemctl --user daemon-reload || true
    if ! (systemctl --user enable bazzite-remote-tray.service && systemctl --user restart bazzite-remote-tray.service); then
        printf '[bazzite-remote-desktop] WARN: System tray icon service could not start (continuing; the app and web dashboard still work).\n' >&2
    fi

    log "KDE desktop integration complete:"
    log "  Launcher: ${APPS_DIR}/bazzite-remote.desktop"
    log "  Desktop:  ${DESKTOP_DIR}/bazzite-remote.desktop"
    log "  Icon:     ${ICON_DIR}/bazzite-remote.svg"
    log "  Tray:     bazzite-remote-tray.service"
}

main "$@"
