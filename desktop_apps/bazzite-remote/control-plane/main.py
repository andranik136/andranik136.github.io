"""Bazzite Remote Control Plane API (FastAPI + native KDE Portal + GStreamer WebRTC)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import pwd
import re
import secrets
import shutil
import socket
import subprocess
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request, Response, WebSocket, WebSocketDisconnect, status
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from audio import HostAudioManager
from display import DisplayManager, DisplayPresetId
from lan import API_PORT as LAN_PRIMARY_PORT, LAN_COOKIE_MAX_AGE, LAN_COOKIE_NAME, LAN_HTTP_PORT, LAN_HTTPS_PORT, LanManager
from portal import PortalSession
from updater import UpdateManager
from webrtc_streamer import PeerMode, StreamHub, detect_gst_encoder

logger = logging.getLogger("bazzite_remote.api")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

# ---------------------------------------------------------------------------
# Configuration (loaded strictly from environment / api.env)
# ---------------------------------------------------------------------------

TAILSCALE_CACHE_TTL_SECONDS = 30.0
API_PORT = 8787


def _get_config_dir() -> Path:
    configured = os.getenv("BAZZITE_REMOTE_CONFIG_DIR", "").strip()
    if configured:
        return Path(configured).expanduser().resolve()
    return (Path.home() / ".config" / "bazzite-remote").resolve()


def _get_data_dir() -> Path:
    configured = os.getenv("BAZZITE_REMOTE_DATA_DIR", "").strip()
    if configured:
        return Path(configured).expanduser().resolve()
    return (Path.home() / ".local" / "share" / "bazzite-remote").resolve()


def _get_api_env_path() -> Path:
    return _get_config_dir() / "api.env"


def _get_portal_token_path() -> Path:
    return _get_config_dir() / "portal.json"


def _get_web_dist_dir() -> Path:
    configured = os.getenv("WEB_DIST_DIR", "").strip()
    if configured:
        return Path(configured).expanduser().resolve()
    return (Path(__file__).resolve().parent.parent / "web" / "dist").resolve()


def _upsert_env_file(path: Path, updates: dict[str, str]) -> None:
    """Atomically upsert KEY=VALUE entries while preserving chmod 600 and other keys."""
    path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)

    existing_lines: list[str] = []
    if path.is_file():
        existing_lines = path.read_text(encoding="utf-8").splitlines()

    remaining = dict(updates)
    new_lines: list[str] = []
    for line in existing_lines:
        matched_key: str | None = None
        if "=" in line and not line.lstrip().startswith("#"):
            candidate = line.split("=", 1)[0].strip()
            if candidate in remaining:
                matched_key = candidate
        if matched_key is not None:
            new_lines.append(f"{matched_key}={remaining.pop(matched_key)}")
        else:
            new_lines.append(line)

    for key, value in remaining.items():
        new_lines.append(f"{key}={value}")

    content = "\n".join(new_lines) + "\n"
    tmp_path = path.with_name(f".{path.name}.tmp.{os.getpid()}")
    fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp_path, 0o600)
        os.replace(tmp_path, path)
        os.chmod(path, 0o600)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def _iso_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


# ---------------------------------------------------------------------------
# Pydantic v2 Schemas
# ---------------------------------------------------------------------------


class GpuInfo(BaseModel):
    encoder: Literal["nvenc", "vaapi", "x264", "unknown"]
    name: str | None = None
    vendor: str | None = None


class PortalInfo(BaseModel):
    state: Literal["idle", "prompting", "ready", "error"]
    has_restore_token: bool
    width: int | None = None
    height: int | None = None
    detail: str | None = None


class TailscaleInfo(BaseModel):
    hostname: str | None = None
    ipv4: str | None = None
    web_url: str | None = None
    connected: bool = False
    https_ready: bool = False
    issue_code: str | None = None
    issue_summary: str | None = None
    help_url: str | None = None
    help_label: str | None = None
    manual_command: str | None = None


class StreamProfile(BaseModel):
    id: Literal["performance", "standard", "quality"]
    label: str
    fps: int
    bitrate_kbps: int
    bitrate_mbps: int
    max_width: int
    max_height: int
    resolution_label: str
    is_default: bool = False
    description: str


class AudioInfo(BaseModel):
    available: bool
    host_muted: bool


class ScreenShareInfo(BaseModel):
    active: bool
    token: str | None = None
    watch_url: str | None = None
    lan_watch_url: str | None = None
    viewer_count: int = 0
    mute_host_audio: bool = False


class LanInfo(BaseModel):
    enabled: bool
    https_enabled: bool
    https_active: bool
    http_active: bool
    prefer_lan_onboarding: bool
    ipv4: str | None = None
    ipv4_addresses: list[str] = []
    mdns_hostname: str | None = None
    https_port: int = LAN_HTTPS_PORT
    http_port: int = LAN_HTTP_PORT
    https_url: str | None = None
    http_url: str | None = None
    https_qr_url: str | None = None
    http_qr_url: str | None = None
    pin: str | None = None
    ca_available: bool = False
    ca_fingerprint: str | None = None
    firewall_open: bool = True
    firewall_needs_action: bool = False
    error: str | None = None


class LanConfigRequest(BaseModel):
    enabled: bool | None = None
    https_enabled: bool | None = None
    prefer_lan_onboarding: bool | None = None


class LanAuthStatusResponse(BaseModel):
    required: bool
    authenticated: bool
    hostname: str
    https_url: str | None = None
    http_url: str | None = None
    ca_available: bool = False


class LanPinAuthRequest(BaseModel):
    pin: str


class LanTokenAuthRequest(BaseModel):
    token: str


class LanAuthResponse(BaseModel):
    ok: bool
    message: str


class PublicShareResponse(BaseModel):
    active: bool
    hostname: str
    viewer_count: int = 0
    mute_host_audio: bool = False


class StartScreenShareRequest(BaseModel):
    mute_host_audio: bool = False


class HostAudioMuteRequest(BaseModel):
    muted: bool


class StatusResponse(BaseModel):
    hostname: str
    online: bool
    gpu: GpuInfo
    portal: PortalInfo
    audio: AudioInfo
    screen_share: ScreenShareInfo
    active_session: Literal["desktop", "gamemode", "unknown"]
    tailscale: TailscaleInfo
    lan: LanInfo
    default_profile: Literal["performance", "standard", "quality"] = "standard"
    profiles: list[StreamProfile]
    timestamp: str


class SetupStateResponse(BaseModel):
    tailscale_installed: bool
    tailscale_daemon_active: bool
    tailscale_connected: bool
    tailscale_https_ready: bool
    tailscale_dns: str | None = None
    lan_enabled: bool = False
    lan_https_ready: bool = False
    lan_url: str | None = None
    portal_ready: bool
    needs_onboarding: bool


class SetupTailscaleResponse(BaseModel):
    auth_url: str | None = None
    connected: bool
    tailscale_https_ready: bool = False
    tailscale_dns: str | None = None
    needs_operator: bool = False
    issue_code: str | None = None
    help_url: str | None = None
    help_label: str | None = None
    manual_command: str | None = None
    message: str


class SetupTailscaleOperatorResponse(BaseModel):
    ok: bool
    operator: str
    message: str


class PortalAuthorizeResponse(BaseModel):
    ok: bool
    state: Literal["idle", "prompting", "ready", "error"]
    width: int | None = None
    height: int | None = None
    has_restore_token: bool
    message: str


class SessionSwitchRequest(BaseModel):
    target: Literal["plasma", "gamescope"]


class SessionSwitchResponse(BaseModel):
    ok: bool
    target: Literal["plasma", "gamescope"]
    active_session: Literal["desktop", "gamemode", "unknown"]
    message: str


class PowerRequest(BaseModel):
    action: Literal["suspend", "reboot"]


class PowerResponse(BaseModel):
    ok: bool
    action: Literal["suspend", "reboot"]
    message: str


class ServiceRestartResponse(BaseModel):
    ok: bool
    message: str


class UpdateStatusResponse(BaseModel):
    state: Literal[
        "idle",
        "checking",
        "up_to_date",
        "available",
        "downloading",
        "ready_to_restart",
        "error",
    ]
    current_version: str
    latest_version: str | None = None
    downloaded_version: str | None = None
    update_available: bool = False
    progress: int = 0
    message: str | None = None
    checked_at: str | None = None
    changelog_url: str
    appimage_url: str | None = None


class DisplayPresetInfo(BaseModel):
    id: DisplayPresetId
    label: str
    aspect_label: str
    width: int
    height: int
    rotation: Literal["none", "left", "right", "inverted"]
    scale: float


class DisplayPresetsResponse(BaseModel):
    available: bool
    output_name: str | None = None
    current_width: int | None = None
    current_height: int | None = None
    current_scale: float | None = None
    current_rotation: str | None = None
    active_preset: DisplayPresetId | Literal["custom"]
    auto_restore: bool
    presets: list[DisplayPresetInfo]


class DisplayPresetRequest(BaseModel):
    preset: DisplayPresetId | None = None
    auto_restore: bool | None = None


class DiagnosticItem(BaseModel):
    id: str
    label: str
    status: Literal["ok", "warn", "error"]
    summary: str
    detail: str | None = None
    action_id: str | None = None
    action_label: str | None = None
    help_url: str | None = None
    help_label: str | None = None
    manual_command: str | None = None


class DiagnosticsResponse(BaseModel):
    overall: Literal["ok", "warn", "error"]
    checks: list[DiagnosticItem]


class ErrorResponse(BaseModel):
    detail: str


# ---------------------------------------------------------------------------
# Shared portal, display & active WebRTC session state
# ---------------------------------------------------------------------------

_portal = PortalSession(_get_portal_token_path())
_display = DisplayManager(_get_config_dir())
_audio = HostAudioManager(_get_config_dir())
_lan = LanManager(_get_config_dir())
_updater = UpdateManager(_get_data_dir(), _get_config_dir())
_hub = StreamHub(on_capture_broken=_portal.invalidate_session)
_stream_lock = asyncio.Lock()
_share_state: dict[str, Any] = {
    "active": False,
    "token": None,
    "mute_host_audio": False,
}
_watch_sockets: dict[str, WebSocket] = {}


def _build_screen_share_info(ts_hostname: str | None) -> ScreenShareInfo:
    active = bool(_share_state["active"])
    token = str(_share_state["token"]) if active and _share_state["token"] else None
    watch_url = f"https://{ts_hostname}/?watch={token}" if (active and token and ts_hostname) else None
    lan_watch_url: str | None = None
    if active and token and _lan.is_enabled():
        lan_info = _lan.get_info(include_secrets=False)
        base = lan_info.get("https_url") or lan_info.get("http_url")
        if base:
            lan_watch_url = f"{base}/?watch={token}"
    return ScreenShareInfo(
        active=active,
        token=token,
        watch_url=watch_url,
        lan_watch_url=lan_watch_url,
        viewer_count=_hub.viewer_count(),
        mute_host_audio=bool(_share_state["mute_host_audio"]),
    )


def _default_profiles() -> list[StreamProfile]:
    quality_fps = _display.get_max_refresh_rate()
    return [
        StreamProfile(
            id="performance",
            label="Performance",
            fps=30,
            bitrate_kbps=10000,
            bitrate_mbps=10,
            max_width=1920,
            max_height=1080,
            resolution_label="1080p",
            is_default=False,
            description="Capped at 1080p · 30 FPS for low bandwidth and battery draw.",
        ),
        StreamProfile(
            id="standard",
            label="Standard",
            fps=60,
            bitrate_kbps=25000,
            bitrate_mbps=25,
            max_width=2560,
            max_height=1440,
            resolution_label="1440p",
            is_default=True,
            description="Capped at 1440p · 60 FPS for crisp everyday streaming.",
        ),
        StreamProfile(
            id="quality",
            label="Quality",
            fps=quality_fps,
            bitrate_kbps=50000,
            bitrate_mbps=50,
            max_width=3840,
            max_height=2160,
            resolution_label="4K",
            is_default=False,
            description="Up to 4K · 60+ FPS (matches display refresh rate) at maximum bitrate.",
        ),
    ]


def _profile_params(profile_id: str) -> tuple[int, int, int, int]:
    if profile_id in ("performance", "desktop"):
        return 30, 10000, 1920, 1080
    if profile_id == "quality":
        return _display.get_max_refresh_rate(), 50000, 3840, 2160
    return 60, 25000, 2560, 1440


# ---------------------------------------------------------------------------
# Subprocess helpers
# ---------------------------------------------------------------------------


async def _run_command(args: list[str], timeout: float = 10.0) -> tuple[int, str, str]:
    proc = await asyncio.create_subprocess_exec(
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        raise
    return (
        proc.returncode if proc.returncode is not None else -1,
        stdout_b.decode("utf-8", errors="replace").strip(),
        stderr_b.decode("utf-8", errors="replace").strip(),
    )


async def _run_command_capture_partial(
    args: list[str], timeout: float = 8.0
) -> tuple[int, str, str, bool]:
    proc = await asyncio.create_subprocess_exec(
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    stdout_chunks: list[bytes] = []
    stderr_chunks: list[bytes] = []

    async def _drain(stream: asyncio.StreamReader | None, bucket: list[bytes]) -> None:
        if stream is None:
            return
        while True:
            chunk = await stream.read(4096)
            if not chunk:
                break
            bucket.append(chunk)

    drain_out = asyncio.create_task(_drain(proc.stdout, stdout_chunks))
    drain_err = asyncio.create_task(_drain(proc.stderr, stderr_chunks))
    timed_out = False

    try:
        await asyncio.wait_for(proc.wait(), timeout=timeout)
    except asyncio.TimeoutError:
        timed_out = True
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        await proc.wait()

    await asyncio.gather(drain_out, drain_err, return_exceptions=True)
    return (
        proc.returncode if proc.returncode is not None else -1,
        b"".join(stdout_chunks).decode("utf-8", errors="replace").strip(),
        b"".join(stderr_chunks).decode("utf-8", errors="replace").strip(),
        timed_out,
    )


# ---------------------------------------------------------------------------
# Tailscale helpers
# ---------------------------------------------------------------------------

_ts_cache: dict[str, Any] = {"timestamp": 0.0, "state": None}
_TAILSCALE_CACHE_TTL_SECONDS = 15.0
_TAILSCALE_ADMIN_DNS_URL = "https://login.tailscale.com/admin/dns"
_TAILSCALE_ADMIN_MACHINES_URL = "https://login.tailscale.com/admin/machines"
_TAILSCALE_INSTALL_LINUX_URL = "https://tailscale.com/download/linux"
_TAILSCALE_AUTH_URL_RE = re.compile(r"https://login\.tailscale\.com/\S+")
_GENERIC_AUTH_URL_RE = re.compile(r"https://[^\s]+(?:auth|login|register)[^\s]*", re.IGNORECASE)


def _current_username() -> str:
    try:
        return pwd.getpwuid(os.getuid()).pw_name
    except Exception:
        return os.getenv("USER", "$USER") or "$USER"


def _extract_auth_url(text: str) -> str | None:
    match = _TAILSCALE_AUTH_URL_RE.search(text)
    if match:
        return match.group(0).rstrip(".,;)")
    fallback = _GENERIC_AUTH_URL_RE.search(text)
    if fallback:
        return fallback.group(0).rstrip(".,;)")
    return None


def _invalidate_tailscale_cache(dns_name: str | None = None, ipv4: str | None = None) -> None:
    _ts_cache["timestamp"] = 0.0
    _ts_cache["state"] = None
    if dns_name:
        os.environ["TAILSCALE_HOSTNAME"] = dns_name
    if ipv4:
        os.environ["TAILSCALE_IPV4"] = ipv4


def _inspect_tailscale(force: bool = False) -> dict[str, Any]:
    """Inspect live Tailscale CLI/daemon/Serve state with a short cache."""
    now_mono = time.monotonic()
    cached = _ts_cache.get("state")
    if not force and isinstance(cached, dict) and (now_mono - _ts_cache["timestamp"]) < _TAILSCALE_CACHE_TTL_SECONDS:
        return dict(cached)

    state: dict[str, Any] = {
        "installed": False,
        "daemon_active": False,
        "backend_state": "Unknown",
        "connected": False,
        "dns_name": None,
        "ipv4": None,
        "https_ready": False,
        "magicdns_enabled": False,
        "https_certs_enabled": False,
        "auth_url": None,
        "health": [],
    }

    tailscale = shutil.which("tailscale")
    if not tailscale:
        _ts_cache["timestamp"] = now_mono
        _ts_cache["state"] = state
        return dict(state)

    state["installed"] = True

    if shutil.which("systemctl"):
        try:
            res = subprocess.run(
                ["systemctl", "is-active", "--quiet", "tailscaled.service"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=1.0,
                check=False,
            )
            if res.returncode == 0:
                state["daemon_active"] = True
        except Exception:
            pass

    try:
        proc = subprocess.run(
            [tailscale, "status", "--json"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=1.5,
            check=False,
        )
        if proc.stdout.strip():
            data = json.loads(proc.stdout)
            if isinstance(data, dict):
                state["daemon_active"] = True
                backend_state = str(data.get("BackendState") or "Unknown")
                state["backend_state"] = backend_state
                state["connected"] = backend_state == "Running"
                self_node = data.get("Self") or {}
                dns_name = str(self_node.get("DNSName") or "").strip().rstrip(".") or None
                state["dns_name"] = dns_name
                for ip in self_node.get("TailscaleIPs") or []:
                    if isinstance(ip, str) and "." in ip:
                        state["ipv4"] = ip
                        break
                magic_suffix = str(data.get("MagicDNSSuffix") or "").strip()
                state["magicdns_enabled"] = bool(magic_suffix or dns_name)
                cert_domains = data.get("CertDomains") or []
                state["https_certs_enabled"] = isinstance(cert_domains, list) and len(cert_domains) > 0
                raw_auth = str(data.get("AuthURL") or "").strip()
                state["auth_url"] = raw_auth or None
                health = data.get("Health") or []
                if isinstance(health, list):
                    state["health"] = [str(item) for item in health if item]
    except Exception:
        pass

    if state["daemon_active"] and state["connected"]:
        try:
            raw_serve = subprocess.check_output(
                [tailscale, "serve", "status", "--json"],
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=1.5,
            )
            sdata = json.loads(raw_serve)
            if isinstance(sdata, dict):
                web_map = sdata.get("Web") or {}
                if isinstance(web_map, dict):
                    for host_port, entry in web_map.items():
                        if not isinstance(host_port, str) or not host_port.endswith(":443"):
                            continue
                        handlers = (entry or {}).get("Handlers") or {}
                        root_proxy = str(((handlers.get("/") or {}).get("Proxy")) or "")
                        if f":{API_PORT}" in root_proxy:
                            state["https_ready"] = True
                            break
        except Exception:
            pass

    _ts_cache["timestamp"] = now_mono
    _ts_cache["state"] = state
    return dict(state)


def _classify_tailscale_error(
    combined_output: str,
    timed_out: bool,
    ts_state: dict[str, Any],
) -> tuple[str, str, str | None, str | None, str | None, str | None, bool]:
    """Return (issue_code, summary, auth_url, help_url, help_label, manual_command, needs_operator)."""
    user = _current_username()
    lowered = (combined_output or "").lower()
    extracted_url = _extract_auth_url(combined_output or "")

    if not ts_state.get("installed"):
        return (
            "ts_not_installed",
            "Tailscale is not installed on this PC yet. Install it to connect from anywhere, or use Local Wi-Fi Only.",
            None,
            _TAILSCALE_INSTALL_LINUX_URL,
            "Install Tailscale on Linux",
            "ujust setup-tailscale",
            False,
        )

    if (
        "failed to connect to local tailscaled" in lowered
        or "not running" in lowered
        or not ts_state.get("daemon_active")
    ):
        return (
            "ts_daemon_stopped",
            "Tailscale is installed, but its background service (tailscaled) isn't running yet.",
            None,
            None,
            None,
            "sudo systemctl enable --now tailscaled",
            True,
        )

    if (
        "access denied" in lowered
        or "serve config denied" in lowered
        or "operator" in lowered
    ):
        return (
            "ts_operator_required",
            (
                f"Tailscale is already installed, but your user '{user}' doesn't have permission "
                "to configure Tailscale Serve HTTPS routes yet. This is a one-time Tailscale "
                "security setting (not a bug with your install)."
            ),
            None,
            None,
            None,
            f"sudo tailscale set --operator={user}",
            True,
        )

    backend_state = str(ts_state.get("backend_state") or "")
    if backend_state == "NeedsMachineAuth" or "needs machine auth" in lowered:
        return (
            "ts_needs_machine_auth",
            "This PC is waiting for device approval in your Tailscale admin console before it can connect.",
            None,
            _TAILSCALE_ADMIN_MACHINES_URL,
            "Approve Device in Tailscale Admin",
            None,
            False,
        )

    if backend_state == "NeedsLogin" or (not ts_state.get("connected") and extracted_url):
        login_url = extracted_url or ts_state.get("auth_url")
        return (
            "ts_needs_login",
            "Sign in or create a free Tailscale account in your browser to link this PC.",
            login_url,
            login_url,
            "Sign In to Tailscale",
            None,
            False,
        )

    if "serve is not enabled" in lowered or (timed_out and extracted_url):
        target_url = extracted_url or _TAILSCALE_ADMIN_DNS_URL
        return (
            "ts_serve_disabled",
            (
                "Tailscale Serve is not enabled on your Tailscale account (tailnet) yet. "
                "Enable it once in your browser, then Remote Desktop will bind HTTPS automatically."
            ),
            target_url,
            target_url,
            "Enable Tailscale Serve",
            None,
            False,
        )

    if "magicdns" in lowered or (ts_state.get("connected") and not ts_state.get("magicdns_enabled")):
        return (
            "ts_magicdns_disabled",
            (
                "MagicDNS is disabled in your Tailscale DNS settings. "
                "Turn on MagicDNS and HTTPS Certificates so Remote Desktop can create a private HTTPS URL."
            ),
            None,
            _TAILSCALE_ADMIN_DNS_URL,
            "Open Tailscale DNS Settings",
            None,
            False,
        )

    if (
        "https is not enabled" in lowered
        or "enable https" in lowered
        or ("cert" in lowered and "not enabled" in lowered)
        or (ts_state.get("connected") and not ts_state.get("https_certs_enabled"))
    ):
        return (
            "ts_https_disabled",
            (
                "HTTPS Certificates are disabled on your Tailscale account. "
                "Enable HTTPS Certificates in Tailscale DNS settings so iPhone/Android browsers trust the stream."
            ),
            None,
            _TAILSCALE_ADMIN_DNS_URL,
            "Enable HTTPS Certificates",
            None,
            False,
        )

    if timed_out:
        return (
            "ts_route_timeout",
            (
                "Timed out configuring Tailscale Serve. Make sure MagicDNS, HTTPS Certificates, and Serve "
                "are enabled in your Tailscale admin console, then retry."
            ),
            None,
            _TAILSCALE_ADMIN_DNS_URL,
            "Open Tailscale DNS Settings",
            f"sudo tailscale serve --bg --https=443 --set-path=/ http://127.0.0.1:{API_PORT}",
            False,
        )

    if not ts_state.get("https_ready"):
        return (
            "ts_route_missing",
            (
                "Tailscale is connected, but the private HTTPS route to Remote Desktop isn't active yet. "
                "Click Fix / Bind HTTPS Route (or Grant Permission if prompted)."
            ),
            None,
            _TAILSCALE_ADMIN_DNS_URL,
            "Tailscale DNS & HTTPS Settings",
            f"sudo tailscale serve --bg --https=443 --set-path=/ http://127.0.0.1:{API_PORT}",
            True,
        )

    return (
        "ts_unknown",
        combined_output or "Tailscale encountered an unexpected error.",
        extracted_url,
        _TAILSCALE_ADMIN_DNS_URL,
        "Open Tailscale DNS Settings",
        None,
        False,
    )


def _read_tailscale_info() -> tuple[str | None, str | None]:
    ts = _inspect_tailscale()
    if ts["connected"] and (ts["dns_name"] or ts["ipv4"]):
        return ts["dns_name"], ts["ipv4"]
    return ts["dns_name"], ts["ipv4"]


def _is_tailscale_daemon_active() -> bool:
    return bool(_inspect_tailscale()["daemon_active"])


def _detect_tailscale_state() -> tuple[bool, str | None, str | None]:
    ts = _inspect_tailscale(force=True)
    return bool(ts["connected"]), ts["dns_name"], ts["ipv4"]


def _check_tailscale_https_ready() -> bool:
    return bool(_inspect_tailscale(force=True)["https_ready"])


class _TailscaleActionRequired(Exception):
    def __init__(
        self,
        *,
        issue_code: str,
        message: str,
        auth_url: str | None = None,
        help_url: str | None = None,
        help_label: str | None = None,
        manual_command: str | None = None,
        needs_operator: bool = False,
    ) -> None:
        super().__init__(message)
        self.issue_code = issue_code
        self.auth_url = auth_url
        self.help_url = help_url
        self.help_label = help_label
        self.manual_command = manual_command
        self.needs_operator = needs_operator
        self.message = message


async def _configure_tailscale_serve(dns_name: str | None, ipv4: str | None) -> bool:
    if dns_name:
        _upsert_env_file(_get_api_env_path(), {"TAILSCALE_HOSTNAME": dns_name})
        os.environ["TAILSCALE_HOSTNAME"] = dns_name
    if ipv4:
        os.environ["TAILSCALE_IPV4"] = ipv4
    _invalidate_tailscale_cache(dns_name, ipv4)

    tailscale = shutil.which("tailscale")
    if not tailscale:
        return False

    rc_s, out_s, err_s, timed_out = await _run_command_capture_partial(
        [tailscale, "serve", "--bg", "--https=443", "--set-path=/", f"http://127.0.0.1:{API_PORT}"],
        timeout=6.0,
    )
    combined = "\n".join(part for part in (out_s, err_s) if part)
    ts_state = await asyncio.to_thread(_inspect_tailscale, True)

    if rc_s == 0 and not timed_out and ts_state["https_ready"]:
        return True

    if rc_s != 0 or timed_out or not ts_state["https_ready"]:
        issue_code, summary, auth_url, help_url, help_label, manual_cmd, needs_op = _classify_tailscale_error(
            combined, timed_out, ts_state
        )
        raise _TailscaleActionRequired(
            issue_code=issue_code,
            message=summary,
            auth_url=auth_url,
            help_url=help_url,
            help_label=help_label,
            manual_command=manual_cmd,
            needs_operator=needs_op,
        )

    return True


# ---------------------------------------------------------------------------
# Hardware & session detection helpers (fast, procfs/sysfs only)
# ---------------------------------------------------------------------------

_PCI_VENDOR_MAP = {
    "0x10de": "NVIDIA",
    "0x1002": "AMD",
    "0x8086": "Intel",
}


def _detect_gpu() -> GpuInfo:
    encoder_kind, _ = detect_gst_encoder()
    name: str | None = None
    vendor: str | None = None

    nvidia_gpus_dir = Path("/proc/driver/nvidia/gpus")
    if nvidia_gpus_dir.is_dir():
        vendor = "NVIDIA"
        for info_file in sorted(nvidia_gpus_dir.glob("*/information")):
            try:
                for line in info_file.read_text(encoding="utf-8", errors="ignore").splitlines():
                    if line.startswith("Model:"):
                        name = line.split(":", 1)[1].strip() or None
                        break
            except OSError:
                continue
            if name:
                break
    elif Path("/dev/nvidia0").exists():
        vendor = "NVIDIA"

    if vendor is None:
        drm_dir = Path("/sys/class/drm")
        if drm_dir.is_dir():
            for vendor_file in sorted(drm_dir.glob("card[0-9]*/device/vendor")):
                try:
                    raw_vendor = vendor_file.read_text(encoding="utf-8", errors="ignore").strip().lower()
                except OSError:
                    continue
                mapped = _PCI_VENDOR_MAP.get(raw_vendor)
                if mapped:
                    vendor = mapped
                    break

    return GpuInfo(encoder=encoder_kind, name=name, vendor=vendor)


def _detect_active_session() -> Literal["desktop", "gamemode", "unknown"]:
    proc_dir = Path("/proc")
    saw_plasma = False
    if proc_dir.is_dir():
        for comm_path in proc_dir.glob("[0-9]*/comm"):
            try:
                comm = comm_path.read_text(encoding="utf-8", errors="ignore").strip().lower()
            except OSError:
                continue
            if comm in ("gamescope-sessi", "gamescope-session", "gamescope"):
                return "gamemode"
            if comm in ("plasmashell", "kwin_wayland"):
                saw_plasma = True
    if saw_plasma:
        return "desktop"

    xdg_desktop = os.getenv("XDG_CURRENT_DESKTOP", "").strip().lower()
    if "gamescope" in xdg_desktop:
        return "gamemode"
    if "kde" in xdg_desktop or "plasma" in xdg_desktop:
        return "desktop"
    return "unknown"


# ---------------------------------------------------------------------------
# FastAPI application & API v1 routes
# ---------------------------------------------------------------------------

@asynccontextmanager
async def _lifespan(_app: FastAPI):
    # Clean up any leftover virtual audio sink from a prior crash/restart.
    await asyncio.to_thread(_audio.restore)
    await _lan.sync_servers(_app)
    try:
        yield
    finally:
        await _lan.stop_servers()
        await _hub.kick_mode("watch")
        await _hub.kick_mode("control")
        await asyncio.to_thread(_audio.restore)
        await asyncio.to_thread(_display.restore_if_needed)
        _portal.close()


app = FastAPI(
    title="Bazzite Remote Control Plane API",
    version="2.2.0",
    description=(
        "Self-contained Bazzite Remote API backed by KDE RemoteDesktop/ScreenCast "
        "portals, PipeWire video/audio, and aiortc WebRTC multi-viewer streaming "
        "over Tailscale HTTPS or Local Network (LAN) HTTPS/HTTP."
    ),
    lifespan=_lifespan,
)

_LAN_PUBLIC_API_PATHS = frozenset(
    {
        "/api/v1/lan/auth/status",
        "/api/v1/lan/auth/pin",
        "/api/v1/lan/auth/token",
        "/api/v1/lan/ca.crt",
        "/api/v1/share/public",
    }
)


def _scope_server_port(scope: dict[str, Any]) -> int:
    server = scope.get("server")
    if isinstance(server, (tuple, list)) and len(server) >= 2 and isinstance(server[1], int):
        return server[1]
    return LAN_PRIMARY_PORT


@app.middleware("http")
async def lan_auth_middleware(request: Request, call_next):
    server_port = _scope_server_port(request.scope)
    if server_port in (LAN_HTTPS_PORT, LAN_HTTP_PORT):
        request.state.is_lan = True
        authed = _lan.verify_session_cookie(request.cookies.get(LAN_COOKIE_NAME))
        request.state.lan_authenticated = authed
        path = request.url.path
        if path.startswith("/api/") and path not in _LAN_PUBLIC_API_PATHS and not authed:
            return JSONResponse(
                status_code=status.HTTP_401_UNAUTHORIZED,
                content={"detail": "Local network authentication required."},
            )
    else:
        request.state.is_lan = False
        request.state.lan_authenticated = True
    return await call_next(request)


@app.get(
    "/api/v1/status",
    response_model=StatusResponse,
    tags=["Status"],
    summary="Get host, GPU encoder, KDE portal, session, and stream profile status",
)
async def get_status(request: Request) -> StatusResponse:
    ts_state = await asyncio.to_thread(_inspect_tailscale)
    ts_hostname = ts_state["dns_name"]
    ts_ipv4 = ts_state["ipv4"]
    ts_connected = bool(ts_state["connected"])
    ts_https_ready = bool(ts_state["https_ready"])

    portal_status = _portal.get_status()
    is_lan = bool(getattr(request.state, "is_lan", False))
    lan_info = await asyncio.to_thread(_lan.get_info, include_secrets=not is_lan)

    web_url = f"https://{ts_hostname}" if (ts_connected and ts_https_ready and ts_hostname) else None
    ts_issue_code: str | None = None
    ts_issue_summary: str | None = None
    ts_help_url: str | None = None
    ts_help_label: str | None = None
    ts_manual_cmd: str | None = None
    if ts_state["installed"] and not (ts_connected and ts_https_ready):
        (
            ts_issue_code,
            ts_issue_summary,
            _,
            ts_help_url,
            ts_help_label,
            ts_manual_cmd,
            _,
        ) = _classify_tailscale_error("", False, ts_state)

    host_label = socket.gethostname()
    if ts_hostname:
        host_label = ts_hostname.split(".", 1)[0]

    return StatusResponse(
        hostname=host_label,
        online=True,
        gpu=_detect_gpu(),
        portal=PortalInfo(
            state=portal_status.state,
            has_restore_token=portal_status.has_restore_token,
            width=portal_status.width,
            height=portal_status.height,
            detail=portal_status.detail,
        ),
        audio=AudioInfo(
            available=_audio.is_available(),
            host_muted=_audio.is_host_muted(),
        ),
        screen_share=_build_screen_share_info(ts_hostname if (ts_connected and ts_https_ready) else None),
        active_session=_detect_active_session(),
        tailscale=TailscaleInfo(
            hostname=ts_hostname,
            ipv4=ts_ipv4,
            web_url=web_url,
            connected=ts_connected,
            https_ready=ts_https_ready,
            issue_code=ts_issue_code,
            issue_summary=ts_issue_summary,
            help_url=ts_help_url,
            help_label=ts_help_label,
            manual_command=ts_manual_cmd,
        ),
        lan=LanInfo(**lan_info),
        default_profile="standard",
        profiles=_default_profiles(),
        timestamp=_iso_utc(datetime.now(timezone.utc)),
    )


@app.get(
    "/api/v1/diagnostics",
    response_model=DiagnosticsResponse,
    tags=["Status"],
    summary="Run self-diagnostics across Tailscale, LAN/firewall, KDE portal, video capture, and audio",
)
async def get_diagnostics() -> DiagnosticsResponse:
    ts_state, lan_info = await asyncio.gather(
        asyncio.to_thread(_inspect_tailscale, True),
        asyncio.to_thread(_lan.get_info, include_secrets=False),
    )
    checks: list[DiagnosticItem] = []
    lan_enabled = bool(lan_info["enabled"])

    # 1. Tailscale check
    if not ts_state["installed"]:
        checks.append(
            DiagnosticItem(
                id="tailscale",
                label="Tailscale (Remote Access)",
                status="ok" if lan_enabled else "warn",
                summary=(
                    "Not installed (optional — Local Wi-Fi mode is active)."
                    if lan_enabled
                    else "Not installed on this PC yet."
                ),
                action_id="open_setup_wizard",
                action_label="Open Setup Wizard",
                help_url=_TAILSCALE_INSTALL_LINUX_URL,
                help_label="Install Tailscale on Linux",
                manual_command="ujust setup-tailscale",
            )
        )
    elif ts_state["connected"] and ts_state["https_ready"]:
        checks.append(
            DiagnosticItem(
                id="tailscale",
                label="Tailscale HTTPS",
                status="ok",
                summary=f"Connected and serving https://{ts_state['dns_name']}" if ts_state["dns_name"] else "Connected and serving HTTPS.",
            )
        )
    else:
        issue_code, summary, _, help_url, help_label, manual_cmd, needs_op = _classify_tailscale_error(
            "", False, ts_state
        )
        action_id: str | None = "setup_tailscale"
        action_label: str | None = "Fix / Bind HTTPS Route"
        if needs_op and issue_code in ("ts_daemon_stopped", "ts_operator_required"):
            action_id = "grant_ts_operator"
            action_label = "Start Tailscale" if issue_code == "ts_daemon_stopped" else "Grant Permission"
        elif issue_code in ("ts_needs_login", "ts_needs_machine_auth", "ts_serve_disabled", "ts_https_disabled", "ts_magicdns_disabled"):
            action_id = "setup_tailscale"
            action_label = "Re-check & Bind"
        checks.append(
            DiagnosticItem(
                id="tailscale",
                label="Tailscale HTTPS",
                status="warn" if lan_enabled else "error",
                summary=summary,
                detail=f"Backend state: {ts_state['backend_state']}" if ts_state["backend_state"] != "Unknown" else None,
                action_id=action_id,
                action_label=action_label,
                help_url=help_url,
                help_label=help_label,
                manual_command=manual_cmd,
            )
        )

    # 2. Local Wi-Fi & Firewall check
    if lan_enabled:
        if lan_info["firewall_needs_action"]:
            checks.append(
                DiagnosticItem(
                    id="lan_firewall",
                    label="Local Wi-Fi Firewall",
                    status="warn",
                    summary="Firewall is blocking TCP ports 8788 & 8789 for other devices on your Wi-Fi.",
                    action_id="open_lan_firewall",
                    action_label="Allow on Firewall",
                    manual_command="sudo firewall-cmd --add-port=8788/tcp --add-port=8789/tcp --permanent && sudo firewall-cmd --reload",
                )
            )
        elif not lan_info["ipv4"]:
            checks.append(
                DiagnosticItem(
                    id="lan_network",
                    label="Local Wi-Fi Network",
                    status="warn",
                    summary="No LAN IPv4 address detected. Connect this PC to Wi-Fi or Ethernet.",
                )
            )
        elif lan_info["https_enabled"] and not lan_info["https_active"]:
            checks.append(
                DiagnosticItem(
                    id="lan_https",
                    label="Local HTTPS Listener",
                    status="error",
                    summary=lan_info["error"] or "Local HTTPS listener on port 8788 is not active.",
                    action_id="restart_service",
                    action_label="Restart Service",
                )
            )
        else:
            checks.append(
                DiagnosticItem(
                    id="lan",
                    label="Local Wi-Fi Access",
                    status="ok",
                    summary=f"Active on {lan_info['https_url'] or lan_info['http_url']}.",
                )
            )

    # 3. KDE Screen Sharing Portal check
    portal_st = _portal.get_status()
    if portal_st.has_restore_token or portal_st.state == "ready":
        checks.append(
            DiagnosticItem(
                id="portal",
                label="KDE Screen Sharing",
                status="ok",
                summary="Authorized and ready for silent reconnection.",
            )
        )
    elif portal_st.state == "error":
        checks.append(
            DiagnosticItem(
                id="portal",
                label="KDE Screen Sharing",
                status="error",
                summary=portal_st.detail or "Screen sharing authorization failed.",
                action_id="authorize_portal",
                action_label="Retry Screen Sharing",
            )
        )
    else:
        checks.append(
            DiagnosticItem(
                id="portal",
                label="KDE Screen Sharing",
                status="warn",
                summary="Approve the one-time KDE ScreenCast & Remote Input dialog on your desktop.",
                action_id="authorize_portal",
                action_label="Approve Screen Sharing",
            )
        )

    # 4. GStreamer / Video capture check
    try:
        import gi
        gi.require_version("Gst", "1.0")
        from gi.repository import Gst
        Gst.init(None)
        missing_plugins = [
            p for p in ("pipewiresrc", "videoconvert", "videorate", "appsink") if Gst.ElementFactory.find(p) is None
        ]
    except Exception:
        missing_plugins = ["gstreamer"]

    gpu = _detect_gpu()
    if missing_plugins:
        checks.append(
            DiagnosticItem(
                id="video_capture",
                label="Video Capture Pipeline",
                status="error",
                summary=f"Missing GStreamer plugin(s): {', '.join(missing_plugins)}.",
                detail="Install GStreamer PipeWire plugins (gst-plugin-pipewire / gstreamer1-plugins-base).",
            )
        )
    else:
        checks.append(
            DiagnosticItem(
                id="video_capture",
                label="Video Capture & Encoder",
                status="ok",
                summary=f"Ready using {gpu.encoder.upper()} encoder.",
            )
        )

    # 5. Audio passthrough check
    if _audio.is_available():
        checks.append(
            DiagnosticItem(
                id="audio",
                label="Audio Passthrough",
                status="ok",
                summary="128 kbps Opus audio passthrough available.",
            )
        )
    else:
        checks.append(
            DiagnosticItem(
                id="audio",
                label="Audio Passthrough",
                status="warn",
                summary="Audio passthrough unavailable (video-only mode). Check PulseAudio / PipeWire pactl.",
            )
        )

    overall: Literal["ok", "warn", "error"] = "ok"
    if any(c.status == "error" for c in checks):
        overall = "error"
    elif any(c.status == "warn" for c in checks):
        overall = "warn"

    return DiagnosticsResponse(overall=overall, checks=checks)


@app.get(
    "/api/v1/setup/state",
    response_model=SetupStateResponse,
    tags=["Setup"],
    summary="Get first-launch onboarding checklist state",
)
async def get_setup_state() -> SetupStateResponse:
    ts_installed = shutil.which("tailscale") is not None
    ts_daemon_active, ts_state, https_ready, lan_info = await asyncio.gather(
        asyncio.to_thread(_is_tailscale_daemon_active),
        asyncio.to_thread(_detect_tailscale_state),
        asyncio.to_thread(_check_tailscale_https_ready),
        asyncio.to_thread(_lan.get_info, include_secrets=False),
    )
    ts_connected, ts_dns, _ = ts_state
    lan_enabled = bool(lan_info["enabled"])
    lan_https_ready = bool(lan_info["https_active"])
    lan_url = lan_info["https_url"] or lan_info["http_url"]
    portal_status = _portal.get_status()
    portal_ready = portal_status.has_restore_token or portal_status.state == "ready"
    needs_onboarding = not ((ts_connected and https_ready) or lan_enabled)

    return SetupStateResponse(
        tailscale_installed=ts_installed,
        tailscale_daemon_active=ts_daemon_active,
        tailscale_connected=ts_connected,
        tailscale_https_ready=https_ready,
        tailscale_dns=ts_dns,
        lan_enabled=lan_enabled,
        lan_https_ready=lan_https_ready,
        lan_url=lan_url,
        portal_ready=portal_ready,
        needs_onboarding=needs_onboarding,
    )


@app.post(
    "/api/v1/setup/tailscale",
    response_model=SetupTailscaleResponse,
    responses={
        500: {"model": ErrorResponse, "description": "Failed to configure Tailscale routes"},
        501: {"model": ErrorResponse, "description": "Tailscale CLI not available"},
    },
    tags=["Setup"],
    summary="Start Tailscale login flow and bind HTTPS route once connected",
)
async def setup_tailscale() -> SetupTailscaleResponse:
    tailscale = shutil.which("tailscale")
    if not tailscale:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="tailscale CLI is not installed on this host. Run 'ujust setup-tailscale' or use Local Wi-Fi Only mode.",
        )

    ts_state = await asyncio.to_thread(_inspect_tailscale, True)
    if not ts_state["daemon_active"]:
        issue_code, summary, auth_url, help_url, help_label, manual_cmd, needs_op = _classify_tailscale_error(
            "", False, ts_state
        )
        return SetupTailscaleResponse(
            auth_url=auth_url,
            connected=False,
            tailscale_https_ready=False,
            tailscale_dns=None,
            needs_operator=needs_op,
            issue_code=issue_code,
            help_url=help_url,
            help_label=help_label,
            manual_command=manual_cmd,
            message=summary,
        )

    connected = bool(ts_state["connected"])
    dns_name = ts_state["dns_name"]
    ipv4 = ts_state["ipv4"]
    auth_url: str | None = ts_state["auth_url"]

    if not connected:
        if ts_state["backend_state"] == "NeedsMachineAuth":
            issue_code, summary, _, help_url, help_label, manual_cmd, needs_op = _classify_tailscale_error(
                "", False, ts_state
            )
            return SetupTailscaleResponse(
                auth_url=None,
                connected=False,
                tailscale_https_ready=False,
                tailscale_dns=dns_name,
                needs_operator=needs_op,
                issue_code=issue_code,
                help_url=help_url,
                help_label=help_label,
                manual_command=manual_cmd,
                message=summary,
            )

        rc, stdout, stderr, timed_out = await _run_command_capture_partial(
            [tailscale, "up", "--timeout=10s"],
            timeout=12.0,
        )
        combined = "\n".join(part for part in (stdout, stderr) if part)
        auth_url = _extract_auth_url(combined) or auth_url
        ts_state = await asyncio.to_thread(_inspect_tailscale, True)
        connected = bool(ts_state["connected"])
        dns_name = ts_state["dns_name"]
        ipv4 = ts_state["ipv4"]

        if not connected and not auth_url and (rc != 0 or timed_out):
            issue_code, summary, classified_url, help_url, help_label, manual_cmd, needs_op = _classify_tailscale_error(
                combined, timed_out, ts_state
            )
            return SetupTailscaleResponse(
                auth_url=classified_url,
                connected=False,
                tailscale_https_ready=False,
                tailscale_dns=dns_name,
                needs_operator=needs_op,
                issue_code=issue_code,
                help_url=help_url,
                help_label=help_label,
                manual_command=manual_cmd,
                message=summary,
            )

    if not connected:
        return SetupTailscaleResponse(
            auth_url=auth_url,
            connected=False,
            tailscale_https_ready=False,
            tailscale_dns=dns_name,
            needs_operator=False,
            issue_code="ts_needs_login",
            help_url=auth_url,
            help_label="Sign In to Tailscale",
            message="Sign in or create a free Tailscale account in your browser to link this PC.",
        )

    try:
        https_ready = await _configure_tailscale_serve(dns_name, ipv4)
    except _TailscaleActionRequired as exc:
        return SetupTailscaleResponse(
            auth_url=exc.auth_url,
            connected=True,
            tailscale_https_ready=False,
            tailscale_dns=dns_name,
            needs_operator=exc.needs_operator,
            issue_code=exc.issue_code,
            help_url=exc.help_url,
            help_label=exc.help_label,
            manual_command=exc.manual_command,
            message=exc.message,
        )

    return SetupTailscaleResponse(
        auth_url=None,
        connected=True,
        tailscale_https_ready=https_ready,
        tailscale_dns=dns_name,
        needs_operator=False,
        message=(
            f"Tailscale connected and HTTPS configured for https://{dns_name}."
            if https_ready and dns_name
            else "Tailscale connected."
        ),
    )


@app.post(
    "/api/v1/setup/tailscale/operator",
    response_model=SetupTailscaleOperatorResponse,
    responses={
        403: {"model": ErrorResponse, "description": "Authorization cancelled or denied"},
        500: {"model": ErrorResponse, "description": "Failed to grant Tailscale operator permission"},
        501: {"model": ErrorResponse, "description": "pkexec or tailscale CLI not available"},
        504: {"model": ErrorResponse, "description": "Timed out waiting for desktop authorization prompt"},
    },
    tags=["Setup"],
    summary="Grant Tailscale operator permission and attempt HTTPS route binding via Polkit prompt",
)
async def grant_tailscale_operator() -> SetupTailscaleOperatorResponse:
    pkexec = shutil.which("pkexec")
    tailscale = shutil.which("tailscale")
    username = _current_username()
    if not pkexec or not tailscale:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail=f"pkexec or tailscale CLI is not available. Run once in a terminal: sudo tailscale set --operator={username}",
        )

    try:
        rc, stdout, stderr = await _run_command(
            [
                pkexec,
                "/bin/sh",
                "-c",
                "systemctl enable --now tailscaled.service >/dev/null 2>&1 || true; "
                "for _ in 1 2 3 4 5 6 7 8 9 10; do [ -S /run/tailscale/tailscaled.sock ] && break; sleep 0.5; done; "
                '"$1" set --operator="$2"; '
                'if "$1" status >/dev/null 2>&1; then '
                '  if command -v timeout >/dev/null 2>&1; then '
                f'    timeout 5s "$1" serve --bg --https=443 --set-path=/ http://127.0.0.1:{API_PORT} >/dev/null 2>&1 || true; '
                "  else "
                f'    "$1" serve --bg --https=443 --set-path=/ http://127.0.0.1:{API_PORT} >/dev/null 2>&1 || true; '
                "  fi; "
                "fi",
                "remote-desktop-ts-setup",
                tailscale,
                username,
            ],
            timeout=60.0,
        )
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=f"Timed out waiting for the desktop prompt. Or run once in a terminal: sudo tailscale set --operator={username}",
        ) from exc

    _invalidate_tailscale_cache()

    if rc in (126, 127):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Authorization was cancelled or denied. You can also run once in a terminal: sudo tailscale set --operator={username}",
        )

    if rc != 0:
        detail = stderr or stdout or f"pkexec tailscale set exited with code {rc}."
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"{detail} (Fallback command: sudo tailscale set --operator={username})",
        )

    return SetupTailscaleOperatorResponse(
        ok=True,
        operator=username,
        message=f"Tailscale started and operator permission granted to {username}.",
    )


@app.post(
    "/api/v1/portal/authorize",
    response_model=PortalAuthorizeResponse,
    responses={
        500: {"model": ErrorResponse, "description": "KDE portal authorization failed or cancelled"},
    },
    tags=["Portal"],
    summary="Authorize KDE Wayland ScreenCast and RemoteDesktop portal once",
)
async def authorize_portal() -> PortalAuthorizeResponse:
    try:
        _, _, width, height = await asyncio.to_thread(_portal.ensure_session)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc

    st = _portal.get_status()
    return PortalAuthorizeResponse(
        ok=True,
        state=st.state,
        width=width,
        height=height,
        has_restore_token=st.has_restore_token,
        message=f"KDE screen sharing ready ({width}×{height}).",
    )


@app.post(
    "/api/v1/session/switch",
    response_model=SessionSwitchResponse,
    responses={
        500: {"model": ErrorResponse, "description": "Session switch command failed"},
        501: {"model": ErrorResponse, "description": "steamos-session-select not available"},
    },
    tags=["Session"],
    summary="Switch active session between KDE Plasma and Gamescope",
)
async def switch_session(payload: SessionSwitchRequest) -> SessionSwitchResponse:
    cmd = shutil.which("steamos-session-select")
    if not cmd:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="steamos-session-select is not installed or not in PATH on this host.",
        )

    try:
        rc, stdout, stderr = await _run_command([cmd, payload.target], timeout=10.0)
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"steamos-session-select {payload.target} timed out.",
        ) from exc

    if rc != 0:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=stderr or stdout or f"steamos-session-select exited with code {rc}.",
        )

    return SessionSwitchResponse(
        ok=True,
        target=payload.target,
        active_session=_detect_active_session(),
        message=f"Requested switch to {payload.target} session.",
    )


@app.post(
    "/api/v1/power",
    response_model=PowerResponse,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        500: {"model": ErrorResponse, "description": "Power command failed"},
        501: {"model": ErrorResponse, "description": "systemctl not available"},
    },
    tags=["Power"],
    summary="Suspend or reboot the Bazzite host",
)
async def trigger_power_action(payload: PowerRequest) -> PowerResponse:
    systemctl = shutil.which("systemctl")
    if not systemctl:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="systemctl is not available on this host.",
        )

    try:
        rc, stdout, stderr = await _run_command([systemctl, payload.action], timeout=10.0)
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"systemctl {payload.action} timed out.",
        ) from exc

    if rc != 0:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=stderr or stdout or f"systemctl {payload.action} exited with code {rc}.",
        )

    return PowerResponse(
        ok=True,
        action=payload.action,
        message=f"Host {payload.action} initiated.",
    )


@app.post(
    "/api/v1/service/restart",
    response_model=ServiceRestartResponse,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        501: {"model": ErrorResponse, "description": "systemctl not available"},
    },
    tags=["Service"],
    summary="Restart the Remote Desktop API and tray services",
)
async def restart_service() -> ServiceRestartResponse:
    if not shutil.which("systemctl"):
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="systemctl is not available on this host.",
        )

    subprocess.Popen(
        [
            "/bin/sh",
            "-c",
            "sleep 0.4; systemctl --user restart bazzite-remote-api.service bazzite-remote-tray.service",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    return ServiceRestartResponse(ok=True, message="Restarting Remote Desktop service…")


# ---------------------------------------------------------------------------
# GitHub self-update endpoints (/api/v1/update/*)
# ---------------------------------------------------------------------------


@app.get(
    "/api/v1/update/status",
    response_model=UpdateStatusResponse,
    tags=["Updates"],
    summary="Get cached GitHub update status without making a network request",
)
async def get_update_status() -> UpdateStatusResponse:
    return UpdateStatusResponse(**_updater.get_status())


@app.post(
    "/api/v1/update/check",
    response_model=UpdateStatusResponse,
    tags=["Updates"],
    summary="Check the latest Remote Desktop version on GitHub",
)
async def check_for_updates() -> UpdateStatusResponse:
    data = await _updater.check_for_updates()
    return UpdateStatusResponse(**data)


@app.post(
    "/api/v1/update/download",
    response_model=UpdateStatusResponse,
    tags=["Updates"],
    summary="Download and stage the latest Remote Desktop update from GitHub",
)
async def download_update() -> UpdateStatusResponse:
    data = await _updater.download_and_stage_update()
    return UpdateStatusResponse(**data)


@app.get(
    "/api/v1/display/presets",
    response_model=DisplayPresetsResponse,
    tags=["Display"],
    summary="List available host display aspect-ratio presets",
)
async def get_display_presets() -> DisplayPresetsResponse:
    data = await asyncio.to_thread(_display.get_presets)
    return DisplayPresetsResponse(**data)


@app.post(
    "/api/v1/display/preset",
    response_model=DisplayPresetsResponse,
    responses={
        400: {"model": ErrorResponse, "description": "Unsupported preset"},
        500: {"model": ErrorResponse, "description": "Failed to change host display mode"},
    },
    tags=["Display"],
    summary="Apply a host display aspect-ratio preset or toggle auto-restore",
)
async def set_display_preset(payload: DisplayPresetRequest) -> DisplayPresetsResponse:
    try:
        if payload.preset is None:
            if payload.auto_restore is not None:
                data = await asyncio.to_thread(_display.set_auto_restore, payload.auto_restore)
            else:
                data = await asyncio.to_thread(_display.get_presets)
        else:
            data = await asyncio.to_thread(
                _display.apply_preset, payload.preset, payload.auto_restore
            )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc)
        ) from exc

    cur_w = data.get("current_width")
    cur_h = data.get("current_height")
    if isinstance(cur_w, int) and isinstance(cur_h, int) and cur_w > 0 and cur_h > 0:
        _portal.update_stream_size(cur_w, cur_h)

    return DisplayPresetsResponse(**data)


@app.post(
    "/api/v1/share/start",
    response_model=ScreenShareInfo,
    responses={
        500: {"model": ErrorResponse, "description": "Failed to authorize screen sharing"},
    },
    tags=["Share"],
    summary="Start a multi-viewer read-only screen share session",
)
async def start_screen_share(payload: StartScreenShareRequest) -> ScreenShareInfo:
    try:
        await asyncio.to_thread(_portal.ensure_session)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc

    async with _stream_lock:
        if not _share_state["active"] or not _share_state["token"]:
            _share_state["token"] = secrets.token_urlsafe(8)
        _share_state["active"] = True
        _share_state["mute_host_audio"] = bool(payload.mute_host_audio)

    ts_hostname, _ = await asyncio.to_thread(_read_tailscale_info)
    return _build_screen_share_info(ts_hostname)


@app.post(
    "/api/v1/share/stop",
    response_model=ScreenShareInfo,
    tags=["Share"],
    summary="Stop screen sharing and disconnect all view-only viewers",
)
async def stop_screen_share() -> ScreenShareInfo:
    async with _stream_lock:
        _share_state["active"] = False
        _share_state["token"] = None
        _share_state["mute_host_audio"] = False
        await _hub.kick_mode("watch", reason="Host stopped screen sharing.")
        sockets = list(_watch_sockets.values())
        _watch_sockets.clear()
        is_empty = not _hub.has_peers()

    for ws in sockets:
        try:
            await ws.close(code=1000)
        except Exception:
            pass

    if is_empty:
        await asyncio.to_thread(_audio.restore)
        await asyncio.to_thread(_display.restore_if_needed)
    else:
        _hub.broadcast_signal({"type": "viewers", "count": 0})

    ts_hostname, _ = await asyncio.to_thread(_read_tailscale_info)
    return _build_screen_share_info(ts_hostname)


@app.post(
    "/api/v1/audio/host-mute",
    response_model=AudioInfo,
    tags=["Audio"],
    summary="Mute or unmute host speakers while streaming audio to remote clients",
)
async def set_host_audio_mute(payload: HostAudioMuteRequest) -> AudioInfo:
    async with _stream_lock:
        has_peers = _hub.has_peers()
        if _share_state["active"]:
            _share_state["mute_host_audio"] = bool(payload.muted)

    if has_peers:
        monitor = await asyncio.to_thread(_audio.acquire, bool(payload.muted))
        _hub.switch_audio_device(monitor)
    elif payload.muted:
        await asyncio.to_thread(_audio.acquire, True)
    else:
        await asyncio.to_thread(_audio.restore)

    return AudioInfo(available=_audio.is_available(), host_muted=_audio.is_host_muted())


# ---------------------------------------------------------------------------
# Local Network (Tailscale-less) HTTPS/HTTP & Authentication Endpoints
# ---------------------------------------------------------------------------


@app.post(
    "/api/v1/lan/config",
    response_model=LanInfo,
    tags=["LAN"],
    summary="Enable or configure Local Network (LAN) HTTPS/HTTP listeners",
)
async def configure_lan(payload: LanConfigRequest, request: Request) -> LanInfo:
    _lan.update_config(
        enabled=payload.enabled,
        https_enabled=payload.https_enabled,
        prefer_lan_onboarding=payload.prefer_lan_onboarding,
    )
    await _lan.sync_servers(app)
    is_lan = bool(getattr(request.state, "is_lan", False))
    data = await asyncio.to_thread(_lan.get_info, include_secrets=not is_lan)
    return LanInfo(**data)


@app.post(
    "/api/v1/lan/pin/rotate",
    response_model=LanInfo,
    tags=["LAN"],
    summary="Rotate the 6-digit LAN access PIN and revoke existing LAN sessions",
)
async def rotate_lan_pin(request: Request) -> LanInfo:
    _lan.rotate_pin()
    is_lan = bool(getattr(request.state, "is_lan", False))
    data = await asyncio.to_thread(_lan.get_info, include_secrets=not is_lan)
    return LanInfo(**data)


@app.post(
    "/api/v1/lan/firewall",
    response_model=LanInfo,
    responses={
        403: {"model": ErrorResponse, "description": "Authorization cancelled or denied"},
        500: {"model": ErrorResponse, "description": "Failed to open firewall ports"},
        501: {"model": ErrorResponse, "description": "pkexec or firewall-cmd not available"},
        504: {"model": ErrorResponse, "description": "Timed out waiting for desktop prompt"},
    },
    tags=["LAN"],
    summary="Open TCP ports 8788 and 8789 on firewalld via Polkit prompt",
)
async def open_lan_firewall(request: Request) -> LanInfo:
    try:
        await _lan.open_firewall_async()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_501_NOT_IMPLEMENTED, detail=str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except TimeoutError as exc:
        raise HTTPException(status_code=status.HTTP_504_GATEWAY_TIMEOUT, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc)
        ) from exc

    is_lan = bool(getattr(request.state, "is_lan", False))
    data = await asyncio.to_thread(_lan.get_info, include_secrets=not is_lan)
    return LanInfo(**data)


@app.get(
    "/api/v1/lan/ca.crt",
    tags=["LAN"],
    summary="Download the Local Root CA certificate for trusting Local HTTPS",
)
async def download_lan_ca_cert():
    ca_path = _lan.get_ca_cert_path()
    if ca_path is None:
        try:
            await asyncio.to_thread(_lan.ensure_certificates)
            ca_path = _lan.get_ca_cert_path()
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Could not generate Local CA certificate: {exc}",
            ) from exc
    if ca_path is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Local CA certificate is not available.",
        )
    return FileResponse(
        ca_path,
        media_type="application/x-x509-ca-cert",
        filename="remote-desktop-ca.crt",
    )


@app.get(
    "/api/v1/lan/auth/status",
    response_model=LanAuthStatusResponse,
    tags=["LAN"],
    summary="Check whether the current origin requires LAN PIN/QR authentication",
)
async def get_lan_auth_status(request: Request) -> LanAuthStatusResponse:
    is_lan = bool(getattr(request.state, "is_lan", False))
    authenticated = bool(getattr(request.state, "lan_authenticated", not is_lan))
    lan_info = await asyncio.to_thread(_lan.get_info, include_secrets=False)
    return LanAuthStatusResponse(
        required=is_lan,
        authenticated=authenticated,
        hostname=socket.gethostname().split(".", 1)[0],
        https_url=lan_info["https_url"],
        http_url=lan_info["http_url"],
        ca_available=bool(lan_info["ca_available"]),
    )


def _set_lan_session_cookie(request: Request, response: Response) -> None:
    cookie_value = _lan.issue_session_cookie_value()
    response.set_cookie(
        key=LAN_COOKIE_NAME,
        value=cookie_value,
        max_age=LAN_COOKIE_MAX_AGE,
        httponly=True,
        samesite="lax",
        secure=(request.url.scheme == "https"),
        path="/",
    )


@app.post(
    "/api/v1/lan/auth/pin",
    response_model=LanAuthResponse,
    responses={
        401: {"model": ErrorResponse, "description": "Incorrect PIN"},
        429: {"model": ErrorResponse, "description": "Too many failed PIN attempts"},
    },
    tags=["LAN"],
    summary="Authenticate a local network device using the 6-digit PIN",
)
async def auth_lan_with_pin(
    payload: LanPinAuthRequest, request: Request, response: Response
) -> LanAuthResponse:
    client_ip = request.client.host if request.client else "unknown"
    try:
        ok = _lan.verify_pin(payload.pin, client_ip)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc)) from exc
    if not ok:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect 6-digit PIN. Check the Host tab on your PC.",
        )
    _set_lan_session_cookie(request, response)
    return LanAuthResponse(ok=True, message="Device unlocked for local network control.")


@app.post(
    "/api/v1/lan/auth/token",
    response_model=LanAuthResponse,
    responses={
        401: {"model": ErrorResponse, "description": "Invalid or rotated QR login token"},
    },
    tags=["LAN"],
    summary="Authenticate a local network device using a signed QR token",
)
async def auth_lan_with_token(
    payload: LanTokenAuthRequest, request: Request, response: Response
) -> LanAuthResponse:
    if not _lan.verify_qr_token(payload.token):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="QR login link is invalid or expired. Scan the current QR code or enter the PIN.",
        )
    _set_lan_session_cookie(request, response)
    return LanAuthResponse(ok=True, message="Device authenticated via QR code.")


@app.get(
    "/api/v1/share/public",
    response_model=PublicShareResponse,
    responses={
        403: {"model": ErrorResponse, "description": "Share link is invalid or inactive"},
    },
    tags=["Share"],
    summary="Get minimal public metadata for a valid view-only screen share token",
)
async def get_public_share_info(token: str = "") -> PublicShareResponse:
    active = bool(_share_state["active"])
    share_token = str(_share_state["token"] or "")
    if not active or not share_token or not secrets.compare_digest(token.strip(), share_token):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Screen share is not active or this link has expired.",
        )
    return PublicShareResponse(
        active=True,
        hostname=socket.gethostname().split(".", 1)[0],
        viewer_count=_hub.viewer_count(),
        mute_host_audio=bool(_share_state["mute_host_audio"]),
    )


# ---------------------------------------------------------------------------
# WebRTC Signaling & Input WebSocket (/api/v1/stream/ws)
# ---------------------------------------------------------------------------


@app.websocket("/api/v1/stream/ws")
async def stream_websocket(websocket: WebSocket) -> None:
    await websocket.accept()

    raw_mode = websocket.query_params.get("mode", "control").strip().lower()
    mode: PeerMode = "watch" if raw_mode == "watch" else "control"
    server_port = _scope_server_port(websocket.scope)

    # Security boundary: LAN control sessions require a valid session cookie.
    if server_port in (LAN_HTTPS_PORT, LAN_HTTP_PORT) and mode == "control":
        if not _lan.verify_session_cookie(websocket.cookies.get(LAN_COOKIE_NAME)):
            await _safe_ws_send(
                websocket,
                {
                    "type": "error",
                    "code": "lan_auth_required",
                    "message": "Local network authentication required.",
                },
            )
            await websocket.close(code=4401)
            return
    token = websocket.query_params.get("token", "")
    profile_id = websocket.query_params.get("profile", "standard")
    fps, bitrate_kbps, max_width, max_height = _profile_params(profile_id)
    mute_param = websocket.query_params.get("mute_host")
    loop = asyncio.get_running_loop()
    peer_id = f"{mode}-{secrets.token_hex(6)}"

    # Enforce view-only share token before attaching to host media.
    if mode == "watch":
        share_active = bool(_share_state["active"])
        share_token = str(_share_state["token"] or "")
        if not share_active or not share_token or not secrets.compare_digest(token, share_token):
            await _safe_ws_send(
                websocket,
                {
                    "type": "error",
                    "code": "share_expired",
                    "message": "Screen share is not active or this link has expired.",
                },
            )
            await websocket.close(code=1008)
            return

    def _send_signal(msg: dict[str, Any]) -> None:
        asyncio.run_coroutine_threadsafe(_safe_ws_send(websocket, msg), loop)

    def _handle_input(msg: dict[str, Any]) -> None:
        if mode == "control":
            _portal.dispatch_input(msg)

    joined = False
    error_code = "portal_error"
    try:
        await _safe_ws_send(websocket, {"type": "status", "message": "Requesting KDE screen sharing…"})
        primary_hint = await asyncio.to_thread(_display.get_primary_output_hint)
        portal_was_cached = _portal.get_status().state == "ready"
        pw_fd, node_id, width, height = await asyncio.to_thread(
            _portal.ensure_session, 90.0, primary_hint
        )
        await _safe_ws_send(
            websocket,
            {
                "type": "status",
                "message": (
                    f"Joining screen share ({width}×{height})…"
                    if mode == "watch"
                    else f"Starting {fps} FPS WebRTC stream ({width}×{height})…"
                ),
                "width": width,
                "height": height,
            },
        )

        if mute_param is not None:
            desired_mute_host = mute_param in ("1", "true", "yes")
        elif mode == "control":
            desired_mute_host = True
        else:
            desired_mute_host = bool(_share_state["mute_host_audio"])

        error_code = "capture_error"
        async with _stream_lock:
            if mode == "watch":
                if not _share_state["active"]:
                    await _safe_ws_send(
                        websocket,
                        {
                            "type": "error",
                            "code": "share_expired",
                            "message": "Host stopped screen sharing.",
                        },
                    )
                    await websocket.close(code=1000)
                    return
                _watch_sockets[peer_id] = websocket
            else:
                await _hub.kick_mode("control", reason="Replaced by another control session.")
                _portal.release_all_inputs()

            # Only re-route audio when starting the first peer, or when a control peer joins explicitly.
            audio_device: str | None
            if not _hub.has_peers() or mode == "control":
                audio_device = await asyncio.to_thread(_audio.acquire, desired_mute_host)
            else:
                audio_device = None

            try:
                await _hub.add_peer(
                    peer_id=peer_id,
                    mode=mode,
                    pipewire_fd=pw_fd,
                    node_id=node_id,
                    fps=fps,
                    bitrate_kbps=bitrate_kbps,
                    audio_device=audio_device,
                    on_signal=_send_signal,
                    on_input=_handle_input if mode == "control" else None,
                    source_width=width,
                    source_height=height,
                    max_width=max_width,
                    max_height=max_height,
                    crop_resolver=_display.get_primary_monitor_crop,
                    on_source_geometry=_portal.set_pointer_region,
                )
            except Exception as first_err:
                if not portal_was_cached:
                    raise
                # Self-heal stale PipeWire FD by re-opening portal session once transparently.
                logger.warning("Cached portal session failed (%s); refreshing session and retrying once.", first_err)
                await asyncio.to_thread(_portal.invalidate_session)
                pw_fd, node_id, width, height = await asyncio.to_thread(
                    _portal.ensure_session, 90.0, primary_hint
                )
                await _hub.add_peer(
                    peer_id=peer_id,
                    mode=mode,
                    pipewire_fd=pw_fd,
                    node_id=node_id,
                    fps=fps,
                    bitrate_kbps=bitrate_kbps,
                    audio_device=audio_device,
                    on_signal=_send_signal,
                    on_input=_handle_input if mode == "control" else None,
                    source_width=width,
                    source_height=height,
                    max_width=max_width,
                    max_height=max_height,
                    crop_resolver=_display.get_primary_monitor_crop,
                    on_source_geometry=_portal.set_pointer_region,
                )
            joined = True

        error_code = "webrtc_failed"

        _hub.broadcast_signal({"type": "viewers", "count": _hub.viewer_count()})

        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(msg, dict):
                continue

            msg_type = msg.get("type")
            if msg_type == "answer" and isinstance(msg.get("sdp"), str):
                await _hub.set_remote_answer(peer_id, msg["sdp"])
            elif msg_type == "ice" and isinstance(msg.get("candidate"), str):
                await _hub.add_ice_candidate(
                    peer_id, msg["candidate"], int(msg.get("sdpMLineIndex", 0))
                )
            elif mode == "control":
                # Security boundary: ignore profile/input/clipboard from view-only peers.
                if msg_type == "profile":
                    target_profile = str(msg.get("profile", "standard"))
                    new_fps, new_bitrate, new_max_w, new_max_h = _profile_params(target_profile)
                    dims = await _hub.update_profile(new_fps, new_bitrate, new_max_w, new_max_h)
                    await _safe_ws_send(
                        websocket,
                        {
                            "type": "profile_applied",
                            "profile": target_profile,
                            "fps": new_fps,
                            "width": dims[0] if dims else None,
                            "height": dims[1] if dims else None,
                        },
                    )
                elif msg_type == "input":
                    _portal.dispatch_input(msg)
                elif msg_type == "clipboard" and isinstance(msg.get("text"), str):
                    await _write_host_clipboard(msg["text"])
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.exception("WebRTC stream session error")
        await _safe_ws_send(websocket, {"type": "error", "code": error_code, "message": str(exc)})
    finally:
        if mode == "control":
            _portal.release_all_inputs()
        async with _stream_lock:
            _watch_sockets.pop(peer_id, None)
            is_empty = await _hub.remove_peer(peer_id) if joined else (not _hub.has_peers())
            viewer_cnt = _hub.viewer_count()
        if not is_empty and mode == "watch":
            _hub.broadcast_signal({"type": "viewers", "count": viewer_cnt})
        if is_empty:
            await asyncio.to_thread(_audio.restore)
            await asyncio.to_thread(_display.restore_if_needed)


async def _safe_ws_send(websocket: WebSocket, payload: dict[str, Any]) -> None:
    try:
        await websocket.send_json(payload)
    except Exception:
        pass


async def _write_host_clipboard(text: str) -> None:
    wl_copy = shutil.which("wl-copy")
    if not wl_copy:
        return
    try:
        proc = await asyncio.create_subprocess_exec(
            wl_copy,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )
        await asyncio.wait_for(proc.communicate(text.encode("utf-8")), timeout=2.0)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Static frontend bundle & SPA fallback (web/dist)
# ---------------------------------------------------------------------------

_WEB_DIST_DIR = _get_web_dist_dir()
_ASSETS_DIR = _WEB_DIST_DIR / "assets"
if _ASSETS_DIR.is_dir():
    app.mount("/assets", StaticFiles(directory=str(_ASSETS_DIR)), name="assets")


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_spa(full_path: str):
    if full_path.startswith("api/") or full_path == "api":
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={"detail": f"Unknown API endpoint: /{full_path}"},
        )

    dist_root = _get_web_dist_dir()
    if full_path:
        candidate = (dist_root / full_path).resolve()
        if candidate.is_relative_to(dist_root) and candidate.is_file():
            if candidate.suffix == ".webmanifest":
                return FileResponse(candidate, media_type="application/manifest+json")
            if candidate.name == "sw.js":
                return FileResponse(
                    candidate,
                    media_type="application/javascript",
                    headers={"Cache-Control": "no-cache"},
                )
            return FileResponse(candidate)

    index_file = dist_root / "index.html"
    if index_file.is_file():
        return FileResponse(index_file)

    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={
            "detail": (
                f"Frontend bundle not found at {dist_root}. "
                "Build web/ (npm run build) or re-run bootstrap.sh."
            )
        },
    )
