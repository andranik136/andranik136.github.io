"""KDE Wayland display aspect-ratio preset controller backed by kscreen-doctor."""

from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Literal

logger = logging.getLogger("bazzite_remote.display")

DisplayPresetId = Literal["native", "ipad", "iphone_landscape", "iphone_portrait"]

_ROTATION_INT_TO_NAME: dict[int, str] = {
    1: "none",
    2: "left",
    4: "inverted",
    8: "right",
}

_PRESET_LABELS: dict[str, tuple[str, str]] = {
    "native": ("Native", "Host"),
    "ipad": ("iPad", "4:3"),
    "iphone_landscape": ("iPhone Wide", "16:9"),
    "iphone_portrait": ("iPhone Tall", "9:16"),
}


def _rotation_name(value: Any) -> str:
    if isinstance(value, int):
        return _ROTATION_INT_TO_NAME.get(value, "none")
    if isinstance(value, str) and value in ("none", "left", "right", "inverted"):
        return value
    return "none"


def _is_portrait_rotation(rotation: str) -> bool:
    return rotation in ("left", "right")


def _format_scale(scale: float) -> str:
    rounded = round(float(scale), 2)
    if abs(rounded - round(rounded)) < 0.005:
        return str(int(round(rounded)))
    return f"{rounded:.2f}".rstrip("0").rstrip(".")


def _effective_size(width: int, height: int, rotation: str) -> tuple[int, int]:
    if _is_portrait_rotation(rotation):
        return height, width
    return width, height


def _pick_primary_output(outputs: list[dict[str, Any]]) -> dict[str, Any] | None:
    active = [o for o in outputs if o.get("connected") and o.get("enabled")]
    if not active:
        return None
    active.sort(key=lambda o: (int(o.get("priority", 99)), int(o.get("id", 99))))
    return active[0]


def _pick_best_mode(
    modes: list[dict[str, Any]],
    target_aspect: float,
    tolerance: float,
) -> dict[str, Any] | None:
    """Pick the highest-resolution mode (>=50 Hz preferred) closest to target_aspect."""
    candidates: list[tuple[int, float, int, dict[str, Any]]] = []
    for mode in modes:
        size = mode.get("size") or {}
        w = int(size.get("width") or 0)
        h = int(size.get("height") or 0)
        if w <= 0 or h <= 0:
            continue
        aspect = w / h
        diff = abs(aspect - target_aspect)
        if diff > tolerance:
            continue
        refresh = float(mode.get("refreshRate") or 0.0)
        high_hz = 1 if refresh >= 50.0 else 0
        # Prefer >=50Hz, then closer aspect ratio (bucketed to 0.02), then larger area.
        area = w * h
        candidates.append((high_hz, -round(diff, 2), area, mode))

    if not candidates:
        return None
    candidates.sort(key=lambda item: (item[0], item[1], item[2]), reverse=True)
    return candidates[0][3]


