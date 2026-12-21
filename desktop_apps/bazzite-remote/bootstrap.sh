#!/usr/bin/env bash
set -euo pipefail

# Bazzite Remote — Idempotent single-service user-space bootstrap script
# Target OS: Bazzite Linux (Fedora Atomic / KDE Wayland)
# Strictly zero OS layering (no rpm-ostree / dnf), zero Sunshine, zero Podman bridge.

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

CONFIG_DIR="${HOME}/.config/bazzite-remote"
DATA_DIR="${HOME}/.local/share/bazzite-remote"
VENV_DIR="${DATA_DIR}/venv"
CONTROL_PLANE_DEST="${DATA_DIR}/control-plane"
WEB_DIST_DEST="${DATA_DIR}/web/dist"

SYSTEMD_USER_DIR="${HOME}/.config/systemd/user"
API_ENV="${CONFIG_DIR}/api.env"

NODE_IMAGE="docker.io/library/node:22-alpine"
API_PORT="8787"
REBUILD_WEB="${REBUILD_WEB:-0}"

for arg in "$@"; do
    case "${arg}" in
        --rebuild-web) REBUILD_WEB=1 ;;
    esac
done

log() {
    printf '[bazzite-remote] %s\n' "$*"
}

warn() {
    printf '[bazzite-remote] WARN: %s\n' "$*" >&2
}

die() {
    printf '[bazzite-remote] ERROR: %s\n' "$*" >&2
    exit 1
}

require_cmd() {
    local cmd="$1"
    local hint="${2:-}"
    if ! command -v "${cmd}" >/dev/null 2>&1; then
        if [[ -n "${hint}" ]]; then
            die "Required command '${cmd}' not found. ${hint}"
        fi
        die "Required command '${cmd}' not found."
    fi
}

ensure_env_key() {
    local file="$1"
    local key="$2"
    local value="$3"
    local update_if_empty="${4:-false}"

    if grep -qE "^${key}=" "${file}" 2>/dev/null; then
        if [[ "${update_if_empty}" == "true" ]]; then
            local current
            current="$(grep -E "^${key}=" "${file}" | head -n1 | cut -d= -f2-)"
            if [[ -z "${current}" && -n "${value}" ]]; then
                local escaped
                escaped="$(printf '%s' "${value}" | sed 's/[&|\\]/\\&/g')"
                sed -i "s|^${key}=.*|${key}=${escaped}|" "${file}"
            fi
        fi
    else
        printf '%s=%s\n' "${key}" "${value}" >>"${file}"
    fi
}

# 1. Verify host prerequisites (zero rpm-ostree mutations)
verify_prerequisites() {
    log "Checking prerequisites (Tailscale, GStreamer, Python, systemd)..."
    if ! command -v tailscale >/dev/null 2>&1; then
        warn "Tailscale not found — install or run 'ujust setup-tailscale' later, then complete setup in the web wizard."
    fi
    if ! command -v gst-inspect-1.0 >/dev/null 2>&1; then
        warn "gst-inspect-1.0 not found — GStreamer 1.0 + PipeWire plugins are required for screen streaming."
    else
        # Verify required GStreamer plugins actually used by webrtc_streamer.py.
        local plugin
        for plugin in pipewiresrc videoconvert videorate appsink; do
            if ! gst-inspect-1.0 "${plugin}" >/dev/null 2>&1; then
                warn "GStreamer plugin '${plugin}' not found."
            fi
        done
    fi
    require_cmd python3 "Python 3 is required for the control-plane venv."
    if ! python3 -m venv --help >/dev/null 2>&1; then
        die "Python 'venv' module is missing. On Debian/Ubuntu run 'sudo apt install python3-venv', or on Fedora install 'python3-virtualenv'/standard python3."
    fi
    require_cmd systemctl "systemd is required for user services."
    require_cmd loginctl "loginctl is required to enable user lingering."

    if ! python3 -c "import gi; gi.require_version('Gst','1.0'); from gi.repository import Gio, GLib, Gst" >/dev/null 2>&1; then
        warn "PyGObject GStreamer/Gio bindings could not be imported with system python3."
    fi
}

