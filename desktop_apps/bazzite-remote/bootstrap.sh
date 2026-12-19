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
        loginctl enable-linger "${USER}"
    else
        log "User linger is already enabled for ${USER}."
    fi

    log "Reloading systemd --user daemon..."
    systemctl --user daemon-reload

    log "Enabling and starting bazzite-remote-api.service..."
    systemctl --user enable bazzite-remote-api.service
    systemctl --user restart bazzite-remote-api.service
}

# 9. Configure single Tailscale Serve HTTPS route for / -> 127.0.0.1:8787
configure_tailscale_serve() {
    if ! command -v tailscale >/dev/null 2>&1; then
        warn "Tailscale is not installed yet. Install Tailscale (e.g. 'ujust setup-tailscale'), then open http://127.0.0.1:${API_PORT} to finish setup."
        return
    fi

    if ! tailscale status >/dev/null 2>&1; then
        warn "Tailscale does not appear connected. Open http://127.0.0.1:${API_PORT} to complete setup."
        return
    fi

    log "Configuring Tailscale Serve HTTPS route (/ -> 127.0.0.1:${API_PORT})..."
    if ! tailscale serve status >/dev/null 2>&1; then
        if [[ -t 0 ]] && [[ -z "${REMOTE_DESKTOP_NONINTERACTIVE:-}" ]]; then
            warn "Granting current user (${USER}) Tailscale operator permission (one-time sudo prompt)..."
            sudo tailscale set --operator="${USER}"
        else
            log "Skipping Tailscale Serve route in non-interactive mode. Click 'Grant Operator Permission' in the Setup Wizard at http://127.0.0.1:${API_PORT}."
            return
        fi
    fi

    tailscale serve --bg --https=443 --set-path=/ "http://127.0.0.1:${API_PORT}"

    if [[ -n "${TS_DNS}" ]]; then
        log "Tailscale HTTPS endpoint configured: https://${TS_DNS}/"
    else
        log "Tailscale HTTPS route configured. Run 'tailscale serve status' to inspect."
    fi
}

write_version_stamp() {
    if [[ -f "${REPO_DIR}/VERSION" ]]; then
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
