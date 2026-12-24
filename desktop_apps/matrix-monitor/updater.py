"""GitHub-backed version check and AppImage auto-updater."""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import threading
import urllib.error
import urllib.request

from PySide6.QtCore import QObject, Signal

from version import APP_VERSION, MANIFEST_URLS


@dataclass(frozen=True)
class UpdateInfo:
    """Metadata describing an available remote release."""

    version: str
    download_url: str
    sha256: str = ""
    notes: str = ""


def parse_version(version_str: str) -> tuple[int, ...]:
    """Parse a semantic version string (e.g. 'v1.2.3') into a comparable int tuple."""
    cleaned = version_str.strip().lstrip("vV")
    parts: list[int] = []
    for token in re.split(r"[.\-+]", cleaned):
        if token.isdigit():
            parts.append(int(token))
        else:
            break
    return tuple(parts) if parts else (0,)


def is_newer_version(latest: str, current: str = APP_VERSION) -> bool:
    """Return True if `latest` is strictly newer than `current`."""
    a = parse_version(latest)
    b = parse_version(current)
    width = max(len(a), len(b))
    a_pad = a + (0,) * (width - len(a))
    b_pad = b + (0,) * (width - len(b))
    return a_pad > b_pad


def parse_manifest_json(raw_text: str) -> UpdateInfo | None:
    """Parse a remote version.json payload into UpdateInfo, or None if invalid."""
    try:
        data = json.loads(raw_text)
    except (json.JSONDecodeError, TypeError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    ver = str(data.get("version", "")).strip()
    url = str(data.get("download_url", "")).strip()
    if not ver or not url:
        return None
    return UpdateInfo(
        version=ver,
        download_url=url,
        sha256=str(data.get("sha256", "")).strip().lower(),
        notes=str(data.get("notes", "")).strip(),
    )


def fetch_latest_manifest(timeout: float = 8.0) -> UpdateInfo | None:
    """Fetch version.json from GitHub Pages / raw GitHub mirrors."""
    headers = {"User-Agent": f"MatrixSystemMonitor/{APP_VERSION}"}
    for url in MANIFEST_URLS:
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if resp.status != 200:
                    continue
                payload = resp.read().decode("utf-8", errors="replace")
            info = parse_manifest_json(payload)
            if info is not None:
                return info
        except (urllib.error.URLError, OSError, TimeoutError, ValueError):
            continue
    return None


class UpdateManager(QObject):
    """Non-blocking background update checker and AppImage downloader."""

    update_available = Signal(object)
    up_to_date = Signal()
    check_failed = Signal(str)
    download_progress = Signal(int)
    update_ready = Signal(str)
    update_error = Signal(str)

    def __init__(self, parent: QObject | None = None) -> None:
        super().__init__(parent)
        self._busy = False

    def check_async(self) -> None:
        """Check GitHub manifest in a background daemon thread."""
        if self._busy:
            return
        self._busy = True
        thread = threading.Thread(target=self._check_worker, daemon=True)
        thread.start()

    def _check_worker(self) -> None:
        try:
            info = fetch_latest_manifest()
            if info is None:
                self.check_failed.emit("Unable to reach update manifest")
                return
            if is_newer_version(info.version, APP_VERSION):
                self.update_available.emit(info)
            else:
                self.up_to_date.emit()
        finally:
            self._busy = False

    def download_and_apply_async(self, info: UpdateInfo) -> None:
        """Download the latest AppImage and stage/apply it in a background thread."""
        if self._busy:
            return
        self._busy = True
        thread = threading.Thread(target=self._download_worker, args=(info,), daemon=True)
        thread.start()

    def _download_worker(self, info: UpdateInfo) -> None:
        appimage_env = os.environ.get("APPIMAGE", "").strip()
        if appimage_env:
            target_path = Path(appimage_env)
            staging_path = target_path.with_name(f"{target_path.name}.new")
        else:
            downloads_dir = Path.home() / "Downloads"
            downloads_dir.mkdir(parents=True, exist_ok=True)
            target_path = downloads_dir / "Matrix_System_Monitor-x86_64.AppImage"
            staging_path = target_path.with_name(f"{target_path.name}.part")

        headers = {"User-Agent": f"MatrixSystemMonitor/{APP_VERSION}"}
        req = urllib.request.Request(info.download_url, headers=headers)
        digest = hashlib.sha256()

        try:
            with urllib.request.urlopen(req, timeout=45.0) as resp:
                if resp.status != 200:
                    raise OSError(f"HTTP {resp.status}")
                total_hdr = resp.headers.get("Content-Length")
                total_bytes = int(total_hdr) if total_hdr and total_hdr.isdigit() else 0
                downloaded = 0
                last_pct = -1

                with open(staging_path, "wb") as fh:
                    while True:
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        fh.write(chunk)
                        digest.update(chunk)
                        downloaded += len(chunk)
                        if total_bytes > 0:
                            pct = min(99, int(downloaded * 100 / total_bytes))
                            if pct != last_pct:
                                last_pct = pct
                                self.download_progress.emit(pct)

            if info.sha256 and digest.hexdigest().lower() != info.sha256.lower():
                raise ValueError("SHA-256 checksum mismatch")

            with open(staging_path, "rb") as fh:
                magic = fh.read(4)
            if magic != b"\x7fELF":
                raise ValueError("Downloaded file is not a valid ELF AppImage")

            os.chmod(staging_path, 0o755)
            os.replace(staging_path, target_path)
            self.download_progress.emit(100)
            self.update_ready.emit(str(target_path))
        except Exception as exc:
            try:
                if staging_path.exists():
                    staging_path.unlink()
            except OSError:
                pass
            self.update_error.emit(str(exc))
        finally:
            self._busy = False