# 2. Detect best available H.264 encoder (nvenc -> vaapi -> x264)
detect_encoder() {
    if gst-inspect-1.0 nvh264enc >/dev/null 2>&1 && { [[ -e /dev/nvidia0 ]] || (command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1); }; then
        printf 'nvenc'
        return
    fi
    if gst-inspect-1.0 vah264enc >/dev/null 2>&1 && compgen -G '/dev/dri/renderD*' >/dev/null 2>&1; then
        printf 'vaapi'
        return
    fi
    if gst-inspect-1.0 x264enc >/dev/null 2>&1; then
        printf 'x264'
        return
    fi
    printf 'unknown'
}

# 3. Create user-space directories
prepare_directories() {
    log "Creating user-space directories..."
    mkdir -p \
        "${CONFIG_DIR}" \
        "${DATA_DIR}" \
        "${CONTROL_PLANE_DEST}" \
        "${WEB_DIST_DEST}" \
        "${SYSTEMD_USER_DIR}"
    chmod 700 "${CONFIG_DIR}"
}

# 4. Set up Python venv (--system-site-packages for preinstalled PyGObject/GStreamer)
setup_control_plane() {
    log "Setting up Python virtual environment at ${VENV_DIR} (--system-site-packages)..."
    if [[ ! -x "${VENV_DIR}/bin/python" ]]; then
        python3 -m venv --system-site-packages "${VENV_DIR}"
    elif grep -q '^include-system-site-packages = false' "${VENV_DIR}/pyvenv.cfg" 2>/dev/null; then
        sed -i 's|^include-system-site-packages = false|include-system-site-packages = true|' "${VENV_DIR}/pyvenv.cfg"
    fi

    "${VENV_DIR}/bin/pip" install --quiet --upgrade pip

    local req_file="${REPO_DIR}/control-plane/requirements.txt"
    if [[ -f "${req_file}" ]]; then
        log "Installing Python dependencies from ${req_file}..."
        "${VENV_DIR}/bin/pip" install --quiet -r "${req_file}"
    else
        warn "No control-plane/requirements.txt found; skipping dependency install."
    fi

    log "Deploying control-plane sources to ${CONTROL_PLANE_DEST}..."
    cp -a "${REPO_DIR}/control-plane/." "${CONTROL_PLANE_DEST}/"
}

# 5. Deploy pre-built web/dist/ if present, otherwise build web/ (host npm or rootless node:22-alpine)
build_web() {
    local web_dir="${REPO_DIR}/web"
    if [[ -f "${web_dir}/dist/index.html" && "${REBUILD_WEB}" != "1" ]]; then
        log "Using pre-built frontend bundle from ${web_dir}/dist..."
        rm -rf "${WEB_DIST_DEST}"
        mkdir -p "${WEB_DIST_DEST}"
        cp -a "${web_dir}/dist/." "${WEB_DIST_DEST}/"
        return
    fi

    if [[ ! -f "${web_dir}/package.json" ]]; then
        warn "No pre-built web/dist or web/package.json found; skipping frontend build."
        return
    fi

    if command -v npm >/dev/null 2>&1; then
        log "Building web/ using host npm..."
        (
            cd "${web_dir}"
            if [[ -f package-lock.json ]]; then
                npm ci
            else
                npm install
            fi
            npm run build
        )
    elif command -v podman >/dev/null 2>&1; then
        log "Host npm not found; building web/ inside rootless ${NODE_IMAGE}..."
        podman run --rm \
            --userns=keep-id \
            -v "${web_dir}:/work:Z" \
            -w /work \
            "${NODE_IMAGE}" \
            sh -eu -c 'if [ -f package-lock.json ]; then npm ci; else npm install; fi && npm run build'
    else
        die "Neither pre-built web/dist, 'npm', nor 'podman' is available to install the web UI."
    fi

    if [[ -d "${web_dir}/dist" ]]; then
        log "Deploying built frontend bundle to ${WEB_DIST_DEST}..."
        rm -rf "${WEB_DIST_DEST}"
        mkdir -p "${WEB_DIST_DEST}"
        cp -a "${web_dir}/dist/." "${WEB_DIST_DEST}/"
    else
        warn "web/dist was not produced after build."
    fi
}

