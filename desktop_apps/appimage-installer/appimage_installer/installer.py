"""Core AppImage installation workflow."""

from __future__ import annotations

import os
import shutil
import stat
from pathlib import Path
from typing import Callable, Optional

from .cache_refresh import refresh_desktop_caches
from .desktop_entry import install_desktop_entries
from .extractor import extract_and_install_icon
from .models import (
    ExtractedMetadata,
    InstallPaths,
    InstallPlan,
    InstallResult,
    InstallStepResult,
    StepStatus,
)
from .naming import build_install_plan, is_appimage_filename

ProgressCallback = Callable[[str], None]


def _copy_and_chmod_appimage(plan: InstallPlan) -> list[str]:
    """Copy the source .AppImage into ~/Applications/<AppName>/<filename>.AppImage and chmod +x."""
    logs: list[str] = []
    plan.target_dir.mkdir(parents=True, exist_ok=True)

    src = plan.source_appimage.resolve()
    dest = plan.target_appimage

    if dest.exists() and src == dest.resolve():
        logs.append(f"Source is already at target location: {dest}")
    else:
        tmp_dest = plan.target_dir / f".{dest.name}.part"
        try:
            shutil.copy2(src, tmp_dest)
            os.replace(tmp_dest, dest)
            logs.append(f"Copied AppImage to: {dest}")
        finally:
            if tmp_dest.exists():
                tmp_dest.unlink(missing_ok=True)

    mode = dest.stat().st_mode
    new_mode = mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH | stat.S_IRUSR | stat.S_IWUSR
    os.chmod(dest, new_mode)
    logs.append(f"Marked executable (mode {oct(stat.S_IMODE(dest.stat().st_mode))}): {dest}")
    return logs


