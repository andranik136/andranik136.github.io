"""App name derivation, sanitization, slug generation, and install planning."""

from __future__ import annotations

import re
import unicodedata
from pathlib import Path

from .models import InstallPaths, InstallPlan

_ARCH_TOKENS = {
    "x86_64",
    "x86-64",
    "x64",
    "amd64",
    "arm64",
    "aarch64",
    "armv7l",
    "armhf",
    "i386",
    "i686",
    "ia32",
    "x86",
    "universal",
    "noarch",
}

_META_TOKENS = {
    "linux",
    "appimage",
    "gnu",
    "glibc",
    "musl",
    "conda",
    "portable",
    "stable",
    "beta",
    "alpha",
    "rc",
    "dev",
    "nightly",
    "snapshot",
    "latest",
    "release",
    "build",
    "bin",
    "binary",
    "qt5",
    "qt6",
    "gtk3",
    "gtk4",
    "wayland",
    "x11",
    "electron",
}

_VERSION_RE = re.compile(
    r"^(?:v?\d+(?:\.\d+)+(?:[-._]?(?:alpha|beta|rc|dev|post|pre)\d*)?|v\d+)$",
    re.IGNORECASE,
)
_DATE_OR_HASH_BUILD_RE = re.compile(
    r"^(?:\d{6,8}[a-z0-9]*|[0-9a-f]{7,})$",
    re.IGNORECASE,
)
_PY_TAG_RE = re.compile(r"^py\d{2,3}$", re.IGNORECASE)
_RC_TAG_RE = re.compile(r"^(?:rc|beta|alpha|pre|post)\d+$", re.IGNORECASE)


def is_appimage_filename(path: str | Path) -> bool:
    """Return True if the filename ends with .AppImage (case-insensitive)."""
    return Path(path).name.lower().endswith(".appimage")


def _is_noise_token(token: str) -> bool:
    low = token.lower()
    if low in _ARCH_TOKENS or low in _META_TOKENS:
        return True
    if _VERSION_RE.match(token):
        return True
    if _PY_TAG_RE.match(token) or _RC_TAG_RE.match(token):
        return True
    return False


def _is_version_boundary(token: str) -> bool:
    """Tokens that reliably mark the beginning of trailing version/build metadata."""
    low = token.lower()
    if _VERSION_RE.match(token):
        return True
    if low in _ARCH_TOKENS or low in {"linux", "appimage", "build", "conda"}:
        return True
    if _PY_TAG_RE.match(token):
        return True
    return False


def derive_app_name(path_or_filename: str | Path) -> str:
    """Derive a clean human-readable application name from a .AppImage filename."""
    name = Path(path_or_filename).name
    if name.lower().endswith(".appimage"):
        name = name[: -len(".appimage")]
    name = name.strip()
    if not name:
        return "AppImage App"

    # Split attached architecture/meta suffixes like "LibreWolf.x86_64" before splitting underscores
    name = re.sub(r"\.(x86[-_]64|amd64|arm64|aarch64|i[36]86|linux)\b", r" \1", name, flags=re.IGNORECASE)

    # Normalize separators to spaces while preserving dotted version numbers first.
    raw_tokens = [tok for tok in re.split(r"[-_\s]+", name) if tok]

    # Split attached architecture suffixes like "LibreWolf.x86_64" or "App.linux"
    tokens: list[str] = []
    for tok in raw_tokens:
        if "." in tok and not _VERSION_RE.match(tok):
            parts = [p for p in tok.split(".") if p]
            # Keep dotted product names unless trailing parts are arch/os/version noise
            expanded: list[str] = []
            for idx, part in enumerate(parts):
                if idx > 0 and (
                    part.lower() in _ARCH_TOKENS
                    or part.lower() in _META_TOKENS
                    or _VERSION_RE.match(".".join(parts[idx:]))
                ):
                    expanded.extend(parts[idx:])
                    break
                expanded.append(part)
            else:
                expanded = [tok]
            if len(expanded) > 1 and expanded[0] != tok:
                # Re-join prefix dots if any remained before the noise part
                prefix_end = len(parts) - (len(expanded) - 1)
                prefix = " ".join(parts[:prefix_end])
                tokens.extend([p for p in prefix.split() if p])
                tokens.extend(expanded[1:])
                continue
        tokens.append(tok)

    # Trim everything from the first clear version/arch/build boundary if at least one word precedes it.
    for idx, tok in enumerate(tokens):
        if idx >= 1 and _is_version_boundary(tok):
            tokens = tokens[:idx]
            break

    # Strip any remaining trailing noise tokens (single build numbers, hashes, archs, etc.).
    while len(tokens) > 1 and (
        _is_noise_token(tokens[-1])
        or _DATE_OR_HASH_BUILD_RE.match(tokens[-1])
        or (tokens[-1].isdigit() and len(tokens[-1]) >= 2)
    ):
        tokens.pop()

    # Strip a single trailing numeric revision only if multiple tokens remain and it looks like "-2" before a version
    if not tokens:
        cleaned = re.sub(r"[-_.]+", " ", name).strip()
        return sanitize_app_name(cleaned)

    joined = " ".join(tokens).strip()
    if joined.islower():
        joined = " ".join(word.capitalize() for word in joined.split())
    return sanitize_app_name(joined)


def sanitize_app_name(name: str) -> str:
    """Sanitize a user-editable app name so it is safe as a directory name and .desktop Name."""
    # Remove control characters and path separators
    cleaned = "".join(ch if ch.isprintable() else " " for ch in name)
    cleaned = cleaned.replace("/", "-").replace("\\", "-")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if cleaned in {"", ".", ".."}:
        return "AppImage App"
    return cleaned


def slugify_app_name(app_name: str) -> str:
    """Generate a lowercase freedesktop-safe slug for icon and .desktop filenames."""
    normalized = unicodedata.normalize("NFKD", app_name)
    ascii_text = normalized.encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", ascii_text.lower()).strip("-")
    if not slug:
        return "appimage-app"
    # Ensure slug does not start with a digit-only oddity? Actually digits are valid in icon/desktop names.
    return slug


def build_install_plan(
    source_appimage: Path,
    app_name: str,
    paths: InstallPaths | None = None,
) -> InstallPlan:
    """Build the full target path plan for a given source AppImage and app name."""
    resolved_paths = paths or InstallPaths.from_environment()
    safe_name = sanitize_app_name(app_name)
    slug = slugify_app_name(safe_name)
    src = source_appimage.expanduser()
    target_dir = resolved_paths.applications_dir / safe_name
    target_appimage = target_dir / src.name
    return InstallPlan(
        source_appimage=src,
        app_name=safe_name,
        slug=slug,
        target_dir=target_dir,
        target_appimage=target_appimage,
        icon_dir_256=resolved_paths.icons_256_apps_dir,
        icon_dir_scalable=resolved_paths.icons_scalable_apps_dir,
        app_menu_desktop_file=resolved_paths.desktop_entries_dir / f"{slug}.desktop",
        desktop_shortcut_file=resolved_paths.desktop_dir / f"{slug}.desktop",
    )
