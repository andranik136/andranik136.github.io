"""AppImage extraction (--appimage-extract without FUSE), icon selection, and fallback icon generation."""

from __future__ import annotations

import configparser
import os
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from .models import ExtractedMetadata

try:
    from PIL import Image, ImageDraw
except ImportError:  # pragma: no cover - Pillow is standard on Bazzite, but SVG fallback still works
    Image = None  # type: ignore[assignment]
    ImageDraw = None  # type: ignore[assignment]

_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_SQUASHFS_MAGIC = b"hsqs"


@dataclass
class _IconCandidate:
    path: Path
    fmt: str  # "png" or "svg"
    score: int
    width: int = 0
    height: int = 0
    reason: str = ""


def _safe_resolve(candidate: Path, root: Path) -> Optional[Path]:
    """Resolve symlinks strictly inside `root`; return None if missing or escaping root."""
    try:
        resolved_root = root.resolve(strict=True)
        resolved = candidate.resolve(strict=True)
        resolved.relative_to(resolved_root)
    except (OSError, ValueError):
        return None
    if not resolved.is_file():
        return None
    return resolved


def _detect_icon_format(path: Path) -> tuple[Optional[str], int, int]:
    """Verify whether `path` is a valid PNG or SVG and return (fmt, width, height)."""
    try:
        with path.open("rb") as fh:
            head = fh.read(4096)
    except OSError:
        return None, 0, 0

    if head.startswith(_PNG_MAGIC):
        if Image is not None:
            try:
                with Image.open(path) as img:
                    w, h = img.size
                if w > 0 and h > 0:
                    return "png", int(w), int(h)
            except Exception:
                return None, 0, 0
        # Minimal PNG IHDR fallback if Pillow is absent
        if len(head) >= 24 and head[12:16] == b"IHDR":
            w = int.from_bytes(head[16:20], "big")
            h = int.from_bytes(head[20:24], "big")
            if w > 0 and h > 0:
                return "png", w, h
        return None, 0, 0

    suffix = path.suffix.lower()
    if suffix == ".svg" or b"<svg" in head.lower():
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return None, 0, 0
        if "<svg" in text.lower():
            return "svg", 256, 256

    return None, 0, 0


def _parse_desktop_metadata(root: Path) -> dict[str, str]:
    """Read basic metadata from the AppImage's internal .desktop file if present."""
    desktop_files: list[Path] = []
    desktop_files.extend(sorted(root.glob("*.desktop")))
    apps_dir = root / "usr" / "share" / "applications"
    if apps_dir.is_dir():
        desktop_files.extend(sorted(apps_dir.glob("*.desktop")))

    for candidate in desktop_files:
        resolved = _safe_resolve(candidate, root)
        if resolved is None:
            continue
        parser = configparser.RawConfigParser(strict=False, interpolation=None)
        parser.optionxform = str  # type: ignore[assignment]
        try:
            parser.read(resolved, encoding="utf-8")
        except Exception:
            continue
        if not parser.has_section("Desktop Entry"):
            continue
        section = parser["Desktop Entry"]
        result: dict[str, str] = {}
        for key in ("Name", "Icon", "Comment", "Categories", "StartupWMClass"):
            val = section.get(key, "").strip()
            if val:
                result[key] = val
        if result:
            return result
    return {}


def _score_icon(
    path: Path,
    root: Path,
    fmt: str,
    width: int,
    height: int,
    desktop_icon_name: Optional[str],
    is_diricon: bool,
) -> tuple[int, str]:
    """Compute a suitability score for an extracted icon candidate."""
    rel = path.relative_to(root.resolve())
    rel_str = rel.as_posix().lower()
    stem = path.stem.lower()
    score = 0
    reasons: list[str] = []

    if is_diricon:
        score += 500
        reasons.append(".DirIcon")

    if len(rel.parts) == 1:
        score += 250
        reasons.append("root")

    if desktop_icon_name:
        target = Path(desktop_icon_name).stem.lower()
        if stem == target:
            score += 400
            reasons.append(f"matches Icon={desktop_icon_name}")

    if "hicolor" in rel_str and "/apps/" in rel_str:
        score += 180
        reasons.append("hicolor/apps")
    elif "/pixmaps/" in rel_str:
        score += 100
        reasons.append("pixmaps")

    if "symbolic" in stem or "/symbolic/" in rel_str:
        score -= 300
        reasons.append("symbolic-penalty")

    if fmt == "svg":
        score += 260
        reasons.append("svg")
    else:
        max_dim = max(width, height)
        if max_dim == 256:
            score += 280
        elif max_dim >= 256:
            score += 250
        elif max_dim >= 128:
            score += 200
        elif max_dim >= 64:
            score += 120
        else:
            score += max_dim
        reasons.append(f"{width}x{height} png")

    return score, ", ".join(reasons)


