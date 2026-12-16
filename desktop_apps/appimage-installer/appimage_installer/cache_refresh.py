"""KDE Plasma and freedesktop menu/icon cache refresh helpers."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from .models import InstallPaths, InstallStepResult, StepStatus


def _run_cache_command(
    cmd: list[str],
    timeout_seconds: int = 15,
) -> tuple[StepStatus, str, list[str]]:
    """Run a single cache refresh command and return (status, summary, details)."""
    details: list[str] = [f"Command: {' '.join(cmd)}"]
    try:
        proc = subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout_seconds,
        )
    except subprocess.TimeoutExpired:
        details.append(f"Timed out after {timeout_seconds}s")
        return StepStatus.FAILED, f"{Path(cmd[0]).name} timed out", details
    except OSError as exc:
        details.append(f"OSError: {exc}")
        return StepStatus.FAILED, f"{Path(cmd[0]).name} failed to start", details

    if proc.stdout:
        details.extend(f"stdout: {line}" for line in proc.stdout.strip().splitlines()[:10])
    if proc.stderr:
        details.extend(f"stderr: {line}" for line in proc.stderr.strip().splitlines()[:10])

    if proc.returncode == 0:
        return StepStatus.SUCCESS, f"{Path(cmd[0]).name} completed", details
    return (
        StepStatus.FAILED,
        f"{Path(cmd[0]).name} exited with code {proc.returncode}",
        details,
    )


def refresh_desktop_caches(paths: InstallPaths) -> list[InstallStepResult]:
    """
    Trigger desktop database, hicolor icon cache, and KDE kbuildsycoca6 updates.
    Returns one InstallStepResult per cache utility.
    """
    results: list[InstallStepResult] = []

    # 1. update-desktop-database ~/.local/share/applications
    update_db_bin = shutil.which("update-desktop-database")
    if update_db_bin:
        status, msg, details = _run_cache_command(
            [update_db_bin, str(paths.desktop_entries_dir)]
        )
        results.append(
            InstallStepResult(
                key="update_desktop_database",
                title="Update desktop database",
                status=status,
                message=msg,
                details=details,
            )
        )
    else:
        results.append(
            InstallStepResult(
                key="update_desktop_database",
                title="Update desktop database",
                status=StepStatus.SKIPPED,
                message="update-desktop-database not found in PATH",
            )
        )

    # 2. gtk-update-icon-cache -f -t ~/.local/share/icons/hicolor
    icon_cache_bin = shutil.which("gtk-update-icon-cache")
    if icon_cache_bin and paths.icons_hicolor_dir.is_dir():
        status, msg, details = _run_cache_command(
            [icon_cache_bin, "-f", "-t", str(paths.icons_hicolor_dir)]
        )
        results.append(
            InstallStepResult(
                key="update_icon_cache",
                title="Update icon theme cache",
                status=status,
                message=msg,
                details=details,
            )
        )
    else:
        results.append(
            InstallStepResult(
                key="update_icon_cache",
                title="Update icon theme cache",
                status=StepStatus.SKIPPED,
                message="gtk-update-icon-cache not found or hicolor dir missing",
            )
        )

    # 3. kbuildsycoca6 (or kbuildsycoca5 fallback)
    kbuild_bin = shutil.which("kbuildsycoca6") or shutil.which("kbuildsycoca5")
    if kbuild_bin:
        status, msg, details = _run_cache_command([kbuild_bin])
        results.append(
            InstallStepResult(
                key="kbuildsycoca",
                title=f"Rebuild KDE service cache ({Path(kbuild_bin).name})",
                status=status,
                message=msg,
                details=details,
            )
        )
    else:
        results.append(
            InstallStepResult(
                key="kbuildsycoca",
                title="Rebuild KDE service cache",
                status=StepStatus.SKIPPED,
                message="kbuildsycoca6 not available; skipped KDE sycoca rebuild",
            )
        )

    return results
