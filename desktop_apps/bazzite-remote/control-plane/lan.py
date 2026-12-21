"""Local Network (Tailscale-less) manager: LAN/mDNS detection, Local Root CA & HTTPS, PIN/QR auth, and secondary Uvicorn listeners."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import ipaddress
import json
import logging
import os
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import uvicorn

logger = logging.getLogger("bazzite_remote.lan")

API_PORT = 8787
LAN_HTTPS_PORT = 8788
LAN_HTTP_PORT = 8789
LAN_COOKIE_NAME = "br_lan_session"
LAN_COOKIE_MAX_AGE = 30 * 24 * 3600

_PIN_MAX_FAILURES = 5
_PIN_WINDOW_SECONDS = 60.0
_SERVER_CERT_DAYS = 730  # <= 825 days for iOS / macOS compatibility
_SERVER_CERT_RENEW_THRESHOLD_DAYS = 30
_CA_CERT_DAYS = 3650
_NET_CACHE_TTL_SECONDS = 15.0

_EXCLUDED_IFACE_PREFIXES = (
    "lo",
    "tailscale",
    "docker",
    "podman",
    "virbr",
    "veth",
    "br-",
    "tun",
    "tap",
    "cni",
    "flannel",
)
_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")


def _generate_pin() -> str:
    return f"{secrets.randbelow(900000) + 100000}"


def _atomic_write(path: Path, data: bytes, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f".{path.name}.tmp.{os.getpid()}.{secrets.token_hex(4)}")
    fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp_path, mode)
        os.replace(tmp_path, path)
        os.chmod(path, mode)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def _parse_port_specs(raw: str, target_port: int, proto: str = "tcp") -> bool:
    suffix = f"/{proto}"
    for token in raw.split():
        token = token.strip().lower()
        if not token.endswith(suffix):
            continue
        port_part = token[: -len(suffix)]
        if "-" in port_part:
            lo_s, hi_s = port_part.split("-", 1)
            try:
                if int(lo_s) <= target_port <= int(hi_s):
                    return True
            except ValueError:
                continue
        else:
            try:
                if int(port_part) == target_port:
                    return True
            except ValueError:
                continue
    return False


def detect_lan_ipv4s() -> tuple[str | None, list[str]]:
    """Return (primary_lan_ipv4, all_lan_ipv4s) excluding loopback, Tailscale, and virtual bridges."""
    ips: list[str] = []
    seen: set[str] = set()

    ip_bin = shutil.which("ip")
    if ip_bin:
        try:
            out = subprocess.check_output(
                [ip_bin, "-4", "-o", "addr", "show", "scope", "global"],
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=1.5,
            )
            for line in out.splitlines():
                parts = line.split()
                if len(parts) < 4:
                    continue
                iface = parts[1]
                if any(iface.startswith(prefix) for prefix in _EXCLUDED_IFACE_PREFIXES):
                    continue
                cidr = parts[3]
                addr_str = cidr.split("/", 1)[0]
                try:
                    addr = ipaddress.IPv4Address(addr_str)
                except ValueError:
                    continue
                if addr.is_loopback or addr.is_link_local or addr in _CGNAT_NET:
                    continue
                if addr_str not in seen:
                    seen.add(addr_str)
                    ips.append(addr_str)
        except Exception:
            pass

    if not ips:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                sock.connect(("192.0.2.1", 80))
                candidate = sock.getsockname()[0]
                addr = ipaddress.IPv4Address(candidate)
                if not addr.is_loopback and not addr.is_link_local and addr not in _CGNAT_NET:
                    ips.append(candidate)
        except Exception:
            pass

    return (ips[0] if ips else None), ips


def detect_mdns_hostname() -> str | None:
    """Return `<short-hostname>.local` if mDNS (Avahi) is active/resolving on this host."""
    short = socket.gethostname().strip().split(".", 1)[0].lower()
    if not short or not re.match(r"^[a-z0-9-]+$", short):
        return None
    mdns = f"{short}.local"

    systemctl = shutil.which("systemctl")
    if systemctl:
        try:
            res = subprocess.run(
                [systemctl, "is-active", "--quiet", "avahi-daemon.service"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=1.0,
                check=False,
            )
            if res.returncode == 0:
                return mdns
        except Exception:
            pass

    avahi_resolve = shutil.which("avahi-resolve")
    if avahi_resolve:
        try:
            res = subprocess.run(
                [avahi_resolve, "-4", "-n", mdns],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=1.5,
                check=False,
            )
            if res.returncode == 0 and mdns in res.stdout.lower():
                return mdns
        except Exception:
            pass

    return None


def _run_openssl(args: list[str]) -> str:
    openssl = shutil.which("openssl") or "/usr/bin/openssl"
    res = subprocess.run(
        [openssl, *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=15.0,
        check=False,
    )
    if res.returncode != 0:
        raise RuntimeError(f"openssl failed: {res.stderr.strip() or res.stdout.strip()}")
    return res.stdout.strip()


def _cert_expires_within(cert_path: Path, days: int) -> bool:
    if not cert_path.is_file():
        return True
    try:
        out = _run_openssl(["x509", "-in", str(cert_path), "-noout", "-enddate"])
        # Format: notAfter=Dec 19 16:40:00 2028 GMT
        raw = out.split("=", 1)[1].strip()
        expiry = datetime.strptime(raw, "%b %d %H:%M:%S %Y %Z").replace(tzinfo=timezone.utc)
        return expiry <= datetime.now(timezone.utc) + timedelta(days=days)
    except Exception:
        return True


def _get_cert_fingerprint_sha256(cert_path: Path) -> str | None:
    if not cert_path.is_file():
        return None
    try:
        out = _run_openssl(["x509", "-in", str(cert_path), "-noout", "-fingerprint", "-sha256"])
        if "=" in out:
            return out.split("=", 1)[1].strip()
        return out or None
    except Exception:
        return None


class LanManager:
    """Manages local network configuration, Root CA + server TLS certs, PIN/QR auth, and listeners."""

    def __init__(self, config_dir: Path) -> None:
        self._config_dir = config_dir
        self._config_path = config_dir / "lan.json"
        self._tls_dir = config_dir / "tls"
        self._ca_key = self._tls_dir / "ca.key"
        self._ca_cert = self._tls_dir / "ca.crt"
        self._server_key = self._tls_dir / "server.key"
        self._server_cert = self._tls_dir / "server.crt"
        self._server_meta = self._tls_dir / "server_meta.json"

        self._state_lock = threading.Lock()
        self._server_lock = asyncio.Lock()
        self._state = self._load_or_init_state()

        self._failed_pins: dict[str, list[float]] = {}
        self._net_cache_ts = 0.0
        self._cached_primary_ip: str | None = None
        self._cached_ips: list[str] = []
        self._cached_mdns: str | None = None
        self._cached_fingerprint: str | None = None

        self._https_server: uvicorn.Server | None = None
        self._https_task: asyncio.Task[None] | None = None
        self._http_server: uvicorn.Server | None = None
        self._http_task: asyncio.Task[None] | None = None
        self._last_error: str | None = None

    # ------------------------------------------------------------------
    # Persistent config (chmod 600)
    # ------------------------------------------------------------------

    def _load_or_init_state(self) -> dict[str, Any]:
        default: dict[str, Any] = {
            "enabled": False,
            "https_enabled": True,
            "pin": _generate_pin(),
            "session_secret": secrets.token_hex(32),
            "prefer_lan_onboarding": False,
        }
        if self._config_path.is_file():
            try:
                loaded = json.loads(self._config_path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    merged = dict(default)
                    merged["enabled"] = bool(loaded.get("enabled", False))
                    merged["https_enabled"] = bool(loaded.get("https_enabled", True))
                    pin = str(loaded.get("pin") or "").strip()
                    merged["pin"] = pin if re.match(r"^\d{6}$", pin) else default["pin"]
                    sec = str(loaded.get("session_secret") or "").strip()
                    merged["session_secret"] = sec if len(sec) >= 32 else default["session_secret"]
                    merged["prefer_lan_onboarding"] = bool(loaded.get("prefer_lan_onboarding", False))
                    if merged != loaded:
                        self._save_state_unlocked(merged)
                    return merged
            except Exception as exc:
                logger.warning("Could not read %s (%s); regenerating defaults.", self._config_path, exc)

        self._save_state_unlocked(default)
        return default

    def _save_state_unlocked(self, state: dict[str, Any]) -> None:
        self._config_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(self._config_dir, 0o700)
        payload = (json.dumps(state, indent=2) + "\n").encode("utf-8")
        _atomic_write(self._config_path, payload, mode=0o600)

    def is_enabled(self) -> bool:
        with self._state_lock:
            return bool(self._state["enabled"])

    def is_https_enabled(self) -> bool:
        with self._state_lock:
            return bool(self._state["enabled"] and self._state["https_enabled"])

    def is_https_active(self) -> bool:
        return bool(self._https_server is not None and self._https_server.started)

    def is_http_active(self) -> bool:
        return bool(self._http_server is not None and self._http_server.started)

    def get_ca_cert_path(self) -> Path | None:
        return self._ca_cert if self._ca_cert.is_file() else None

    def update_config(
        self,
        *,
        enabled: bool | None = None,
        https_enabled: bool | None = None,
        prefer_lan_onboarding: bool | None = None,
    ) -> dict[str, Any]:
        with self._state_lock:
            if enabled is not None:
                self._state["enabled"] = bool(enabled)
            if https_enabled is not None:
                self._state["https_enabled"] = bool(https_enabled)
            if prefer_lan_onboarding is not None:
                self._state["prefer_lan_onboarding"] = bool(prefer_lan_onboarding)
            self._save_state_unlocked(self._state)
            return dict(self._state)

    def rotate_pin(self) -> str:
        with self._state_lock:
            new_pin = _generate_pin()
            self._state["pin"] = new_pin
            self._state["session_secret"] = secrets.token_hex(32)
            self._failed_pins.clear()
            self._save_state_unlocked(self._state)
            return new_pin

    # ------------------------------------------------------------------
    # Network & mDNS detection (cached)
    # ------------------------------------------------------------------

    def _get_network_info(self, force: bool = False) -> tuple[str | None, list[str], str | None]:
        now = time.monotonic()
        if not force and (now - self._net_cache_ts) < _NET_CACHE_TTL_SECONDS:
            return self._cached_primary_ip, list(self._cached_ips), self._cached_mdns

        primary, ips = detect_lan_ipv4s()
        mdns = detect_mdns_hostname()
        self._cached_primary_ip = primary
        self._cached_ips = ips
        self._cached_mdns = mdns
        self._net_cache_ts = now
        return primary, list(ips), mdns

    # ------------------------------------------------------------------
    # Local Root CA & Server Certificate (OpenSSL ECDSA prime256v1)
    # ------------------------------------------------------------------

    def ensure_certificates(self) -> tuple[Path, Path]:
        """Ensure persistent Root CA and LAN-SAN server certificate exist and are fresh."""
        self._tls_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(self._tls_dir, 0o700)

        short_host = socket.gethostname().strip().split(".", 1)[0] or "bazzite-host"
        _, ips, mdns_host = self._get_network_info(force=True)
        san_ips = sorted(set(["127.0.0.1", *ips]))
        san_dns = sorted(
            {
                d
                for d in ("localhost", short_host, mdns_host or f"{short_host.lower()}.local")
                if d
            }
        )

        # 1. Persistent Local Root CA (10 years)
        need_ca = (
            not self._ca_key.is_file()
            or not self._ca_cert.is_file()
            or _cert_expires_within(self._ca_cert, 30)
        )
        ca_regenerated = False
        if need_ca:
            logger.info("Generating Local Root CA certificate in %s", self._tls_dir)
            with tempfile.TemporaryDirectory() as td:
                tmp_key = Path(td) / "ca.key"
                tmp_cert = Path(td) / "ca.crt"
                ca_cfg = Path(td) / "ca.cnf"
                ca_cfg.write_text(
                    "[req]\n"
                    "distinguished_name = dn\n"
                    "x509_extensions = v3_ca\n"
                    "prompt = no\n"
                    "[dn]\n"
                    f"CN = Remote Desktop Local CA ({short_host})\n"
                    "O = Remote Desktop Local\n"
                    "[v3_ca]\n"
                    "basicConstraints = critical,CA:TRUE\n"
                    "keyUsage = critical,digitalSignature,cRLSign,keyCertSign\n"
                    "subjectKeyIdentifier = hash\n"
                    "authorityKeyIdentifier = keyid:always,issuer\n",
                    encoding="utf-8",
                )
                _run_openssl(
                    [
                        "req",
                        "-x509",
                        "-newkey",
                        "ec",
                        "-pkeyopt",
                        "ec_paramgen_curve:prime256v1",
                        "-nodes",
                        "-sha256",
                        "-days",
                        str(_CA_CERT_DAYS),
                        "-config",
                        str(ca_cfg),
                        "-keyout",
                        str(tmp_key),
                        "-out",
                        str(tmp_cert),
                    ]
                )
                _atomic_write(self._ca_key, tmp_key.read_bytes(), mode=0o600)
                _atomic_write(self._ca_cert, tmp_cert.read_bytes(), mode=0o644)
            ca_regenerated = True
            self._cached_fingerprint = _get_cert_fingerprint_sha256(self._ca_cert)

        # 2. Server leaf certificate signed by Local Root CA (<= 730 days, auto-reissued on IP changes)
        desired_meta = {"ips": san_ips, "dns": san_dns}
        meta_matches = False
        if not ca_regenerated and self._server_meta.is_file():
            try:
                existing_meta = json.loads(self._server_meta.read_text(encoding="utf-8"))
                meta_matches = existing_meta == desired_meta
            except Exception:
                meta_matches = False

        need_server = (
            ca_regenerated
            or not meta_matches
            or not self._server_key.is_file()
            or not self._server_cert.is_file()
            or _cert_expires_within(self._server_cert, _SERVER_CERT_RENEW_THRESHOLD_DAYS)
        )
        if need_server:
            logger.info(
                "Generating Local HTTPS server certificate (DNS=%s, IP=%s)",
                ", ".join(san_dns),
                ", ".join(san_ips),
            )
            alt_names = [f"DNS:{d}" for d in san_dns] + [f"IP:{ip}" for ip in san_ips]
            with tempfile.TemporaryDirectory() as td:
                tmp_key = Path(td) / "server.key"
                tmp_csr = Path(td) / "server.csr"
                tmp_cert = Path(td) / "server.crt"
                ext_cfg = Path(td) / "ext.cnf"
                ext_cfg.write_text(
                    "basicConstraints = CA:FALSE\n"
                    "keyUsage = critical,digitalSignature,keyEncipherment\n"
                    "extendedKeyUsage = serverAuth\n"
                    "subjectKeyIdentifier = hash\n"
                    "authorityKeyIdentifier = keyid,issuer\n"
                    f"subjectAltName = {','.join(alt_names)}\n",
                    encoding="utf-8",
                )
                _run_openssl(
                    [
                        "req",
                        "-new",
                        "-newkey",
                        "ec",
                        "-pkeyopt",
                        "ec_paramgen_curve:prime256v1",
                        "-nodes",
                        "-sha256",
                        "-subj",
                        f"/CN={short_host}",
                        "-keyout",
                        str(tmp_key),
                        "-out",
                        str(tmp_csr),
                    ]
                )
                _run_openssl(
                    [
                        "x509",
                        "-req",
                        "-in",
                        str(tmp_csr),
                        "-CA",
                        str(self._ca_cert),
                        "-CAkey",
                        str(self._ca_key),
                        "-CAcreateserial",
                        "-CAserial",
                        str(Path(td) / "ca.srl"),
                        "-out",
                        str(tmp_cert),
                        "-days",
                        str(_SERVER_CERT_DAYS),
                        "-sha256",
                        "-extfile",
                        str(ext_cfg),
                    ]
                )
                _atomic_write(self._server_key, tmp_key.read_bytes(), mode=0o600)
                _atomic_write(self._server_cert, tmp_cert.read_bytes(), mode=0o644)
                _atomic_write(
                    self._server_meta,
                    (json.dumps(desired_meta, indent=2) + "\n").encode("utf-8"),
                    mode=0o644,
                )

        if self._cached_fingerprint is None:
            self._cached_fingerprint = _get_cert_fingerprint_sha256(self._ca_cert)

        return self._server_cert, self._server_key

    # ------------------------------------------------------------------
    # Authentication (QR HMAC token, rate-limited PIN, HMAC session cookie)
    # ------------------------------------------------------------------

    def create_qr_token(self) -> str:
        with self._state_lock:
            secret = self._state["session_secret"].encode("utf-8")
            pin = self._state["pin"]
        digest = hmac.new(secret, f"qr-login:{pin}".encode("utf-8"), hashlib.sha256).hexdigest()
        return digest[:32]

    def verify_qr_token(self, token: str | None) -> bool:
        if not token:
            return False
        expected = self.create_qr_token()
        return secrets.compare_digest(token.strip(), expected)

    def verify_pin(self, pin: str, client_ip: str = "unknown") -> bool:
        now = time.monotonic()
        with self._state_lock:
            recent = [t for t in self._failed_pins.get(client_ip, []) if (now - t) < _PIN_WINDOW_SECONDS]
            if len(recent) >= _PIN_MAX_FAILURES:
                self._failed_pins[client_ip] = recent
                raise PermissionError("Too many failed PIN attempts. Please wait a minute and retry.")
            expected = self._state["pin"]
            matched = secrets.compare_digest(pin.strip(), expected)
            if matched:
                self._failed_pins.pop(client_ip, None)
                return True
            recent.append(now)
            self._failed_pins[client_ip] = recent
            return False

    def issue_session_cookie_value(self) -> str:
        with self._state_lock:
            secret = self._state["session_secret"].encode("utf-8")
        nonce = secrets.token_hex(16)
        sig = hmac.new(secret, f"session:{nonce}".encode("utf-8"), hashlib.sha256).hexdigest()
        return f"{nonce}.{sig}"

    def verify_session_cookie(self, value: str | None) -> bool:
        if not value or "." not in value:
            return False
        nonce, provided_sig = value.split(".", 1)
        if not nonce or not provided_sig:
            return False
        with self._state_lock:
            secret = self._state["session_secret"].encode("utf-8")
        expected_sig = hmac.new(secret, f"session:{nonce}".encode("utf-8"), hashlib.sha256).hexdigest()
        return secrets.compare_digest(provided_sig, expected_sig)

    # ------------------------------------------------------------------
    # Firewall status & Polkit helper
    # ------------------------------------------------------------------

    def check_firewall(self) -> tuple[bool, bool]:
        """Return (firewall_open, firewall_needs_action) for ports 8788/tcp and 8789/tcp."""
        fw_cmd = shutil.which("firewall-cmd")
        ufw_cmd = shutil.which("ufw")
        systemctl = shutil.which("systemctl")

        # 1. Fedora / Bazzite firewalld
        if fw_cmd:
            fw_active = True
            if systemctl:
                try:
                    res = subprocess.run(
                        [systemctl, "is-active", "--quiet", "firewalld.service"],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=1.0,
                        check=False,
                    )
                    fw_active = res.returncode == 0
                except Exception:
                    fw_active = False
            if fw_active:
                try:
                    res = subprocess.run(
                        [fw_cmd, "--list-ports"],
                        stdout=subprocess.PIPE,
                        stderr=subprocess.DEVNULL,
                        text=True,
                        timeout=1.5,
                        check=False,
                    )
                    if res.returncode != 0:
                        return False, True
                    ports_out = res.stdout.strip()
                    has_https = _parse_port_specs(ports_out, LAN_HTTPS_PORT, "tcp")
                    has_http = _parse_port_specs(ports_out, LAN_HTTP_PORT, "tcp")
                    return (True, False) if (has_https and has_http) else (False, True)
                except Exception:
                    return False, True

        # 2. Ubuntu / Debian / Mint ufw fallback
        if ufw_cmd:
            try:
                res = subprocess.run(
                    [ufw_cmd, "status"],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    text=True,
                    timeout=1.5,
                    check=False,
                )
                out = res.stdout.lower()
                if res.returncode == 0 and "status: active" in out:
                    has_https = str(LAN_HTTPS_PORT) in out
                    has_http = str(LAN_HTTP_PORT) in out
                    return (True, False) if (has_https and has_http) else (False, True)
            except Exception:
                pass

        return True, False

    async def open_firewall_async(self) -> None:
        pkexec = shutil.which("pkexec")
        fw_cmd = shutil.which("firewall-cmd")
        ufw_cmd = shutil.which("ufw")
        if not pkexec or (not fw_cmd and not ufw_cmd):
            raise FileNotFoundError(
                "pkexec or firewall management command (firewall-cmd / ufw) is not available on this host."
            )

        use_firewalld = False
        if fw_cmd:
            systemctl = shutil.which("systemctl")
            if systemctl:
                try:
                    chk = subprocess.run(
                        [systemctl, "is-active", "--quiet", "firewalld.service"],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=1.0,
                        check=False,
                    )
                    use_firewalld = chk.returncode == 0
                except Exception:
                    use_firewalld = False
            else:
                use_firewalld = True

        if use_firewalld and fw_cmd:
            cmd = [
                pkexec,
                "/bin/sh",
                "-c",
                f'"$1" --add-port={LAN_HTTPS_PORT}/tcp --add-port={LAN_HTTP_PORT}/tcp '
                f'&& "$1" --permanent --add-port={LAN_HTTPS_PORT}/tcp --add-port={LAN_HTTP_PORT}/tcp',
                "remote-desktop-lan-fw",
                fw_cmd,
            ]
        elif ufw_cmd:
            cmd = [
                pkexec,
                "/bin/sh",
                "-c",
                f'"$1" allow {LAN_HTTPS_PORT}/tcp && "$1" allow {LAN_HTTP_PORT}/tcp',
                "remote-desktop-lan-fw",
                ufw_cmd,
            ]
        else:
            raise FileNotFoundError("No active firewall (firewalld or ufw) detected.")

        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=60.0)
        except asyncio.TimeoutError as exc:
            proc.kill()
            await proc.wait()
            raise TimeoutError("Timed out waiting for the desktop authorization prompt.") from exc

        rc = proc.returncode if proc.returncode is not None else -1
        if rc in (126, 127):
            raise PermissionError("Firewall authorization was cancelled or denied.")
        if rc != 0:
            err = stderr_b.decode("utf-8", errors="replace").strip()
            out = stdout_b.decode("utf-8", errors="replace").strip()
            raise RuntimeError(err or out or f"Firewall command exited with code {rc}.")

    # ------------------------------------------------------------------
    # Secondary in-process Uvicorn listeners (lifespan="off")
    # ------------------------------------------------------------------

    async def _start_listener(
        self,
        app: Any,
        host: str,
        port: int,
        *,
        ssl_certfile: Path | None = None,
        ssl_keyfile: Path | None = None,
    ) -> tuple[uvicorn.Server, asyncio.Task[None]]:
        cfg = uvicorn.Config(
            app=app,
            host=host,
            port=port,
            lifespan="off",
            ssl_certfile=str(ssl_certfile) if ssl_certfile else None,
            ssl_keyfile=str(ssl_keyfile) if ssl_keyfile else None,
            log_level="warning",
        )
        server = uvicorn.Server(cfg)
        server.install_signal_handlers = lambda: None  # type: ignore[method-assign]
        task = asyncio.create_task(server.serve(), name=f"bazzite-remote-lan-{port}")

        deadline = time.monotonic() + 3.0
        while not server.started and not task.done() and time.monotonic() < deadline:
            await asyncio.sleep(0.05)

        if task.done():
            exc = task.exception()
            raise RuntimeError(f"LAN listener on port {port} exited early: {exc}")
        if not server.started:
            server.should_exit = True
            raise RuntimeError(f"LAN listener on port {port} timed out while starting.")
        return server, task

    async def _stop_listener(
        self,
        server: uvicorn.Server | None,
        task: asyncio.Task[None] | None,
    ) -> None:
        if server is None:
            return
        server.should_exit = True
        if task is not None and not task.done():
            try:
                await asyncio.wait_for(task, timeout=3.0)
            except asyncio.TimeoutError:
                task.cancel()
                try:
                    await task
                except (asyncio.CancelledError, Exception):
                    pass

    async def sync_servers(self, app: Any) -> None:
        async with self._server_lock:
            self._last_error = None
            with self._state_lock:
                enabled = bool(self._state["enabled"])
                https_enabled = bool(self._state["https_enabled"])

            want_http = enabled
            want_https = enabled and https_enabled

            # Stop unneeded listeners first.
            if not want_https and self._https_server is not None:
                logger.info("Stopping Local HTTPS listener on port %s", LAN_HTTPS_PORT)
                await self._stop_listener(self._https_server, self._https_task)
                self._https_server = None
                self._https_task = None

            if not want_http and self._http_server is not None:
                logger.info("Stopping Local HTTP listener on port %s", LAN_HTTP_PORT)
                await self._stop_listener(self._http_server, self._http_task)
                self._http_server = None
                self._http_task = None

            # Start desired listeners.
            if want_http and (self._http_server is None or (self._http_task and self._http_task.done())):
                try:
                    self._http_server, self._http_task = await self._start_listener(
                        app, "0.0.0.0", LAN_HTTP_PORT
                    )
                    logger.info("Started Local HTTP listener on 0.0.0.0:%s", LAN_HTTP_PORT)
                except Exception as exc:
                    self._last_error = str(exc)
                    logger.error("Failed to start Local HTTP listener: %s", exc)
                    self._http_server = None
                    self._http_task = None

            if want_https and (self._https_server is None or (self._https_task and self._https_task.done())):
                try:
                    cert_path, key_path = await asyncio.to_thread(self.ensure_certificates)
                    self._https_server, self._https_task = await self._start_listener(
                        app,
                        "0.0.0.0",
                        LAN_HTTPS_PORT,
                        ssl_certfile=cert_path,
                        ssl_keyfile=key_path,
                    )
                    logger.info("Started Local HTTPS listener on 0.0.0.0:%s", LAN_HTTPS_PORT)
                except Exception as exc:
                    self._last_error = str(exc)
                    logger.error("Failed to start Local HTTPS listener: %s", exc)
                    self._https_server = None
                    self._https_task = None

    async def stop_servers(self) -> None:
        async with self._server_lock:
            await self._stop_listener(self._https_server, self._https_task)
            await self._stop_listener(self._http_server, self._http_task)
            self._https_server = None
            self._https_task = None
            self._http_server = None
            self._http_task = None

    # ------------------------------------------------------------------
    # Public info snapshot
    # ------------------------------------------------------------------

    def get_info(self, *, include_secrets: bool = True) -> dict[str, Any]:
        primary_ip, ips, mdns_host = self._get_network_info()
        fw_open, fw_needs_action = self.check_firewall()
        with self._state_lock:
            enabled = bool(self._state["enabled"])
            https_enabled = bool(self._state["https_enabled"])
            prefer_lan = bool(self._state["prefer_lan_onboarding"])
            pin = str(self._state["pin"])

        # Prefer IPv4 URL for reliable iOS/Android resolution, while also exposing mDNS host.
        host_for_url = primary_ip or mdns_host
        https_url = f"https://{host_for_url}:{LAN_HTTPS_PORT}" if (host_for_url and enabled and https_enabled) else None
        http_url = f"http://{host_for_url}:{LAN_HTTP_PORT}" if (host_for_url and enabled) else None
        qr_token = self.create_qr_token() if include_secrets else None

        https_qr_url = f"{https_url}/?lan_auth={qr_token}" if (https_url and qr_token) else None
        http_qr_url = f"{http_url}/?lan_auth={qr_token}" if (http_url and qr_token) else None

        ca_available = self._ca_cert.is_file()
        if ca_available and self._cached_fingerprint is None:
            self._cached_fingerprint = _get_cert_fingerprint_sha256(self._ca_cert)

        return {
            "enabled": enabled,
            "https_enabled": https_enabled,
            "https_active": self.is_https_active(),
            "http_active": self.is_http_active(),
            "prefer_lan_onboarding": prefer_lan,
            "ipv4": primary_ip,
            "ipv4_addresses": ips,
            "mdns_hostname": mdns_host,
            "https_port": LAN_HTTPS_PORT,
            "http_port": LAN_HTTP_PORT,
            "https_url": https_url,
            "http_url": http_url,
            "https_qr_url": https_qr_url if include_secrets else None,
            "http_qr_url": http_qr_url if include_secrets else None,
            "pin": pin if include_secrets else None,
            "ca_available": ca_available,
            "ca_fingerprint": self._cached_fingerprint if ca_available else None,
            "firewall_open": fw_open,
            "firewall_needs_action": fw_needs_action,
            "error": self._last_error,
        }