# 6. Detect Tailscale DNS (best-effort)
detect_tailscale_info() {
    TS_DNS=""
    if command -v tailscale >/dev/null 2>&1 && tailscale status --json >/dev/null 2>&1; then
        TS_DNS="$(python3 -c '
import json, subprocess, sys
try:
    out = subprocess.check_output(["tailscale", "status", "--json"], text=True)
    data = json.loads(out)
    dns = data.get("Self", {}).get("DNSName", "")
    print(dns.rstrip("."))
except Exception:
    sys.exit(0)
' || true)"
    fi
}

# 7. Write api.env with chmod 600
write_env_file() {
    log "Writing ${API_ENV} (chmod 600)..."

    local old_umask
    old_umask="$(umask)"
    umask 077

    touch "${API_ENV}"
    chmod 600 "${API_ENV}"

    local generated_secret
    generated_secret="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"

    ensure_env_key "${API_ENV}" "BAZZITE_REMOTE_DATA_DIR" "${DATA_DIR}"
    ensure_env_key "${API_ENV}" "BAZZITE_REMOTE_CONFIG_DIR" "${CONFIG_DIR}"
    ensure_env_key "${API_ENV}" "WEB_DIST_DIR" "${WEB_DIST_DEST}"
    ensure_env_key "${API_ENV}" "ENCODER_TYPE" "${ENCODER}" true
    ensure_env_key "${API_ENV}" "API_SECRET" "${generated_secret}" true
    if [[ -n "${TS_DNS}" ]]; then
        ensure_env_key "${API_ENV}" "TAILSCALE_HOSTNAME" "${TS_DNS}" true
    fi

    umask "${old_umask}"
    chmod 600 "${API_ENV}"
}

# 8. Install systemd user unit, enable linger, reload & restart
install_and_start_service() {
    log "Installing systemd user unit..."
    install -m 0644 "${REPO_DIR}/systemd/bazzite-remote-api.service" "${SYSTEMD_USER_DIR}/bazzite-remote-api.service"

    local linger_state
    linger_state="$(loginctl show-user "${USER}" -p Linger --value 2>/dev/null || echo "no")"
    if [[ "${linger_state}" != "yes" ]]; then
        log "Enabling systemd user linger for ${USER}..."
        if ! loginctl enable-linger "${USER}" 2>/dev/null; then
            warn "Could not enable systemd user linger automatically (services will still run while logged in). You can run 'sudo loginctl enable-linger ${USER}' later if needed."
        fi
    else
        log "User linger is already enabled for ${USER}."
    fi

    log "Reloading systemd --user daemon..."
    systemctl --user daemon-reload

    log "Enabling and starting bazzite-remote-api.service..."
    systemctl --user enable bazzite-remote-api.service
    systemctl --user restart bazzite-remote-api.service
}

# Helper: extract first Tailscale approval/login URL from CLI output
extract_tailscale_url() {
    python3 -c '
import re, sys
text = sys.stdin.read()
m = re.search(r"https://login\.tailscale\.com/\S+", text)
if m:
    print(m.group(0).rstrip(".,;)"))
' 2>/dev/null || true
}

# Helper: run tailscale serve with a short timeout without aborting under set -e
run_tailscale_serve() {
    if command -v timeout >/dev/null 2>&1; then
        timeout 6s tailscale serve --bg --https=443 --set-path=/ "http://127.0.0.1:${API_PORT}" 2>&1
    else
        tailscale serve --bg --https=443 --set-path=/ "http://127.0.0.1:${API_PORT}" 2>&1
    fi
}

