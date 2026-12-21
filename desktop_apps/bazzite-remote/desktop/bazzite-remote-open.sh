#!/usr/bin/env bash
set -euo pipefail

# Bazzite Remote launcher helper (installed to ~/.local/bin/bazzite-remote)

API_ENV="${HOME}/.config/bazzite-remote/api.env"
LOCAL_URL="http://127.0.0.1:8787/"
STATUS_URL="http://127.0.0.1:8787/api/v1/status"
WINDOW_SCRIPT="${HOME}/.local/share/bazzite-remote/control-plane/window.py"

resolve_url() {
    local url=""
    url="$(python3 -c '
import json, urllib.request
try:
    with urllib.request.urlopen("http://127.0.0.1:8787/api/v1/status", timeout=1.5) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        ts = data.get("tailscale") or {}
        if ts.get("web_url") and ts.get("https_ready", True):
            print(ts["web_url"])
            raise SystemExit(0)
        lan = data.get("lan") or {}
        if lan.get("enabled"):
            if lan.get("https_active") and lan.get("https_url"):
                print(lan["https_url"])
                raise SystemExit(0)
            if lan.get("http_active") and lan.get("http_url"):
                print(lan["http_url"])
                raise SystemExit(0)
except Exception:
    pass
' 2>/dev/null || true)"

    if [[ -n "${url}" ]]; then
        printf '%s' "${url}"
        return
    fi

    printf '%s' "${LOCAL_URL}"
}

notify() {
    local message="$1"
    if command -v notify-send >/dev/null 2>&1; then
        notify-send -a "Remote Desktop" -i bazzite-remote "Remote Desktop" "${message}" >/dev/null 2>&1 || true
    fi
}

case "${1:-}" in
    --copy-url)
        URL="$(resolve_url)"
        if command -v wl-copy >/dev/null 2>&1; then
            printf '%s' "${URL}" | wl-copy
            notify "Copied remote URL: ${URL}"
        else
            notify "Remote URL: ${URL}"
        fi
        exit 0
        ;;
    --restart)
        systemctl --user restart bazzite-remote-api.service
        systemctl --user restart bazzite-remote-tray.service 2>/dev/null || true
        notify "Restarted Remote Desktop service."
        exit 0
        ;;
    --browser)
        systemctl --user start bazzite-remote-api.service bazzite-remote-tray.service 2>/dev/null || true
        URL="$(resolve_url)"
        nohup xdg-open "${URL}" >/dev/null 2>&1 &
        exit 0
        ;;
    --open-local)
        systemctl --user start bazzite-remote-api.service bazzite-remote-tray.service 2>/dev/null || true
        ;;
esac

# Default action: ensure services are running and open the native app window.
systemctl --user start bazzite-remote-api.service 2>/dev/null || true
systemctl --user start bazzite-remote-tray.service 2>/dev/null || true

# Wait briefly for the local API to answer so the window never opens on an error page.
for _ in $(seq 1 20); do
    if python3 -c "import urllib.request; urllib.request.urlopen('${STATUS_URL}', timeout=1.0)" >/dev/null 2>&1; then
        break
    fi
    sleep 0.25
done

# 1. Preferred: native GTK 4 + Libadwaita + WebKit 6.0 app window.
if [[ -f "${WINDOW_SCRIPT}" && -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]] \
    && /usr/bin/python3 -c "import gi; gi.require_version('Gtk','4.0'); gi.require_version('Adw','1'); gi.require_version('WebKit','6.0'); from gi.repository import Gtk, Adw, WebKit" >/dev/null 2>&1; then
    nohup /usr/bin/python3 "${WINDOW_SCRIPT}" "${LOCAL_URL}" >/dev/null 2>&1 &
    exit 0
fi

# 2. Fallback: Chromium/Chrome standalone app-mode window (native or Flatpak).
for browser in google-chrome chromium chromium-browser; do
    if command -v "${browser}" >/dev/null 2>&1; then
        nohup "${browser}" "--app=${LOCAL_URL}" >/dev/null 2>&1 &
        exit 0
    fi
done
if command -v flatpak >/dev/null 2>&1 && flatpak info com.google.Chrome >/dev/null 2>&1; then
    nohup flatpak run com.google.Chrome "--app=${LOCAL_URL}" >/dev/null 2>&1 &
    exit 0
fi

# 3. Last resort: system default browser tab.
URL="$(resolve_url)"
nohup xdg-open "${URL}" >/dev/null 2>&1 &
