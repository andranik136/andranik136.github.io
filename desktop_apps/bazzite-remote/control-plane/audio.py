"""PipeWire (PulseAudio compat) host audio passthrough & mute manager using pactl."""

from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import threading
from pathlib import Path

logger = logging.getLogger("bazzite_remote.audio")

VIRTUAL_SINK_NAME = "bazzite_remote_sink"
VIRTUAL_SINK_MONITOR = f"{VIRTUAL_SINK_NAME}.monitor"


class HostAudioManager:
    """Routes desktop audio to a virtual null sink when host speakers are muted.

    Muting a hardware sink makes its `.monitor` emit silence. Routing active audio
    into `module-null-sink` keeps the host speakers silent while `.monitor` delivers
    full-volume stereo audio to WebRTC clients.
    """

    def __init__(self, config_dir: Path) -> None:
        self._config_dir = Path(config_dir)
        self._restore_file = self._config_dir / "audio_restore.json"
        self._lock = threading.Lock()
        self._original_sink: str | None = None
        self._module_id: str | None = None
        self._host_muted = False

    def is_available(self) -> bool:
        return shutil.which("pactl") is not None

    def is_host_muted(self) -> bool:
        with self._lock:
            return self._host_muted and self._sink_exists(VIRTUAL_SINK_NAME)

    def _run_pactl(self, args: list[str], timeout: float = 4.0) -> subprocess.CompletedProcess[str] | None:
        if not shutil.which("pactl"):
            return None
        try:
            return subprocess.run(
                ["pactl", *args],
                capture_output=True,
                text=True,
                timeout=timeout,
                check=False,
            )
        except Exception as exc:
            logger.debug("pactl %s failed: %s", " ".join(args), exc)
            return None

    def _get_default_sink(self) -> str | None:
        res = self._run_pactl(["get-default-sink"])
        if res and res.returncode == 0:
            name = res.stdout.strip()
            return name or None
        return None

    def _sink_exists(self, sink_name: str) -> bool:
        res = self._run_pactl(["list", "short", "sinks"])
        if not res or res.returncode != 0:
            return False
        for line in res.stdout.splitlines():
            parts = line.split("\t")
            if len(parts) >= 2 and parts[1].strip() == sink_name:
                return True
        return False

    def _list_sink_input_ids(self) -> list[str]:
        res = self._run_pactl(["list", "short", "sink-inputs"])
        if not res or res.returncode != 0:
            return []
        ids: list[str] = []
        for line in res.stdout.splitlines():
            parts = line.split("\t")
            if parts and parts[0].strip().isdigit():
                ids.append(parts[0].strip())
        return ids

    def _move_all_inputs(self, target_sink: str) -> None:
        for input_id in self._list_sink_input_ids():
            self._run_pactl(["move-sink-input", input_id, target_sink])

    def _find_null_sink_module_ids(self) -> list[str]:
        res = self._run_pactl(["list", "short", "modules"])
        if not res or res.returncode != 0:
            return []
        ids: list[str] = []
        for line in res.stdout.splitlines():
            if "module-null-sink" in line and VIRTUAL_SINK_NAME in line:
                parts = line.split("\t")
                if parts and parts[0].strip().isdigit():
                    ids.append(parts[0].strip())
        return ids

    def _load_restore_file(self) -> tuple[str | None, str | None]:
        if not self._restore_file.is_file():
            return None, None
        try:
            data = json.loads(self._restore_file.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                orig = data.get("original_sink")
                mod_id = data.get("module_id")
                return (
                    str(orig) if orig else None,
                    str(mod_id) if mod_id else None,
                )
        except Exception as exc:
            logger.debug("Could not read audio_restore.json: %s", exc)
        return None, None

    def _save_restore_file(self, original_sink: str | None, module_id: str | None) -> None:
        try:
            self._config_dir.mkdir(parents=True, exist_ok=True)
            payload = json.dumps(
                {"original_sink": original_sink, "module_id": module_id},
                indent=2,
            ).encode("utf-8")
            fd = os.open(self._restore_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            try:
                os.write(fd, payload)
            finally:
                os.close(fd)
            os.chmod(self._restore_file, 0o600)
        except Exception as exc:
            logger.warning("Failed to persist audio_restore.json: %s", exc)

    def _clear_restore_file(self) -> None:
        try:
            if self._restore_file.exists():
                self._restore_file.unlink()
        except OSError as exc:
            logger.debug("Could not remove audio_restore.json: %s", exc)

    def _restore_unlocked(self) -> None:
        if not self.is_available():
            self._original_sink = None
            self._module_id = None
            self._host_muted = False
            self._clear_restore_file()
            return

        file_orig, file_mod = self._load_restore_file()
        original_sink = self._original_sink or file_orig
        module_id = self._module_id or file_mod

        if original_sink and original_sink != VIRTUAL_SINK_NAME and self._sink_exists(original_sink):
            self._run_pactl(["set-default-sink", original_sink])
            self._move_all_inputs(original_sink)
            logger.info("Restored default audio sink to %s", original_sink)
        elif self._get_default_sink() == VIRTUAL_SINK_NAME:
            # Fallback: pick any real non-virtual sink.
            res = self._run_pactl(["list", "short", "sinks"])
            if res and res.returncode == 0:
                for line in res.stdout.splitlines():
                    parts = line.split("\t")
                    if len(parts) >= 2 and parts[1].strip() != VIRTUAL_SINK_NAME:
                        fallback = parts[1].strip()
                        self._run_pactl(["set-default-sink", fallback])
                        self._move_all_inputs(fallback)
                        logger.info("Restored default audio sink to fallback %s", fallback)
                        break

        module_ids = set(self._find_null_sink_module_ids())
        if module_id and module_id.isdigit():
            module_ids.add(module_id)
        for mod in module_ids:
            self._run_pactl(["unload-module", mod])
            logger.info("Unloaded virtual audio module %s", mod)

        self._original_sink = None
        self._module_id = None
        self._host_muted = False
        self._clear_restore_file()

    def acquire(self, mute_host: bool) -> str | None:
        """Prepare audio routing and return the PulseAudio monitor source name."""
        with self._lock:
            if not self.is_available():
                return None

            if mute_host:
                current_default = self._get_default_sink()
                if current_default and current_default != VIRTUAL_SINK_NAME:
                    self._original_sink = current_default
                elif self._original_sink is None:
                    file_orig, file_mod = self._load_restore_file()
                    self._original_sink = file_orig
                    if self._module_id is None:
                        self._module_id = file_mod

                # Persist original sink before creating/switching virtual sink.
                self._save_restore_file(self._original_sink, self._module_id)

                if not self._sink_exists(VIRTUAL_SINK_NAME):
                    res = self._run_pactl(
                        [
                            "load-module",
                            "module-null-sink",
                            f"sink_name={VIRTUAL_SINK_NAME}",
                            "sink_properties=device.description=RemoteDesktopAudio",
                        ]
                    )
                    if res is None or res.returncode != 0:
                        logger.warning(
                            "Failed to load module-null-sink: %s",
                            res.stderr.strip() if res else "pactl unavailable",
                        )
                        fallback = self._original_sink or current_default
                        return f"{fallback}.monitor" if fallback else None
                    mod_id = res.stdout.strip()
                    self._module_id = mod_id if mod_id.isdigit() else None
                    self._save_restore_file(self._original_sink, self._module_id)
                    logger.info("Loaded virtual null sink %s (module=%s)", VIRTUAL_SINK_NAME, self._module_id)

                self._run_pactl(["set-default-sink", VIRTUAL_SINK_NAME])
                self._move_all_inputs(VIRTUAL_SINK_NAME)
                self._host_muted = True
                return VIRTUAL_SINK_MONITOR

            # Unmuted host passthrough: restore real sink if we were on virtual sink.
            if (
                self._host_muted
                or self._sink_exists(VIRTUAL_SINK_NAME)
                or self._restore_file.exists()
            ):
                self._restore_unlocked()

            default_sink = self._get_default_sink()
            if not default_sink:
                return None
            return f"{default_sink}.monitor"

    def restore(self) -> None:
        with self._lock:
            self._restore_unlocked()