# 9. Configure single Tailscale Serve HTTPS route for / -> 127.0.0.1:8787
configure_tailscale_serve() {
    if ! command -v tailscale >/dev/null 2>&1; then
        warn "Tailscale is not installed yet. You can use Local Wi-Fi Only mode immediately, or run 'ujust setup-tailscale' and finish setup at http://127.0.0.1:${API_PORT}."
        return 0
    fi

    local ts_rc=0
    local ts_out=""
    ts_out="$(tailscale status 2>&1)" || ts_rc=$?
    if (( ts_rc != 0 )); then
        local ts_lower
        ts_lower="$(printf '%s' "${ts_out}" | tr '[:upper:]' '[:lower:]')"
        if [[ "${ts_lower}" == *"failed to connect to local tailscaled"* || "${ts_lower}" == *"not running"* ]]; then
            warn "Tailscale background service (tailscaled) is not running yet. Open http://127.0.0.1:${API_PORT} and click 'Start Tailscale & Sign In' (or choose Local Wi-Fi Only)."
        else
            warn "Tailscale is installed but not signed in yet. Open http://127.0.0.1:${API_PORT} to sign in, or choose Local Wi-Fi Only."
        fi
        return 0
    fi

    log "Configuring Tailscale Serve HTTPS route (/ -> 127.0.0.1:${API_PORT})..."
    local serve_rc=0
    local serve_out=""
    serve_out="$(run_tailscale_serve)" || serve_rc=$?

    local serve_lower
    serve_lower="$(printf '%s' "${serve_out}" | tr '[:upper:]' '[:lower:]')"

    if (( serve_rc != 0 )) && [[ "${serve_lower}" == *"access denied"* || "${serve_lower}" == *"operator"* ]]; then
        if [[ -t 0 ]] && [[ -z "${REMOTE_DESKTOP_NONINTERACTIVE:-}" ]] && command -v sudo >/dev/null 2>&1; then
            warn "Tailscale needs one-time operator permission for user '${USER}' to manage HTTPS routes (sudo prompt)..."
            if sudo tailscale set --operator="${USER}"; then
                serve_rc=0
                serve_out="$(run_tailscale_serve)" || serve_rc=$?
                serve_lower="$(printf '%s' "${serve_out}" | tr '[:upper:]' '[:lower:]')"
            else
                warn "Could not grant Tailscale operator permission automatically."
            fi
        fi
    fi

    if (( serve_rc == 0 )); then
        if [[ -n "${TS_DNS}" ]]; then
            log "Tailscale HTTPS endpoint configured: https://${TS_DNS}/"
        else
            log "Tailscale HTTPS route configured. Run 'tailscale serve status' to inspect."
        fi
        return 0
    fi

    # Never fail bootstrap because of Tailscale account/ACL/operator state — finish install
    # so the Setup Wizard & Troubleshooter can guide the user with 1-click fixes and links.
    if [[ "${serve_lower}" == *"access denied"* || "${serve_lower}" == *"operator"* ]]; then
        warn "Tailscale is installed, but your user '${USER}' does not have permission to configure HTTPS Serve routes yet."
        warn "Fix automatically: open http://127.0.0.1:${API_PORT} and click 'Grant Tailscale Permission' (uses a desktop password prompt)."
        warn "Or run once in a terminal: sudo tailscale set --operator=${USER}"
        return 0
    fi

    local auth_url=""
    auth_url="$(printf '%s' "${serve_out}" | extract_tailscale_url)"
    if [[ "${serve_lower}" == *"serve is not enabled"* || "${serve_lower}" == *"not enabled"* ]] || (( serve_rc == 124 )); then
        warn "Tailscale Serve / HTTPS Certificates must be enabled once on your Tailscale account (tailnet)."
        if [[ -n "${auth_url}" ]]; then
            warn "Open this link to enable Serve: ${auth_url}"
        else
            warn "Open https://login.tailscale.com/admin/dns and enable MagicDNS & HTTPS Certificates."
        fi
        warn "Then open http://127.0.0.1:${API_PORT} to bind HTTPS automatically (or switch to Local Wi-Fi Only)."
        return 0
    fi

    warn "Could not bind Tailscale HTTPS route yet: ${serve_out:-exit ${serve_rc}}"
    warn "Check Tailscale settings at https://login.tailscale.com/admin/dns or open http://127.0.0.1:${API_PORT} for guided troubleshooting."
    return 0
}

write_version_stamp() {
    if [[ -f "${REPO_DIR}/VERSION" ]]; then
        install -m 0644 "${REPO_DIR}/VERSION" "${DATA_DIR}/VERSION"
        install -m 0644 "${REPO_DIR}/VERSION" "${DATA_DIR}/.version"
    fi
}

main() {
    verify_prerequisites
    prepare_directories
    ENCODER="$(detect_encoder)"
    log "Detected H.264 encoder: ${ENCODER}"
    setup_control_plane
    build_web
    detect_tailscale_info
    write_env_file
    install_and_start_service
    configure_tailscale_serve
    if [[ -x "${REPO_DIR}/install-desktop.sh" ]]; then
        "${REPO_DIR}/install-desktop.sh"
    fi
    write_version_stamp
    log "Bootstrap complete."
}

main "$@"
