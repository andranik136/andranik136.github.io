"""Bazzite Remote Control Plane API (FastAPI + native KDE Portal + GStreamer WebRTC)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import pwd
import re
import shutil
import socket
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect, status
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from display import DisplayManager, DisplayPresetId
from portal import PortalSession
from webrtc_streamer import WebRTCPeerSession, detect_gst_encoder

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


class StreamProfile(BaseModel):
    id: Literal["performance", "standard", "quality"]
    label: str
    fps: int
    bitrate_kbps: int
    bitrate_mbps: int
    is_default: bool = False
    description: str


class StatusResponse(BaseModel):
    hostname: str
    online: bool
    gpu: GpuInfo
    portal: PortalInfo
    active_session: Literal["desktop", "gamemode", "unknown"]
    tailscale: TailscaleInfo
    default_profile: Literal["performance", "standard", "quality"] = "standard"
    profiles: list[StreamProfile]
    timestamp: str


class SetupStateResponse(BaseModel):
    tailscale_installed: bool
    tailscale_daemon_active: bool
    tailscale_connected: bool
    tailscale_https_ready: bool
    tailscale_dns: str | None = None
    portal_ready: bool
    needs_onboarding: bool


class SetupTailscaleResponse(BaseModel):
    auth_url: str | None = None
    connected: bool
    tailscale_https_ready: bool = False
    tailscale_dns: str | None = None
    needs_operator: bool = False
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


class ErrorResponse(BaseModel):
    detail: str


# ---------------------------------------------------------------------------
# Shared portal, display & active WebRTC session state
# ---------------------------------------------------------------------------

_portal = PortalSession(_get_portal_token_path())
_display = DisplayManager(_get_config_dir())
_active_stream: WebRTCPeerSession | None = None
_stream_lock = asyncio.Lock()


def _default_profiles() -> list[StreamProfile]:
    quality_fps = _display.get_max_refresh_rate()
    return [
        StreamProfile(
            id="performance",
            label="Performance",
            fps=30,
            bitrate_kbps=10000,
            bitrate_mbps=10,
            is_default=False,
            description="Low bandwidth and battery draw for cellular or everyday work.",
        ),
        StreamProfile(
            id="standard",
            label="Standard",
            fps=60,
            bitrate_kbps=25000,
            bitrate_mbps=25,
            is_default=True,
            description="Smooth 60 FPS balance of sharpness and responsiveness.",
        ),
        StreamProfile(
            id="quality",
            label="Quality",
            fps=quality_fps,
            bitrate_kbps=50000,
            bitrate_mbps=50,
            is_default=False,
            description="Up to 60+ FPS (matches display refresh rate) at maximum bitrate.",
        ),
    ]


def _profile_params(profile_id: str) -> tuple[int, int]:
    if profile_id in ("performance", "desktop"):
        return 30, 10000
    if profile_id == "quality":
        return _display.get_max_refresh_rate(), 50000
    return 60, 25000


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

_ts_cache: dict[str, Any] = {"timestamp": 0.0, "hostname": None, "ipv4": None}
_TAILSCALE_AUTH_URL_RE = re.compile(r"https://login\.tailscale\.com/\S+")
_GENERIC_AUTH_URL_RE = re.compile(r"https://[^\s]+(?:auth|login|register)[^\s]*", re.IGNORECASE)


def _extract_auth_url(text: str) -> str | None:
    match = _TAILSCALE_AUTH_URL_RE.search(text)
    if match:
        return match.group(0).rstrip(".,;)")
    fallback = _GENERIC_AUTH_URL_RE.search(text)
    if fallback:
        return fallback.group(0).rstrip(".,;)")
    return None


def _invalidate_tailscale_cache(dns_name: str | None, ipv4: str | None) -> None:
    _ts_cache["timestamp"] = time.monotonic()
    _ts_cache["hostname"] = dns_name
    _ts_cache["ipv4"] = ipv4


def _read_tailscale_info() -> tuple[str | None, str | None]:
    env_host = os.getenv("TAILSCALE_HOSTNAME", "").strip().rstrip(".") or None
    env_ip = os.getenv("TAILSCALE_IPV4", "").strip() or None
    if env_host and env_ip:
        return env_host, env_ip

    now_mono = time.monotonic()
    if (now_mono - _ts_cache["timestamp"]) < TAILSCALE_CACHE_TTL_SECONDS:
        return (
            env_host or _ts_cache["hostname"],
            env_ip or _ts_cache["ipv4"],
        )

    detected_host: str | None = None
    detected_ip: str | None = None
    if shutil.which("tailscale"):
        try:
            raw = subprocess.check_output(
                ["tailscale", "status", "--json"],
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=0.5,
            )
            data = json.loads(raw)
            self_node = data.get("Self") or {}
            dns_name = (self_node.get("DNSName") or "").strip().rstrip(".")
            if dns_name:
                detected_host = dns_name
            for ip in self_node.get("TailscaleIPs") or []:
                if isinstance(ip, str) and "." in ip:
                    detected_ip = ip
                    break
        except Exception:
            pass

    _ts_cache["timestamp"] = now_mono
    _ts_cache["hostname"] = detected_host
    _ts_cache["ipv4"] = detected_ip
    return (env_host or detected_host, env_ip or detected_ip)


def _is_tailscale_daemon_active() -> bool:
    if not shutil.which("tailscale"):
        return False
    try:
        res = subprocess.run(
            ["systemctl", "is-active", "--quiet", "tailscaled.service"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=1.0,
            check=False,
        )
        if res.returncode == 0:
            return True
    except Exception:
        pass
    try:
        res = subprocess.run(
            ["tailscale", "status", "--json"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=1.0,
            check=False,
        )
        return res.returncode == 0
    except Exception:
        return False


def _detect_tailscale_state() -> tuple[bool, str | None, str | None]:
    if not shutil.which("tailscale"):
        return False, None, None
    try:
        raw = subprocess.check_output(
            ["tailscale", "status", "--json"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=1.0,
        )
        data = json.loads(raw)
        connected = data.get("BackendState") == "Running"
        self_node = data.get("Self") or {}
        dns_name = (self_node.get("DNSName") or "").strip().rstrip(".") or None
        ipv4: str | None = None
        for ip in self_node.get("TailscaleIPs") or []:
            if isinstance(ip, str) and "." in ip:
                ipv4 = ip
                break
        return connected, dns_name, ipv4
    except Exception:
        return False, None, None


def _check_tailscale_https_ready() -> bool:
    if not shutil.which("tailscale"):
        return False
    try:
        raw = subprocess.check_output(
            ["tailscale", "serve", "status", "--json"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=1.0,
        )
        data = json.loads(raw)
        if not isinstance(data, dict) or not data:
            return False
        web_map = data.get("Web") or {}
        if not isinstance(web_map, dict):
            return False
        for host_port, entry in web_map.items():
            if not isinstance(host_port, str) or not host_port.endswith(":443"):
                continue
            handlers = (entry or {}).get("Handlers") or {}
            root_proxy = str(((handlers.get("/") or {}).get("Proxy")) or "")
            if f":{API_PORT}" in root_proxy:
                return True
        return False
    except Exception:
        return False


class _TailscaleActionRequired(Exception):
    def __init__(self, auth_url: str | None, message: str) -> None:
        super().__init__(message)
        self.auth_url = auth_url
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
    lowered = combined.lower()
    maybe_url = _extract_auth_url(combined)

    if "serve is not enabled" in lowered or (timed_out and maybe_url):
        raise _TailscaleActionRequired(
            auth_url=maybe_url,
            message="Enable Tailscale Serve once in your browser, then Bazzite Remote will bind HTTPS automatically.",
        )
    if "access denied" in lowered or "operator" in lowered:
        raise PermissionError("Tailscale requires operator permission to configure HTTPS routes.")
    if timed_out:
        raise _TailscaleActionRequired(
            auth_url=None,
            message="Timed out configuring Tailscale Serve. Ensure HTTPS / Serve is enabled in your Tailscale admin console and retry.",
        )
    if rc_s != 0:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=combined or "Failed to configure tailscale serve route for /.",
        )

    return _check_tailscale_https_ready()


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

app = FastAPI(
    title="Bazzite Remote Control Plane API",
    version="2.0.0",
    description=(
        "Self-contained Bazzite Remote API backed by KDE RemoteDesktop/ScreenCast "
        "portals, PipeWire, and GStreamer hardware-encoded WebRTC."
    ),
)


@app.on_event("shutdown")
async def _shutdown_cleanup() -> None:
    global _active_stream
    if _active_stream is not None:
        await _active_stream.stop()
        _active_stream = None
    _portal.close()


@app.get(
    "/api/v1/status",
    response_model=StatusResponse,
    tags=["Status"],
    summary="Get host, GPU encoder, KDE portal, session, and stream profile status",
)
async def get_status() -> StatusResponse:
    ts_hostname, ts_ipv4 = await asyncio.to_thread(_read_tailscale_info)
    portal_status = _portal.get_status()

    web_url = f"https://{ts_hostname}" if ts_hostname else None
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
        active_session=_detect_active_session(),
        tailscale=TailscaleInfo(
            hostname=ts_hostname,
            ipv4=ts_ipv4,
            web_url=web_url,
        ),
        default_profile="standard",
        profiles=_default_profiles(),
        timestamp=_iso_utc(datetime.now(timezone.utc)),
    )


@app.get(
    "/api/v1/setup/state",
    response_model=SetupStateResponse,
    tags=["Setup"],
    summary="Get first-launch onboarding checklist state",
)
async def get_setup_state() -> SetupStateResponse:
    ts_installed = shutil.which("tailscale") is not None
    ts_daemon_active, ts_state, https_ready = await asyncio.gather(
        asyncio.to_thread(_is_tailscale_daemon_active),
        asyncio.to_thread(_detect_tailscale_state),
        asyncio.to_thread(_check_tailscale_https_ready),
    )
    ts_connected, ts_dns, _ = ts_state
    portal_status = _portal.get_status()
    portal_ready = portal_status.has_restore_token or portal_status.state == "ready"
    needs_onboarding = not (ts_connected and https_ready)

    return SetupStateResponse(
        tailscale_installed=ts_installed,
        tailscale_daemon_active=ts_daemon_active,
        tailscale_connected=ts_connected,
        tailscale_https_ready=https_ready,
        tailscale_dns=ts_dns,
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
            detail="tailscale CLI is not installed or not in PATH on this host.",
        )

    daemon_active = await asyncio.to_thread(_is_tailscale_daemon_active)
    if not daemon_active:
        return SetupTailscaleResponse(
            auth_url=None,
            connected=False,
            tailscale_https_ready=False,
            tailscale_dns=None,
            needs_operator=True,
            message=(
                "Tailscale isn't active on this PC yet. Click 'Start Tailscale & Sign In' "
                "to start the background service and authorize your account."
            ),
        )

    connected, dns_name, ipv4 = await asyncio.to_thread(_detect_tailscale_state)
    auth_url: str | None = None

    if not connected:
        rc, stdout, stderr, _ = await _run_command_capture_partial(
            [tailscale, "up", "--timeout=10s"],
            timeout=12.0,
        )
        combined = "\n".join(part for part in (stdout, stderr) if part)
        auth_url = _extract_auth_url(combined)
        connected, dns_name, ipv4 = await asyncio.to_thread(_detect_tailscale_state)

        if not connected and not auth_url and rc != 0:
            lowered = combined.lower()
            if (
                "failed to connect to local tailscaled" in lowered
                or "not running" in lowered
                or "access denied" in lowered
                or "operator" in lowered
            ):
                return SetupTailscaleResponse(
                    auth_url=None,
                    connected=False,
                    tailscale_https_ready=False,
                    tailscale_dns=dns_name,
                    needs_operator=True,
                    message=(
                        "Tailscale isn't active on this PC yet. Click 'Start Tailscale & Sign In' "
                        "to start the background service and authorize your account."
                    ),
                )
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=combined or "Failed to bring Tailscale up.",
            )

    if not connected:
        return SetupTailscaleResponse(
            auth_url=auth_url,
            connected=False,
            tailscale_https_ready=False,
            tailscale_dns=dns_name,
            needs_operator=False,
            message="Sign in or create a free Tailscale account in your browser to link this PC.",
        )

    try:
        https_ready = await _configure_tailscale_serve(dns_name, ipv4)
    except PermissionError as exc:
        return SetupTailscaleResponse(
            auth_url=None,
            connected=True,
            tailscale_https_ready=False,
            tailscale_dns=dns_name,
            needs_operator=True,
            message=f"{exc} Click 'Grant Tailscale Permission' to approve via your desktop password prompt.",
        )
    except _TailscaleActionRequired as exc:
        return SetupTailscaleResponse(
            auth_url=exc.auth_url,
            connected=True,
            tailscale_https_ready=False,
            tailscale_dns=dns_name,
            needs_operator=False,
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
    summary="Grant Tailscale operator permission via native Polkit prompt",
)
async def grant_tailscale_operator() -> SetupTailscaleOperatorResponse:
    pkexec = shutil.which("pkexec")
    tailscale = shutil.which("tailscale")
    if not pkexec or not tailscale:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="pkexec or tailscale CLI is not available on this host.",
        )

    username = pwd.getpwuid(os.getuid()).pw_name
    try:
        rc, stdout, stderr = await _run_command(
            [
                pkexec,
                "/bin/sh",
                "-c",
                "systemctl enable --now tailscaled.service >/dev/null 2>&1 || true; "
                "for _ in 1 2 3 4 5 6 7 8 9 10; do [ -S /run/tailscale/tailscaled.sock ] && break; sleep 0.5; done; "
                '"$1" set --operator="$2"',
                "remote-desktop-ts-setup",
                tailscale,
                username,
            ],
            timeout=60.0,
        )
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="Timed out waiting for the desktop authorization prompt.",
        ) from exc

    if rc in (126, 127):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Authorization was cancelled or denied in the system prompt.",
        )

    if rc != 0:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=stderr or stdout or f"pkexec tailscale set exited with code {rc}.",
        )

    return SetupTailscaleOperatorResponse(
        ok=True,
        operator=username,
        message=f"Started Tailscale and granted operator permission to {username}.",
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


# ---------------------------------------------------------------------------
# WebRTC Signaling & Input WebSocket (/api/v1/stream/ws)
# ---------------------------------------------------------------------------


@app.websocket("/api/v1/stream/ws")
async def stream_websocket(websocket: WebSocket) -> None:
    global _active_stream
    await websocket.accept()

    profile_id = websocket.query_params.get("profile", "standard")
    fps, bitrate_kbps = _profile_params(profile_id)
    loop = asyncio.get_running_loop()

    def _send_signal(msg: dict[str, Any]) -> None:
        asyncio.run_coroutine_threadsafe(_safe_ws_send(websocket, msg), loop)

    def _handle_input(msg: dict[str, Any]) -> None:
        _portal.dispatch_input(msg)

    session: WebRTCPeerSession | None = None
    try:
        await _safe_ws_send(websocket, {"type": "status", "message": "Requesting KDE screen sharing…"})
        pw_fd, node_id, width, height = await asyncio.to_thread(_portal.ensure_session)
        await _safe_ws_send(
            websocket,
            {
                "type": "status",
                "message": f"Starting {fps} FPS WebRTC stream ({width}×{height})…",
                "width": width,
                "height": height,
            },
        )

        async with _stream_lock:
            if _active_stream is not None:
                await _active_stream.stop()
                _active_stream = None

            session = WebRTCPeerSession(
                pipewire_fd=pw_fd,
                node_id=node_id,
                fps=fps,
                bitrate_kbps=bitrate_kbps,
                on_signal=_send_signal,
                on_input=_handle_input,
                on_resize=_portal.update_stream_size,
            )
            await session.start()
            _active_stream = session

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
                await session.set_remote_answer(msg["sdp"])
            elif msg_type == "ice" and isinstance(msg.get("candidate"), str):
                await session.add_ice_candidate(msg["candidate"], int(msg.get("sdpMLineIndex", 0)))
            elif msg_type == "profile":
                new_fps, new_bitrate = _profile_params(str(msg.get("profile", "standard")))
                session.update_profile(new_fps, new_bitrate)
            elif msg_type == "input":
                _portal.dispatch_input(msg)
            elif msg_type == "clipboard" and isinstance(msg.get("text"), str):
                await _write_host_clipboard(msg["text"])
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.exception("WebRTC stream session error")
        await _safe_ws_send(websocket, {"type": "error", "message": str(exc)})
    finally:
        if session is not None:
            async with _stream_lock:
                await session.stop()
                if _active_stream is session:
                    _active_stream = None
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
