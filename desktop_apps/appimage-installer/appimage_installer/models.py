"""Data models for AppImage inspection, installation planning, and step reporting."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Optional


class StepStatus(str, Enum):
    """Execution outcome for a single installation step."""

    SUCCESS = "success"
    WARNING = "warning"
    SKIPPED = "skipped"
    FAILED = "failed"


@dataclass(frozen=True)
class InstallPaths:
    """Target filesystem paths derived from user home / XDG directories."""

    home_dir: Path
    applications_dir: Path
    desktop_dir: Path
    xdg_data_dir: Path
    desktop_entries_dir: Path
    icons_hicolor_dir: Path
    icons_256_apps_dir: Path
    icons_scalable_apps_dir: Path

    @classmethod
    def from_environment(
        cls,
        home_dir: Optional[Path] = None,
        xdg_data_home: Optional[Path] = None,
        desktop_dir: Optional[Path] = None,
    ) -> "InstallPaths":
        """Build user install paths from standard home and XDG locations."""
        home = (home_dir or Path.home()).expanduser().resolve()
        xdg_data = (
            xdg_data_home
            if xdg_data_home is not None
            else Path(os.environ.get("XDG_DATA_HOME") or (home / ".local" / "share"))
        ).expanduser()
        desk = (desktop_dir or (home / "Desktop")).expanduser()
        hicolor = xdg_data / "icons" / "hicolor"
        return cls(
            home_dir=home,
            applications_dir=home / "Applications",
            desktop_dir=desk,
            xdg_data_dir=xdg_data,
            desktop_entries_dir=xdg_data / "applications",
            icons_hicolor_dir=hicolor,
            icons_256_apps_dir=hicolor / "256x256" / "apps",
            icons_scalable_apps_dir=hicolor / "scalable" / "apps",
        )


@dataclass(frozen=True)
class InstallPlan:
    """Resolved installation plan previewed before execution."""

    source_appimage: Path
    app_name: str
    slug: str
    target_dir: Path
    target_appimage: Path
    icon_dir_256: Path
    icon_dir_scalable: Path
    app_menu_desktop_file: Path
    desktop_shortcut_file: Path


@dataclass
class ExtractedMetadata:
    """Metadata and best icon extracted from inside an AppImage."""

    used_fallback: bool = False
    icon_source_path: Optional[Path] = None
    icon_extension: str = ".png"
    desktop_name: Optional[str] = None
    desktop_comment: Optional[str] = None
    desktop_categories: Optional[str] = None
    desktop_wm_class: Optional[str] = None
    extraction_method: str = ""
    logs: list[str] = field(default_factory=list)


@dataclass
class InstallStepResult:
    """Outcome and detailed logs for one phase of installation."""

    key: str
    title: str
    status: StepStatus
    message: str
    details: list[str] = field(default_factory=list)


@dataclass
class InstallResult:
    """Full installation report returned by the core installer."""

    plan: InstallPlan
    success: bool
    steps: list[InstallStepResult] = field(default_factory=list)
    installed_appimage: Optional[Path] = None
    installed_icon: Optional[Path] = None
    installed_desktop_entries: list[Path] = field(default_factory=list)
    used_fallback_icon: bool = False
    error_message: Optional[str] = None

    def format_log(self) -> str:
        """Render a human-readable multi-line installation log."""
        lines: list[str] = [
            f"App Name: {self.plan.app_name}",
            f"Slug: {self.plan.slug}",
            f"Source: {self.plan.source_appimage}",
            f"Target Binary: {self.plan.target_appimage}",
            "",
        ]
        for idx, step in enumerate(self.steps, start=1):
            lines.append(
                f"[{idx}] {step.title} — {step.status.value.upper()}: {step.message}"
            )
            for detail in step.details:
                lines.append(f"    {detail}")
        if self.error_message:
            lines.extend(["", f"ERROR: {self.error_message}"])
        return "\n".join(lines)