def _find_best_icon(root: Path, desktop_icon_name: Optional[str]) -> Optional[_IconCandidate]:
    """Search extracted `squashfs-root` for the highest-scoring PNG or SVG icon."""
    resolved_root = root.resolve()
    seen: set[Path] = set()
    candidates: list[_IconCandidate] = []

    def inspect_path(raw_path: Path, is_diricon: bool = False) -> None:
        resolved = _safe_resolve(raw_path, resolved_root)
        if resolved is None or resolved in seen:
            return
        seen.add(resolved)
        fmt, w, h = _detect_icon_format(resolved)
        if fmt is None:
            return
        score, reason = _score_icon(
            resolved, resolved_root, fmt, w, h, desktop_icon_name, is_diricon
        )
        candidates.append(
            _IconCandidate(
                path=resolved,
                fmt=fmt,
                score=score,
                width=w,
                height=h,
                reason=reason,
            )
        )

    # 1. .DirIcon at root
    inspect_path(root / ".DirIcon", is_diricon=True)

    # 2. Root-level image files
    for pattern in ("*.svg", "*.png"):
        for p in sorted(root.glob(pattern)):
            inspect_path(p)

    # 3. Standard icon directories
    search_dirs = [
        root / "usr" / "share" / "icons",
        root / "share" / "icons",
        root / "usr" / "share" / "pixmaps",
        root / "share" / "pixmaps",
    ]
    for base in search_dirs:
        if not base.is_dir():
            continue
        for dirpath, _dirnames, filenames in os.walk(base, followlinks=False):
            dp = Path(dirpath)
            for fname in sorted(filenames):
                if fname.lower().endswith((".svg", ".png")):
                    inspect_path(dp / fname)

    if not candidates:
        return None
    candidates.sort(key=lambda c: (c.score, c.width * c.height), reverse=True)
    return candidates[0]


def _extract_with_appimage_flag(
    appimage_path: Path,
    workdir: Path,
    timeout_seconds: int = 60,
) -> tuple[Optional[Path], list[str]]:
    """Run `<appimage> --appimage-extract` in an isolated temp dir (works without FUSE)."""
    logs: list[str] = []
    env = os.environ.copy()
    env.pop("APPIMAGE_EXTRACT_AND_RUN", None)

    try:
        proc = subprocess.run(
            [str(appimage_path), "--appimage-extract"],
            cwd=str(workdir),
            env=env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout_seconds,
        )
    except subprocess.TimeoutExpired:
        logs.append(f"--appimage-extract timed out after {timeout_seconds}s")
        return None, logs
    except OSError as exc:
        logs.append(f"Failed to invoke --appimage-extract: {exc}")
        return None, logs

    logs.append(f"--appimage-extract exited with code {proc.returncode}")
    if proc.stderr:
        err_lines = proc.stderr.strip().splitlines()[:6]
        logs.extend(f"stderr: {line}" for line in err_lines)

    squashfs_root = workdir / "squashfs-root"
    if proc.returncode == 0 and squashfs_root.is_dir():
        return squashfs_root, logs

    # Some AppImages create squashfs-root even if a warning occurred; still check if non-empty
    if squashfs_root.is_dir() and any(squashfs_root.iterdir()):
        return squashfs_root, logs
    return None, logs


def _find_squashfs_offset(appimage_path: Path, max_scan_bytes: int = 4 * 1024 * 1024) -> Optional[int]:
    """Scan the AppImage header/ELF payload for an embedded SquashFS superblock (`hsqs`)."""
    try:
        with appimage_path.open("rb") as fh:
            chunk = fh.read(max_scan_bytes)
    except OSError:
        return None
    idx = chunk.find(_SQUASHFS_MAGIC)
    if idx > 0:
        return idx
    return None


def _extract_with_unsquashfs(
    appimage_path: Path,
    workdir: Path,
    timeout_seconds: int = 60,
) -> tuple[Optional[Path], list[str]]:
    """Fallback extraction via `unsquashfs -o <offset>` when --appimage-extract fails."""
    logs: list[str] = []
    unsquashfs = shutil.which("unsquashfs")
    if not unsquashfs:
        logs.append("unsquashfs not available for fallback extraction")
        return None, logs

    offset = _find_squashfs_offset(appimage_path)
    if offset is None:
        logs.append("No embedded SquashFS magic ('hsqs') found in first 4 MiB")
        return None, logs

    dest = workdir / "squashfs-root"
    try:
        proc = subprocess.run(
            [
                unsquashfs,
                "-n",
                "-f",
                "-o",
                str(offset),
                "-d",
                str(dest),
                str(appimage_path),
            ],
            cwd=str(workdir),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout_seconds,
        )
    except (subprocess.TimeoutExpired, OSError) as exc:
        logs.append(f"unsquashfs fallback failed: {exc}")
        return None, logs

    logs.append(f"unsquashfs -o {offset} exited with code {proc.returncode}")
    if dest.is_dir() and any(dest.iterdir()):
        return dest, logs
    return None, logs


