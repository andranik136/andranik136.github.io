"""GitHub self-updater for Remote Desktop: version check, safe ZIP staging, and restart-ready handoff."""

from __future__ import annotations

import asyncio
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

import httpx

logger = logging.getLogger("bazzite_remote.updater")

DEFAULT_GITHUB_REPO = "andranik136/andranik136.github.io"
DEFAULT_GITHUB_BRANCH = "main"
MAX_ARCHIVE_BYTES = 25 * 1024 * 1024  # 25 MB safety cap
_VERSION_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:[.-]([A-Za-z0-9]+))?$")

_REQUIRED_ARCHIVE_FILES = (
    "remote-desktop/VERSION",
    "remote-desktop/control-plane/main.py",
    "remote-desktop/control-plane/requirements.txt",
    "remote-desktop/web/dist/index.html",
)

UpdateState = Literal[
    "idle",
    "checking",
    "up_to_date",
    "available",
    "downloading",
    "ready_to_restart",
    "error",
]


def _iso_utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def parse_version(raw: str) -> tuple[int, int, int, int, str] | None:
    """Parse strict semver strings (e.g. '1.6.0' or '1.6.0-rc1'). Rejects HTML/junk."""
    text = (raw or "").strip().lstrip("vV")
    match = _VERSION_RE.match(text)
    if not match:
        return None
    major, minor, patch = int(match.group(1)), int(match.group(2)), int(match.group(3))
    prerelease = match.group(4) or ""
    # Final release ranks higher than any prerelease of the same X.Y.Z.
    is_final = 1 if not prerelease else 0
    return (major, minor, patch, is_final, prerelease)


def is_newer_version(latest: str, current: str) -> bool:
    """Return True if `latest` is strictly newer than `current`."""
    p_latest = parse_version(latest)
    p_current = parse_version(current)
    if p_latest is None:
        return False
    if p_current is None:
        return True
    return p_latest > p_current


def _normalize_version(raw: str) -> str | None:
    text = (raw or "").strip().lstrip("vV")
    return text if parse_version(text) is not None else None


def _safe_extract_zip(zip_path: Path, dest_dir: Path) -> Path:
    """Validate every member against zip-slip traversal and return extracted `remote-desktop/` path."""
    dest_resolved = dest_dir.resolve()
    with zipfile.ZipFile(zip_path, "r") as zf:
        names = set(zf.namelist())
        for req in _REQUIRED_ARCHIVE_FILES:
            if req not in names:
                raise ValueError(f"Update archive is missing required file: {req}")

        total_uncompressed = 0
        for info in zf.infolist():
            member_name = info.filename
            if not member_name or member_name.startswith("/") or member_name.startswith("\\"):
                raise ValueError(f"Unsafe absolute path in update archive: {member_name}")
            parts = Path(member_name).parts
            if ".." in parts:
                raise ValueError(f"Unsafe parent path traversal in update archive: {member_name}")
            total_uncompressed += max(0, int(info.file_size))
            if total_uncompressed > 100 * 1024 * 1024:
                raise ValueError("Update archive exceeds maximum safe extracted size.")
            target = (dest_resolved / member_name).resolve()
            if not target.is_relative_to(dest_resolved):
                raise ValueError(f"Archive member escapes staging directory: {member_name}")

        zf.extractall(dest_resolved)

    root = dest_resolved / "remote-desktop"
    if not root.is_dir():
        raise ValueError("Update archive is missing top-level 'remote-desktop/' directory.")
    return root


def _read_version_from_file(path: Path) -> str | None:
    if not path.is_file():
        return None
    try:
        return _normalize_version(path.read_text(encoding="utf-8"))
    except OSError:
        return None


