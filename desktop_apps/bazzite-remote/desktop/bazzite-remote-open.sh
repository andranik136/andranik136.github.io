#!/usr/bin/env bash
set -euo pipefail

# Bazzite Remote launcher helper (installed to ~/.local/bin/bazzite-remote)

API_ENV="${HOME}/.config/bazzite-remote/api.env"
LOCAL_URL="http://127.0.0.1:8787/"
STATUS_URL="http://127.0.0.1:8787/api/v1/status"

resolve_url() {
    local url=""
    url="$(python3 -c '
import json, urllib.request
try:
    with urllib.request.urlopen("http://127.0.0.1:8787/api/v1/status", timeout=1.5) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        val = (data.get("tailscale") or {}).get("web_url") or ""
        if val:
            print(val)
except Exception:
    pass
' 2>/dev/null || true)"

    if [[ -n "${url}" ]]; then
        printf '%s' "${url}"
        return
    fi

    if [[ -f "${API_ENV}" ]]; then
        local host
        host="$(grep -E '^TAILSCALE_HOSTNAME=' "${API_ENV}" | head -n1 | cut -d= -f2- | tr -d '[:space:]' || true)"
        host="${host%.}"
        if [[ -n "${host}" ]]; then
            printf 'https://%s/' "${host}"
            return
        fi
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
    --open-local)
        systemctl --user start bazzite-remote-api.service bazzite-remote-tray.service 2>/dev/null || true
        nohup xdg-open "${LOCAL_URL}" >/dev/null 2>&1 &
        exit 0
        ;;
esac

# Default action: ensure services are running and open the dashboard.
systemctl --user start bazzite-remote-api.service 2>/dev/null || true
systemctl --user start bazzite-remote-tray.service 2>/dev/null || true

URL="$(resolve_url)"
if ! python3 -c "import urllib.request; urllib.request.urlopen('${STATUS_URL}', timeout=1.5)" >/dev/null 2>&1; then
    sleep 1
fi
nohup xdg-open "${URL}" >/dev/null 2>&1 &