def generate_fallback_icon(dest_dir: Path, slug: str, app_name: str) -> Path:
    """Create a crisp 256x256 fallback icon in `dest_dir/<slug>.png` (or `.svg` if Pillow missing)."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    if Image is not None and ImageDraw is not None:
        out_path = dest_dir / f"{slug}.png"
        size = 256
        img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        draw = ImageDraw.Draw(img)

        # Outer rounded card
        draw.rounded_rectangle(
            [16, 16, size - 16, size - 16],
            radius=48,
            fill=(24, 34, 56, 255),
            outline=(72, 168, 224, 255),
            width=6,
        )
        # Inner accent diamond / package cube
        draw.rounded_rectangle(
            [62, 62, size - 62, size - 62],
            radius=28,
            fill=(34, 58, 92, 255),
            outline=(110, 205, 255, 220),
            width=4,
        )
        # Stylized package/arrow emblem
        cx = size // 2
        draw.polygon(
            [(cx, 84), (172, 110), (cx, 136), (84, 110)],
            fill=(116, 214, 255, 255),
        )
        draw.polygon(
            [(84, 116), (cx - 3, 142), (cx - 3, 184), (84, 158)],
            fill=(68, 152, 214, 255),
        )
        draw.polygon(
            [(172, 116), (cx + 3, 142), (cx + 3, 184), (172, 158)],
            fill=(92, 184, 238, 255),
        )

        img.save(out_path, format="PNG")
        return out_path

    # Pure SVG fallback if Pillow is unavailable
    out_svg = dest_dir / f"{slug}.svg"
    initial = (app_name.strip()[:1] or "A").upper()
    svg_content = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <rect x="16" y="16" width="224" height="224" rx="48" fill="#182238" stroke="#48a8e0" stroke-width="6"/>
  <rect x="58" y="58" width="140" height="140" rx="28" fill="#223a5c" stroke="#6ecdff" stroke-width="4"/>
  <text x="128" y="152" text-anchor="middle" font-family="sans-serif" font-size="84" font-weight="bold" fill="#74d6ff">{initial}</text>
</svg>
"""
    out_svg.write_text(svg_content, encoding="utf-8")
    return out_svg


def extract_and_install_icon(
    appimage_path: Path,
    icon_dir_256: Path,
    icon_dir_scalable: Path,
    slug: str,
    app_name: str,
    timeout_seconds: int = 60,
) -> tuple[Path, ExtractedMetadata]:
    """
    Extract metadata and best icon from `appimage_path` (using `--appimage-extract`)
    and install it into `~/.local/share/icons/hicolor/256x256/apps/<slug>.(png|svg)`.
    """
    metadata = ExtractedMetadata()
    icon_dir_256.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="appimage-extract-") as tmp:
        workdir = Path(tmp)
        squashfs_root, logs = _extract_with_appimage_flag(
            appimage_path, workdir, timeout_seconds=timeout_seconds
        )
        metadata.logs.extend(logs)
        if squashfs_root is not None:
            metadata.extraction_method = "--appimage-extract"
        else:
            squashfs_root, fb_logs = _extract_with_unsquashfs(
                appimage_path, workdir, timeout_seconds=timeout_seconds
            )
            metadata.logs.extend(fb_logs)
            if squashfs_root is not None:
                metadata.extraction_method = "unsquashfs"

        if squashfs_root is not None:
            desktop_info = _parse_desktop_metadata(squashfs_root)
            metadata.desktop_name = desktop_info.get("Name")
            metadata.desktop_comment = desktop_info.get("Comment")
            metadata.desktop_categories = desktop_info.get("Categories")
            metadata.desktop_wm_class = desktop_info.get("StartupWMClass")

            best = _find_best_icon(squashfs_root, desktop_info.get("Icon"))
            if best is not None:
                ext = ".svg" if best.fmt == "svg" else ".png"
                metadata.icon_source_path = best.path
                metadata.icon_extension = ext
                metadata.used_fallback = False
                metadata.logs.append(
                    f"Selected icon ({best.reason}, score={best.score}): {best.path.name}"
                )

                # Remove any stale sibling icon of the opposite extension for this slug
                other_ext = ".png" if ext == ".svg" else ".svg"
                stale_256 = icon_dir_256 / f"{slug}{other_ext}"
                if stale_256.exists():
                    stale_256.unlink()

                dest_256 = icon_dir_256 / f"{slug}{ext}"
                shutil.copy2(best.path, dest_256)

                # Also place SVG in scalable/apps so all freedesktop/Qt icon lookups resolve cleanly
                scalable_svg = icon_dir_scalable / f"{slug}.svg"
                if ext == ".svg":
                    icon_dir_scalable.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(best.path, scalable_svg)
                elif scalable_svg.exists():
                    scalable_svg.unlink()
                return dest_256, metadata

            metadata.logs.append("No usable PNG or SVG icon found inside extracted AppImage")
        else:
            metadata.logs.append("AppImage extraction failed; generating fallback icon")

    # Fallback path
    metadata.used_fallback = True
    fallback_path = generate_fallback_icon(icon_dir_256, slug, app_name)
    metadata.icon_extension = fallback_path.suffix
    if fallback_path.suffix == ".png":
        stale_scalable = icon_dir_scalable / f"{slug}.svg"
        if stale_scalable.exists():
            stale_scalable.unlink()
        stale_256_svg = icon_dir_256 / f"{slug}.svg"
        if stale_256_svg.exists():
            stale_256_svg.unlink()
    metadata.logs.append(f"Generated fallback icon: {fallback_path}")
    return fallback_path, metadata