class DisplayManager:
    """Thread-safe KDE Wayland display resolution/rotation preset manager."""

    def __init__(self, config_dir: Path) -> None:
        self._config_dir = Path(config_dir)
        self._restore_file = self._config_dir / "display_restore.json"
        self._lock = threading.Lock()
        self._active_preset: DisplayPresetId | Literal["custom"] = "native"
        self._auto_restore = True
        self._max_hz_cache: tuple[float, int] = (0.0, 60)
        self._outputs_cache: tuple[float, dict[str, Any] | None] = (0.0, None)

    def get_max_refresh_rate(self) -> int:
        """Return the active display's refresh rate (60..120 Hz), cached for 30s."""
        now = time.monotonic()
        cached_at, cached_hz = self._max_hz_cache
        if cached_at > 0.0 and (now - cached_at) < 30.0:
            return cached_hz

        hz = 60
        data = self._run_kscreen_json()
        if data:
            output = _pick_primary_output(data.get("outputs") or [])
            if output:
                modes = output.get("modes") or []
                cur_id = str(output.get("currentModeId") or "")
                cur_mode = next((m for m in modes if str(m.get("id")) == cur_id), None)
                rates = [float((cur_mode or {}).get("refreshRate") or 0.0)]
                rates.extend(float(m.get("refreshRate") or 0.0) for m in modes)
                best = max(rates) if rates else 60.0
                hz = max(60, min(120, int(round(best))))

        self._max_hz_cache = (now, hz)
        return hz

    def _run_kscreen_json(self) -> dict[str, Any] | None:
        if not shutil.which("kscreen-doctor"):
            return None
        try:
            res = subprocess.run(
                ["kscreen-doctor", "-j"],
                capture_output=True,
                text=True,
                timeout=5.0,
                check=False,
            )
            if res.returncode != 0 or not res.stdout.strip():
                logger.warning("kscreen-doctor -j failed (rc=%s): %s", res.returncode, res.stderr.strip())
                return None
            return json.loads(res.stdout)
        except Exception as exc:
            logger.warning("Failed to query kscreen-doctor -j: %s", exc)
            return None

    def _load_restore(self) -> dict[str, Any] | None:
        if not self._restore_file.is_file():
            return None
        try:
            data = json.loads(self._restore_file.read_text(encoding="utf-8"))
            if isinstance(data, dict) and data.get("output_name") and data.get("mode_id"):
                return data
        except Exception as exc:
            logger.debug("Could not read display_restore.json: %s", exc)
        return None

    def _save_restore(self, state: dict[str, Any]) -> None:
        try:
            self._config_dir.mkdir(parents=True, exist_ok=True)
            fd = os.open(
                self._restore_file,
                os.O_WRONLY | os.O_CREAT | os.O_TRUNC,
                0o600,
            )
            try:
                os.write(fd, json.dumps(state, indent=2).encode("utf-8"))
            finally:
                os.close(fd)
            os.chmod(self._restore_file, 0o600)
        except Exception as exc:
            logger.warning("Failed to persist display_restore.json: %s", exc)

    def _clear_restore(self) -> None:
        try:
            if self._restore_file.exists():
                self._restore_file.unlink()
        except OSError as exc:
            logger.debug("Could not remove display_restore.json: %s", exc)

    def _current_output_state(self, output: dict[str, Any]) -> dict[str, Any]:
        modes = output.get("modes") or []
        cur_id = str(output.get("currentModeId") or "")
        cur_mode = next((m for m in modes if str(m.get("id")) == cur_id), None)
        size = (cur_mode or {}).get("size") or output.get("size") or {}
        width = int(size.get("width") or 0)
        height = int(size.get("height") or 0)
        rotation = _rotation_name(output.get("rotation"))
        scale = float(output.get("scale") or 1.0)
        return {
            "output_name": str(output.get("name") or ""),
            "mode_id": cur_id,
            "width": width,
            "height": height,
            "rotation": rotation,
            "scale": scale,
        }

    def _build_preset_targets(
        self,
        output: dict[str, Any],
        saved_native: dict[str, Any] | None,
    ) -> dict[DisplayPresetId, dict[str, Any]]:
        modes = output.get("modes") or []
        current = self._current_output_state(output)

        if saved_native and saved_native.get("output_name") == current["output_name"]:
            native_mode_id = str(saved_native["mode_id"])
            native_mode = next((m for m in modes if str(m.get("id")) == native_mode_id), None)
            native_w = int((native_mode or {}).get("size", {}).get("width") or saved_native.get("width") or current["width"])
            native_h = int((native_mode or {}).get("size", {}).get("height") or saved_native.get("height") or current["height"])
            native_rot = _rotation_name(saved_native.get("rotation", "none"))
            native_scale = float(saved_native.get("scale") or 1.0)
        else:
            pref_ids = [str(x) for x in (output.get("preferredModes") or [])]
            pref_mode = next((m for m in modes if str(m.get("id")) in pref_ids), None)
            if pref_mode is not None:
                native_mode_id = str(pref_mode["id"])
                native_w = int((pref_mode.get("size") or {}).get("width") or current["width"])
                native_h = int((pref_mode.get("size") or {}).get("height") or current["height"])
            else:
                native_mode_id = current["mode_id"]
                native_w = current["width"]
                native_h = current["height"]
            native_rot = "none"
            native_scale = current["scale"]

        targets: dict[DisplayPresetId, dict[str, Any]] = {
            "native": {
                "mode_id": native_mode_id,
                "mode_width": native_w,
                "mode_height": native_h,
                "rotation": native_rot,
                "scale": native_scale,
            }
        }

        ipad_mode = _pick_best_mode(modes, 4.0 / 3.0, 0.15)
        if ipad_mode is not None:
            s = ipad_mode["size"]
            targets["ipad"] = {
                "mode_id": str(ipad_mode["id"]),
                "mode_width": int(s["width"]),
                "mode_height": int(s["height"]),
                "rotation": "none",
                "scale": native_scale,
            }

        wide_mode = _pick_best_mode(modes, 16.0 / 9.0, 0.25)
        if wide_mode is not None:
            s = wide_mode["size"]
            targets["iphone_landscape"] = {
                "mode_id": str(wide_mode["id"]),
                "mode_width": int(s["width"]),
                "mode_height": int(s["height"]),
                "rotation": "none",
                "scale": native_scale,
            }
            targets["iphone_portrait"] = {
                "mode_id": str(wide_mode["id"]),
                "mode_width": int(s["width"]),
                "mode_height": int(s["height"]),
                "rotation": "left",
                "scale": max(native_scale, 1.25),
            }

        return targets

    def _detect_active_preset(
        self,
        current: dict[str, Any],
        targets: dict[DisplayPresetId, dict[str, Any]],
    ) -> DisplayPresetId | Literal["custom"]:
        for preset_id in ("native", "ipad", "iphone_landscape", "iphone_portrait"):
            target = targets.get(preset_id)
            if not target:
                continue
            if (
                current["mode_id"] == target["mode_id"]
                and current["rotation"] == target["rotation"]
            ):
                return preset_id
        return "custom"

    def _serialize_state(
        self,
        data: dict[str, Any] | None,
        override_size: tuple[int, int] | None = None,
        override_preset: DisplayPresetId | Literal["custom"] | None = None,
        override_rotation: str | None = None,
        override_scale: float | None = None,
    ) -> dict[str, Any]:
        if not data:
            return {
                "available": False,
                "output_name": None,
                "current_width": None,
                "current_height": None,
                "current_scale": None,
                "current_rotation": None,
                "active_preset": "custom",
                "auto_restore": self._auto_restore,
                "presets": [],
            }

        output = _pick_primary_output(data.get("outputs") or [])
        if output is None:
            return {
                "available": False,
                "output_name": None,
                "current_width": None,
                "current_height": None,
                "current_scale": None,
                "current_rotation": None,
                "active_preset": "custom",
                "auto_restore": self._auto_restore,
                "presets": [],
            }

        saved_native = self._load_restore()
        current = self._current_output_state(output)
        targets = self._build_preset_targets(output, saved_native)
        detected = self._detect_active_preset(current, targets)
        active = override_preset if override_preset is not None else detected
        self._active_preset = active

        rot = override_rotation if override_rotation is not None else current["rotation"]
        scale = override_scale if override_scale is not None else current["scale"]
        if override_size is not None:
            eff_w, eff_h = override_size
        else:
            eff_w, eff_h = _effective_size(current["width"], current["height"], rot)

        presets: list[dict[str, Any]] = []
        for preset_id in ("native", "ipad", "iphone_landscape", "iphone_portrait"):
            label, aspect_label = _PRESET_LABELS[preset_id]
            target = targets.get(preset_id)
            if not target:
                continue
            pw, ph = _effective_size(target["mode_width"], target["mode_height"], target["rotation"])
            presets.append(
                {
                    "id": preset_id,
                    "label": label,
                    "aspect_label": aspect_label,
                    "width": pw,
                    "height": ph,
                    "rotation": target["rotation"],
                    "scale": round(float(target["scale"]), 2),
                }
            )

        return {
            "available": True,
            "output_name": current["output_name"],
            "current_width": eff_w,
            "current_height": eff_h,
            "current_scale": round(float(scale), 2),
            "current_rotation": rot,
            "active_preset": active,
            "auto_restore": self._auto_restore,
            "presets": presets,
        }

    def get_presets(self) -> dict[str, Any]:
        with self._lock:
            data = self._run_kscreen_json()
            return self._serialize_state(data)

    def set_auto_restore(self, enabled: bool) -> dict[str, Any]:
        with self._lock:
            self._auto_restore = bool(enabled)
            data = self._run_kscreen_json()
            return self._serialize_state(data)

    def apply_preset(
        self,
        preset_id: DisplayPresetId,
        auto_restore: bool | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            if auto_restore is not None:
                self._auto_restore = bool(auto_restore)

            data = self._run_kscreen_json()
            if not data:
                raise RuntimeError("kscreen-doctor is unavailable or could not access the KDE Wayland display.")

            output = _pick_primary_output(data.get("outputs") or [])
            if output is None:
                raise RuntimeError("No active display output was found.")

            saved_native = self._load_restore()
            current = self._current_output_state(output)
            targets = self._build_preset_targets(output, saved_native)
            target = targets.get(preset_id)
            if target is None:
                raise ValueError(f"Preset '{preset_id}' is not supported by {current['output_name']}.")

            # Save original native state before leaving native mode.
            if preset_id != "native" and saved_native is None:
                self._save_restore(current)

            output_name = current["output_name"]
            cmd = [
                "kscreen-doctor",
                f"output.{output_name}.mode.{target['mode_id']}",
                f"output.{output_name}.rotation.{target['rotation']}",
                f"output.{output_name}.scale.{_format_scale(target['scale'])}",
            ]
            logger.info("Applying display preset '%s': %s", preset_id, " ".join(cmd))
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=8.0, check=False)
            if res.returncode != 0:
                detail = res.stderr.strip() or res.stdout.strip() or f"exit code {res.returncode}"
                raise RuntimeError(f"Failed to switch display mode: {detail}")

            if preset_id == "native":
                self._clear_restore()
            self._active_preset = preset_id

            eff_size = _effective_size(target["mode_width"], target["mode_height"], target["rotation"])
            refreshed = self._run_kscreen_json() or data
            return self._serialize_state(
                refreshed,
                override_size=eff_size,
                override_preset=preset_id,
                override_rotation=target["rotation"],
                override_scale=target["scale"],
            )

    def _get_kscreen_cached(self, ttl: float = 3.0) -> dict[str, Any] | None:
        now = time.monotonic()
        cached_at, cached_data = self._outputs_cache
        if cached_at > 0.0 and (now - cached_at) < ttl:
            return cached_data
        data = self._run_kscreen_json()
        self._outputs_cache = (now, data)
        return data

    def get_primary_output_hint(self) -> dict[str, int] | None:
        """Return primary active output geometry `{x, y, width, height}` for portal stream selection."""
        data = self._get_kscreen_cached(ttl=2.0)
        if not data:
            return None
        primary = _pick_primary_output(data.get("outputs") or [])
        if not primary:
            return None
        size = primary.get("size") or {}
        pos = primary.get("pos") or {}
        rotation = _rotation_name(primary.get("rotation"))
        eff_w, eff_h = _effective_size(
            int(size.get("width") or 0),
            int(size.get("height") or 0),
            rotation,
        )
        if eff_w <= 0 or eff_h <= 0:
            return None
        return {
            "x": int(pos.get("x") or 0),
            "y": int(pos.get("y") or 0),
            "width": eff_w,
            "height": eff_h,
        }

    def get_primary_monitor_crop(self, src_w: int, src_h: int) -> tuple[int, int, int, int]:
        """Compute even pixel `(left, top, right, bottom)` crop margins to isolate the primary monitor.

        Returns `(0, 0, 0, 0)` on single-monitor setups or when PipeWire is already delivering
        only the primary display (guarding against double-cropping).
        """
        if src_w <= 2 or src_h <= 2:
            return (0, 0, 0, 0)
        data = self._get_kscreen_cached(ttl=3.0)
        if not data:
            return (0, 0, 0, 0)
        active = [o for o in (data.get("outputs") or []) if o.get("connected") and o.get("enabled")]
        if len(active) <= 1:
            return (0, 0, 0, 0)
        primary = _pick_primary_output(active)
        if not primary:
            return (0, 0, 0, 0)

        rects: list[tuple[dict[str, Any], float, float, float, float, int, int]] = []
        for out in active:
            size = out.get("size") or {}
            pos = out.get("pos") or {}
            rotation = _rotation_name(out.get("rotation"))
            eff_w, eff_h = _effective_size(
                int(size.get("width") or 0),
                int(size.get("height") or 0),
                rotation,
            )
            if eff_w <= 0 or eff_h <= 0:
                continue
            scale = max(0.25, float(out.get("scale") or 1.0))
            log_w = eff_w / scale
            log_h = eff_h / scale
            x = float(pos.get("x") or 0)
            y = float(pos.get("y") or 0)
            rects.append((out, x, y, log_w, log_h, eff_w, eff_h))

        if len(rects) <= 1:
            return (0, 0, 0, 0)

        prim_entry = next((r for r in rects if r[0].get("id") == primary.get("id")), rects[0])
        _, prim_x, prim_y, prim_log_w, prim_log_h, prim_eff_w, prim_eff_h = prim_entry

        min_x = min(r[1] for r in rects)
        min_y = min(r[2] for r in rects)
        max_x = max(r[1] + r[3] for r in rects)
        max_y = max(r[2] + r[4] for r in rects)
        total_w = max_x - min_x
        total_h = max_y - min_y
        if total_w <= 0 or total_h <= 0:
            return (0, 0, 0, 0)

        # If the composite workspace spans more than the primary display, check whether the
        # incoming PipeWire stream actually matches the single primary monitor (aspect + size)
        # rather than the full multi-monitor workspace, so we never double-crop.
        workspace_is_multi = total_w > prim_log_w * 1.12 or total_h > prim_log_h * 1.12
        src_aspect = src_w / src_h
        prim_aspect = prim_log_w / prim_log_h
        ws_aspect = total_w / total_h
        aspect_matches_primary = abs(src_aspect - prim_aspect) <= 0.08
        aspect_matches_workspace = abs(src_aspect - ws_aspect) <= 0.08
        size_matches_primary = (
            abs(src_w - prim_eff_w) <= prim_eff_w * 0.08 and abs(src_h - prim_eff_h) <= prim_eff_h * 0.08
        ) or (
            abs(src_w - prim_log_w) <= prim_log_w * 0.08 and abs(src_h - prim_log_h) <= prim_log_h * 0.08
        )
        if workspace_is_multi and size_matches_primary and aspect_matches_primary and not (
            aspect_matches_workspace and abs(src_w - total_w) <= total_w * 0.08
        ):
            return (0, 0, 0, 0)

        norm_x = (prim_x - min_x) / total_w
        norm_y = (prim_y - min_y) / total_h
        norm_w = prim_log_w / total_w
        norm_h = prim_log_h / total_h

        left = max(0, int(round(norm_x * src_w)) & ~1)
        top = max(0, int(round(norm_y * src_h)) & ~1)
        view_w = max(2, min(src_w - left, int(round(norm_w * src_w)) & ~1))
        view_h = max(2, min(src_h - top, int(round(norm_h * src_h)) & ~1))
        right = max(0, (src_w - left - view_w) & ~1)
        bottom = max(0, (src_h - top - view_h) & ~1)

        if left + right >= src_w - 1 or top + bottom >= src_h - 1:
            return (0, 0, 0, 0)
        return (left, top, right, bottom)

    def restore_if_needed(self) -> bool:
        with self._lock:
            if not self._auto_restore:
                return False
            saved_native = self._load_restore()
            if self._active_preset == "native" and saved_native is None:
                return False

        try:
            logger.info("Auto-restoring host display back to native preset on stream disconnect")
            self.apply_preset("native")
            return True
        except Exception as exc:
            logger.warning("Could not auto-restore host display: %s", exc)
            return False
