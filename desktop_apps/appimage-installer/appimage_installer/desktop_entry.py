"""Freedesktop .desktop entry generation, validation, and installation."""

from __future__ import annotations

import os
import shutil
import stat
import subprocess
from pathlib import Path
from typing import Optional

from .models import ExtractedMetadata, InstallPlan

_EXEC_NEEDS_QUOTING_CHARS = set(" \t\n\"'\\><~|&;$*?#()`")


def format_desktop_exec(executable_path: Path) -> str:
    """Format an executable path according to the Freedesktop Desktop Entry Spec."""
    raw = str(executable_path).replace("%", "%%")
    if any(ch in _EXEC_NEEDS_QUOTING_CHARS for ch in raw):
        escaped = (
            raw.replace("\\", "\\\\")
            .replace('"', '\\"')
            .replace("`", "\\`")
            .replace("$", "\\$")
        )
        return f'"{escaped}"'
    return raw


def _sanitize_desktop_value(value: str) -> str:
    """Strip newlines/control characters from a single-line .desktop string value."""
    return " ".join(value.replace("\r", " ").replace("\n", " ").split())


def render_desktop_entry(
    plan: InstallPlan,
    metadata: Optional[ExtractedMetadata] = None,
    icon_value: Optional[str] = None,
) -> str:
    """Render a valid [Desktop Entry] file for KDE Plasma and freedesktop launchers."""
    name = _sanitize_desktop_value(plan.app_name)
    exec_line = format_desktop_exec(plan.target_appimage)
    icon_name = _sanitize_desktop_value(icon_value or plan.slug)

    comment = (
        _sanitize_desktop_value(metadata.desktop_comment)
        if metadata and metadata.desktop_comment
        else f"Launch {name}"
    )
    categories = (
        _sanitize_desktop_value(metadata.desktop_categories)
        if metadata and metadata.desktop_categories
        else "Utility;"
    )
    if not categories.endswith(";"):
        categories += ";"

    lines = [
        "[Desktop Entry]",
        "Version=1.0",
        "Type=Application",
        f"Name={name}",
        f"Comment={comment}",
        f"Exec={exec_line}",
        f"Icon={icon_name}",
        "Terminal=false",
        "StartupNotify=true",
        f"Categories={categories}",
    ]
    if metadata and metadata.desktop_wm_class:
        wm_class = _sanitize_desktop_value(metadata.desktop_wm_class)
        if wm_class:
            lines.append(f"StartupWMClass={wm_class}")

    return "\n".join(lines) + "\n"


def validate_desktop_file(desktop_file: Path) -> tuple[bool, list[str]]:
    """Run `desktop-file-validate` if installed; returns (ok, log_lines)."""
    validator = shutil.which("desktop-file-validate")
    if not validator:
        return True, ["desktop-file-validate not installed; skipped external validation"]

    try:
        proc = subprocess.run(
            [validator, str(desktop_file)],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=10,
        )
    except (subprocess.TimeoutExpired, OSError) as exc:
        return False, [f"desktop-file-validate failed to execute: {exc}"]

    logs: list[str] = []
    for stream in (proc.stdout, proc.stderr):
        if stream:
            logs.extend(line.strip() for line in stream.splitlines() if line.strip())
    return proc.returncode == 0, logs


def install_desktop_entries(
    plan: InstallPlan,
    metadata: Optional[ExtractedMetadata] = None,
    icon_value: Optional[str] = None,
) -> tuple[list[Path], list[str]]:
    """
    Write `.desktop` entries to `~/.local/share/applications/<slug>.desktop`
    and `~/Desktop/<slug>.desktop` (marked executable).
    """
    content = render_desktop_entry(plan, metadata=metadata, icon_value=icon_value)
    logs: list[str] = []
    written: list[Path] = []

    # 1. KDE Application Launcher entry (~/.local/share/applications/<slug>.desktop)
    menu_file = plan.app_menu_desktop_file
    menu_file.parent.mkdir(parents=True, exist_ok=True)
    menu_file.write_text(content, encoding="utf-8")
    os.chmod(menu_file, 0o644)
    written.append(menu_file)
    logs.append(f"Wrote application menu entry: {menu_file}")

    valid, val_logs = validate_desktop_file(menu_file)
    logs.extend(val_logs)
    if not valid:
        logs.append(f"Warning: desktop-file-validate reported issues for {menu_file}")

    # 2. Desktop shortcut (~/Desktop/<slug>.desktop), marked executable for KDE Plasma
    desktop_file = plan.desktop_shortcut_file
    desktop_file.parent.mkdir(parents=True, exist_ok=True)
    desktop_file.write_text(content, encoding="utf-8")
    current_mode = desktop_file.stat().st_mode
    os.chmod(
        desktop_file,
        current_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH | 0o644,
    )
    written.append(desktop_file)
    logs.append(f"Wrote executable desktop shortcut: {desktop_file}")

    return written, logs