def _replace_directory_atomic(src_dir: Path, dst_dir: Path) -> None:
    """Replace dst_dir with a fresh copy of src_dir using a sibling temp directory."""
    dst_dir.parent.mkdir(parents=True, exist_ok=True)
    tmp_new = dst_dir.with_name(f".{dst_dir.name}.new.{os.getpid()}")
    tmp_old = dst_dir.with_name(f".{dst_dir.name}.old.{os.getpid()}")
    shutil.rmtree(tmp_new, ignore_errors=True)
    shutil.rmtree(tmp_old, ignore_errors=True)
    shutil.copytree(src_dir, tmp_new)
    if dst_dir.exists():
        os.replace(dst_dir, tmp_old)
    os.replace(tmp_new, dst_dir)
    shutil.rmtree(tmp_old, ignore_errors=True)


class UpdateManager:
    """Manages checking GitHub for newer Remote Desktop releases and staging updates safely."""

    def __init__(self, data_dir: Path, config_dir: Path) -> None:
        self._data_dir = data_dir
        self._config_dir = config_dir
        self._repo = (os.getenv("REMOTE_DESKTOP_GITHUB_REPO", DEFAULT_GITHUB_REPO) or DEFAULT_GITHUB_REPO).strip()
        self._branch = (os.getenv("REMOTE_DESKTOP_GITHUB_BRANCH", DEFAULT_GITHUB_BRANCH) or DEFAULT_GITHUB_BRANCH).strip()

        self._lock = asyncio.Lock()
        self._state: UpdateState = "idle"
        self._latest_version: str | None = None
        self._downloaded_version: str | None = None
        self._progress: int = 0
        self._message: str | None = None
        self._checked_at: str | None = None

    @property
    def version_url(self) -> str:
        return f"https://raw.githubusercontent.com/{self._repo}/{self._branch}/desktop_apps/bazzite-remote/VERSION"

    @property
    def archive_url(self) -> str:
        return f"https://raw.githubusercontent.com/{self._repo}/{self._branch}/desktop_apps/remote-desktop.zip"

    @property
    def changelog_url(self) -> str:
        return f"https://github.com/{self._repo}/commits/{self._branch}/desktop_apps/bazzite-remote"

    def _appimage_url(self, version: str | None) -> str | None:
        if not version:
            return None
        return f"https://andranik136.github.io/desktop_apps/RemoteDesktop-{version}-x86_64.AppImage"

    def get_current_version(self) -> str:
        for candidate in (
            self._data_dir / ".version",
            self._data_dir / "VERSION",
            Path(__file__).resolve().parent.parent / "VERSION",
        ):
            ver = _read_version_from_file(candidate)
            if ver:
                return ver
        return "0.0.0"

    def get_status(self) -> dict[str, Any]:
        current = self.get_current_version()
        if self._state == "ready_to_restart" and self._downloaded_version:
            current_display = current if current != self._downloaded_version else current
            update_available = False
        else:
            current_display = current
            update_available = bool(
                self._latest_version and is_newer_version(self._latest_version, current)
            )
        return {
            "state": self._state,
            "current_version": current_display,
            "latest_version": self._latest_version,
            "downloaded_version": self._downloaded_version,
            "update_available": update_available,
            "progress": self._progress,
            "message": self._message,
            "checked_at": self._checked_at,
            "changelog_url": self.changelog_url,
            "appimage_url": self._appimage_url(self._latest_version),
        }

    async def check_for_updates(self) -> dict[str, Any]:
        async with self._lock:
            if self._state == "downloading":
                return self.get_status()
            self._state = "checking"
            self._message = "Checking GitHub for updates…"
            self._progress = 0

            cache_bust = int(time.time())
            url = f"{self.version_url}?t={cache_bust}"
            headers = {
                "Cache-Control": "no-cache",
                "Pragma": "no-cache",
                "User-Agent": f"RemoteDesktop/{self.get_current_version()}",
            }

            try:
                async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
                    resp = await client.get(url, headers=headers)
                    resp.raise_for_status()
                    raw_text = resp.text.strip()
            except Exception as exc:
                logger.warning("Update check failed: %s", exc)
                self._state = "error"
                self._checked_at = _iso_utc_now()
                self._message = f"Could not reach GitHub to check for updates: {exc}"
                return self.get_status()

            latest = _normalize_version(raw_text)
            if not latest:
                self._state = "error"
                self._checked_at = _iso_utc_now()
                self._message = "Received an invalid version response from GitHub."
                return self.get_status()

            self._latest_version = latest
            self._checked_at = _iso_utc_now()
            current = self.get_current_version()

            if self._downloaded_version and self._downloaded_version == latest:
                self._state = "ready_to_restart"
                self._progress = 100
                self._message = f"Version {latest} is downloaded and ready. Restart the app to apply."
            elif is_newer_version(latest, current):
                self._state = "available"
                self._message = f"Version {latest} is available (currently v{current})."
            else:
                self._state = "up_to_date"
                self._message = f"You're up to date on v{current}."

            return self.get_status()

    def _apply_extracted_update(self, extracted_root: Path) -> str:
        """Install extracted files into user-space data/launcher paths without touching config_dir."""
        staged_ver = _read_version_from_file(extracted_root / "VERSION")
        if not staged_ver:
            raise ValueError("Update archive contains an invalid VERSION file.")

        cp_src = extracted_root / "control-plane"
        cp_dst = self._data_dir / "control-plane"
        web_src = extracted_root / "web" / "dist"
        web_dst = self._data_dir / "web" / "dist"

        # 1. Install Python dependencies only if requirements.txt changed.
        new_req = cp_src / "requirements.txt"
        old_req = cp_dst / "requirements.txt"
        pip_bin = self._data_dir / "venv" / "bin" / "pip"
        if new_req.is_file() and pip_bin.is_file():
            old_text = old_req.read_text(encoding="utf-8") if old_req.is_file() else ""
            new_text = new_req.read_text(encoding="utf-8")
            if new_text != old_text:
                logger.info("requirements.txt changed; updating Python venv dependencies…")
                self._progress = 80
                res = subprocess.run(
                    [str(pip_bin), "install", "--quiet", "-r", str(new_req)],
                    capture_output=True,
                    text=True,
                    timeout=180,
                    check=False,
                )
                if res.returncode != 0:
                    raise RuntimeError(
                        f"Failed to install updated Python dependencies: {res.stderr.strip() or res.stdout.strip()}"
                    )

        # 2. Copy updated control-plane sources (keep running safely in memory until user restarts).
        self._progress = 88
        cp_dst.mkdir(parents=True, exist_ok=True)
        for item in cp_src.iterdir():
            if item.name == "__pycache__":
                continue
            target = cp_dst / item.name
            if item.is_file():
                tmp_file = target.with_name(f".{item.name}.tmp.{os.getpid()}")
                shutil.copy2(item, tmp_file)
                os.replace(tmp_file, target)
            elif item.is_dir():
                _replace_directory_atomic(item, target)

        # 3. Atomically swap web/dist frontend bundle.
        self._progress = 92
        _replace_directory_atomic(web_src, web_dst)

        # 4. Refresh launcher script, icon, and systemd user units best-effort (never touches ~/.config/bazzite-remote).
        self._progress = 96
        home = Path.home()
        launcher_src = extracted_root / "desktop" / "bazzite-remote-open.sh"
        if launcher_src.is_file():
            launcher_dst = home / ".local" / "bin" / "bazzite-remote"
            launcher_dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(launcher_src, launcher_dst)
            os.chmod(launcher_dst, 0o755)

        icon_src = extracted_root / "desktop" / "bazzite-remote.svg"
        if icon_src.is_file():
            icon_dst = home / ".local" / "share" / "icons" / "hicolor" / "scalable" / "apps" / "bazzite-remote.svg"
            icon_dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(icon_src, icon_dst)

        systemd_src = extracted_root / "systemd"
        systemd_dst = home / ".config" / "systemd" / "user"
        units_updated = False
        if systemd_src.is_dir():
            systemd_dst.mkdir(parents=True, exist_ok=True)
            for unit_name in ("bazzite-remote-api.service", "bazzite-remote-tray.service"):
                src_unit = systemd_src / unit_name
                if src_unit.is_file():
                    shutil.copy2(src_unit, systemd_dst / unit_name)
                    units_updated = True
        if units_updated and shutil.which("systemctl"):
            subprocess.run(
                ["systemctl", "--user", "daemon-reload"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=10,
                check=False,
            )

        # 5. Stamp the new VERSION on disk so restarts & AppImage checks reflect it immediately.
        self._data_dir.mkdir(parents=True, exist_ok=True)
        for stamp in (self._data_dir / "VERSION", self._data_dir / ".version"):
            stamp.write_text(f"{staged_ver}\n", encoding="utf-8")
            os.chmod(stamp, 0o644)

        return staged_ver

    async def download_and_stage_update(self) -> dict[str, Any]:
        # Check GitHub first if we don't know the latest version yet.
        if not self._latest_version:
            await self.check_for_updates()
            if self._state == "error":
                return self.get_status()

        async with self._lock:
            if self._state == "downloading":
                return self.get_status()

            target_version = self._latest_version or "latest"
            self._state = "downloading"
            self._progress = 5
            self._message = f"Downloading Remote Desktop v{target_version} from GitHub…"

            staging_parent = self._data_dir / ".update-staging"
            staging_parent.mkdir(parents=True, exist_ok=True)
            work_dir = Path(tempfile.mkdtemp(prefix="rd-update-", dir=str(staging_parent)))
            zip_path = work_dir / "remote-desktop.zip"

            try:
                cache_bust = int(time.time())
                url = f"{self.archive_url}?t={cache_bust}"
                headers = {
                    "Cache-Control": "no-cache",
                    "Pragma": "no-cache",
                    "User-Agent": f"RemoteDesktop/{self.get_current_version()}",
                }

                async with httpx.AsyncClient(timeout=60.0, follow_redirects=True) as client:
                    async with client.stream("GET", url, headers=headers) as resp:
                        resp.raise_for_status()
                        content_len = int(resp.headers.get("content-length") or 0)
                        if content_len > MAX_ARCHIVE_BYTES:
                            raise ValueError("Update archive exceeds the 25 MB safety limit.")
                        downloaded = 0
                        with zip_path.open("wb") as fh:
                            async for chunk in resp.aiter_bytes(chunk_size=65536):
                                downloaded += len(chunk)
                                if downloaded > MAX_ARCHIVE_BYTES:
                                    raise ValueError("Update archive exceeded the 25 MB safety limit.")
                                fh.write(chunk)
                                if content_len > 0:
                                    self._progress = min(60, 10 + int((downloaded / content_len) * 50))
                                else:
                                    self._progress = min(60, self._progress + 4)

                self._progress = 68
                self._message = "Verifying and extracting update files…"
                extracted_root = await asyncio.to_thread(_safe_extract_zip, zip_path, work_dir / "extracted")

                self._message = "Installing update files (your settings are preserved)…"
                staged_ver = await asyncio.to_thread(self._apply_extracted_update, extracted_root)

                self._downloaded_version = staged_ver
                self._latest_version = staged_ver
                self._progress = 100
                self._state = "ready_to_restart"
                self._message = f"Update v{staged_ver} downloaded and installed. Click Restart App to apply."
                logger.info("Staged Remote Desktop update v%s successfully.", staged_ver)
            except Exception as exc:
                logger.exception("Failed to download/stage update")
                self._state = "error"
                self._progress = 0
                self._message = f"Update failed: {exc}"
            finally:
                shutil.rmtree(work_dir, ignore_errors=True)
                try:
                    if staging_parent.is_dir() and not any(staging_parent.iterdir()):
                        staging_parent.rmdir()
                except OSError:
                    pass

            return self.get_status()
