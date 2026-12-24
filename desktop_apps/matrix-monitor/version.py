"""Application version and GitHub update manifest constants."""

from __future__ import annotations

APP_VERSION = "1.0.0"
GITHUB_OWNER = "andranik136"
GITHUB_REPO = "andranik136.github.io"

MANIFEST_URLS: tuple[str, ...] = (
    f"https://{GITHUB_OWNER}.github.io/desktop_apps/matrix-monitor/version.json",
    f"https://raw.githubusercontent.com/{GITHUB_OWNER}/{GITHUB_REPO}/main/desktop_apps/matrix-monitor/version.json",
)