def install_appimage(
    source_appimage: Path,
    app_name: str,
    paths: Optional[InstallPaths] = None,
    progress_cb: Optional[ProgressCallback] = None,
    extract_timeout_seconds: int = 60,
) -> InstallResult:
    """
    Execute the complete AppImage installation workflow for the current user:
      1. Validate source .AppImage
      2. Copy to ~/Applications/<AppName>/<filename>.AppImage and chmod +x
      3. Extract icon via --appimage-extract (no FUSE required) or generate fallback icon
      4. Create .desktop entries in ~/.local/share/applications/ and ~/Desktop/ (executable)
      5. Refresh desktop database, icon cache, and KDE kbuildsycoca6
    """
    resolved_paths = paths or InstallPaths.from_environment()
    plan = build_install_plan(source_appimage, app_name, paths=resolved_paths)
    steps: list[InstallStepResult] = []

    def notify(msg: str) -> None:
        if progress_cb is not None:
            progress_cb(msg)

    # Step 1: Validate input file
    notify("Validating AppImage file...")
    if not plan.source_appimage.exists() or not plan.source_appimage.is_file():
        err = f"Source file does not exist or is not a regular file: {plan.source_appimage}"
        steps.append(
            InstallStepResult(
                key="validate",
                title="Validate AppImage",
                status=StepStatus.FAILED,
                message=err,
            )
        )
        return InstallResult(plan=plan, success=False, steps=steps, error_message=err)

    if not is_appimage_filename(plan.source_appimage):
        steps.append(
            InstallStepResult(
                key="validate",
                title="Validate AppImage",
                status=StepStatus.WARNING,
                message=f"File does not end with .AppImage: {plan.source_appimage.name}",
            )
        )
    else:
        steps.append(
            InstallStepResult(
                key="validate",
                title="Validate AppImage",
                status=StepStatus.SUCCESS,
                message=f"Validated {plan.source_appimage.name}",
            )
        )

    # Step 2: Copy AppImage & chmod +x
    notify(f"Copying to {plan.target_appimage}...")
    try:
        copy_logs = _copy_and_chmod_appimage(plan)
        steps.append(
            InstallStepResult(
                key="copy_appimage",
                title="Copy & mark AppImage executable",
                status=StepStatus.SUCCESS,
                message=f"Installed at {plan.target_appimage}",
                details=copy_logs,
            )
        )
    except Exception as exc:
        err = f"Failed to copy or chmod AppImage: {exc}"
        steps.append(
            InstallStepResult(
                key="copy_appimage",
                title="Copy & mark AppImage executable",
                status=StepStatus.FAILED,
                message=err,
            )
        )
        return InstallResult(plan=plan, success=False, steps=steps, error_message=err)

    # Step 3: Extract icon via --appimage-extract (no FUSE) or generate fallback
    notify("Extracting app icon (--appimage-extract)...")
    metadata = ExtractedMetadata()
    installed_icon: Optional[Path] = None
    try:
        installed_icon, metadata = extract_and_install_icon(
            appimage_path=plan.target_appimage,
            icon_dir_256=plan.icon_dir_256,
            icon_dir_scalable=plan.icon_dir_scalable,
            slug=plan.slug,
            app_name=plan.app_name,
            timeout_seconds=extract_timeout_seconds,
        )
        if metadata.used_fallback:
            icon_msg = f"No icon found inside AppImage; created fallback icon at {installed_icon}"
            icon_status = StepStatus.WARNING
        else:
            icon_msg = f"Extracted icon via {metadata.extraction_method} to {installed_icon}"
            icon_status = StepStatus.SUCCESS

        steps.append(
            InstallStepResult(
                key="extract_icon",
                title="Extract & install app icon",
                status=icon_status,
                message=icon_msg,
                details=metadata.logs,
            )
        )
    except Exception as exc:
        err = f"Icon extraction/fallback failed: {exc}"
        steps.append(
            InstallStepResult(
                key="extract_icon",
                title="Extract & install app icon",
                status=StepStatus.FAILED,
                message=err,
            )
        )
        return InstallResult(
            plan=plan,
            success=False,
            steps=steps,
            installed_appimage=plan.target_appimage,
            error_message=err,
        )

    # Step 4: Generate .desktop entries in applications/ and ~/Desktop/
    notify("Generating KDE menu & desktop entries...")
    installed_desktops: list[Path] = []
    try:
        installed_desktops, desktop_logs = install_desktop_entries(
            plan=plan,
            metadata=metadata,
            icon_value=plan.slug,
        )
        steps.append(
            InstallStepResult(
                key="desktop_entries",
                title="Create .desktop launchers",
                status=StepStatus.SUCCESS,
                message=f"Created {plan.app_menu_desktop_file.name} in menu & Desktop",
                details=desktop_logs,
            )
        )
    except Exception as exc:
        err = f"Failed to write .desktop launchers: {exc}"
        steps.append(
            InstallStepResult(
                key="desktop_entries",
                title="Create .desktop launchers",
                status=StepStatus.FAILED,
                message=err,
            )
        )
        return InstallResult(
            plan=plan,
            success=False,
            steps=steps,
            installed_appimage=plan.target_appimage,
            installed_icon=installed_icon,
            used_fallback_icon=metadata.used_fallback,
            error_message=err,
        )

    # Step 5: Trigger KDE / freedesktop cache updates
    notify("Updating KDE application & icon caches...")
    cache_steps = refresh_desktop_caches(resolved_paths)
    steps.extend(cache_steps)

    failed_cache = [s for s in cache_steps if s.status == StepStatus.FAILED]
    overall_error = (
        "; ".join(s.message for s in failed_cache) if failed_cache else None
    )

    notify("Installation complete" if not failed_cache else "Installed with cache warnings")
    return InstallResult(
        plan=plan,
        success=len(failed_cache) == 0,
        steps=steps,
        installed_appimage=plan.target_appimage,
        installed_icon=installed_icon,
        installed_desktop_entries=installed_desktops,
        used_fallback_icon=metadata.used_fallback,
        error_message=overall_error,
    )
