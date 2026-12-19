"""KDE Wayland XDG Desktop Portal (RemoteDesktop + ScreenCast) session & input helper."""

from __future__ import annotations

import json
import logging
import os
import secrets
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import gi

gi.require_version("GLib", "2.0")
gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib  # noqa: E402

logger = logging.getLogger("bazzite_remote.portal")

PORTAL_BUS_NAME = "org.freedesktop.portal.Desktop"
PORTAL_OBJ_PATH = "/org/freedesktop/portal/desktop"
REQUEST_IFACE = "org.freedesktop.portal.Request"
SESSION_IFACE = "org.freedesktop.portal.Session"
REMOTE_DESKTOP_IFACE = "org.freedesktop.portal.RemoteDesktop"
SCREENCAST_IFACE = "org.freedesktop.portal.ScreenCast"

# Linux evdev mouse button codes expected by NotifyPointerButton.
_BUTTON_MAP: dict[int, int] = {
    0: 272,  # BTN_LEFT
    1: 274,  # BTN_MIDDLE
    2: 273,  # BTN_RIGHT
}

# W3C KeyboardEvent.key -> X11 keysym mapping for common non-character keys.
_KEYSYM_MAP: dict[str, int] = {
    "Backspace": 0xFF08,
    "Tab": 0xFF09,
    "Enter": 0xFF0D,
    "Pause": 0xFF13,
    "ScrollLock": 0xFF14,
    "Escape": 0xFF1B,
    "Delete": 0xFFFF,
    "Home": 0xFF50,
    "ArrowLeft": 0xFF51,
    "ArrowUp": 0xFF52,
    "ArrowRight": 0xFF53,
    "ArrowDown": 0xFF54,
    "PageUp": 0xFF55,
    "PageDown": 0xFF56,
    "End": 0xFF57,
    "Insert": 0xFF63,
    "ContextMenu": 0xFF67,
    "NumLock": 0xFF7F,
    "CapsLock": 0xFFE5,
    "Shift": 0xFFE1,
    "ShiftLeft": 0xFFE1,
    "ShiftRight": 0xFFE2,
    "Control": 0xFFE3,
    "ControlLeft": 0xFFE3,
    "ControlRight": 0xFFE4,
    "Alt": 0xFFE9,
    "AltLeft": 0xFFE9,
    "AltRight": 0xFFEA,
    "Meta": 0xFFEB,
    "MetaLeft": 0xFFEB,
    "MetaRight": 0xFFEC,
    "Super": 0xFFEB,
    "F1": 0xFFBE,
    "F2": 0xFFBF,
    "F3": 0xFFC0,
    "F4": 0xFFC1,
    "F5": 0xFFC2,
    "F6": 0xFFC3,
    "F7": 0xFFC4,
    "F8": 0xFFC5,
    "F9": 0xFFC6,
    "F10": 0xFFC7,
    "F11": 0xFFC8,
    "F12": 0xFFC9,
    " ": 0x0020,
}

PortalState = Literal["idle", "prompting", "ready", "error"]


def _key_to_keysym(key: str, code: str = "") -> int | None:
    if code in ("ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"):
        return _KEYSYM_MAP[code]
    if key in _KEYSYM_MAP:
        return _KEYSYM_MAP[key]
    if len(key) == 1:
        cp = ord(key)
        if 0x20 <= cp <= 0x7E:
            return cp
        if cp >= 0xA0:
            return 0x01000000 | cp
    return None


@dataclass
class PortalStatus:
    state: PortalState
    has_restore_token: bool
    width: int | None
    height: int | None
    node_id: int | None
    detail: str | None


class PortalSession:
    """Manages a single combined KDE RemoteDesktop + ScreenCast portal session."""

    def __init__(self, token_path: Path) -> None:
        self._token_path = token_path
        self._lock = threading.Lock()
        self._bus: Gio.DBusConnection | None = None
        self._session_handle: str | None = None
        self._pipewire_fd: int | None = None
        self._node_id: int | None = None
        self._width: int = 1920
        self._height: int = 1080
        self._state: PortalState = "idle"
        self._last_error: str | None = None

    def _load_restore_token(self) -> str | None:
        if not self._token_path.is_file():
            return None
        try:
            data = json.loads(self._token_path.read_text(encoding="utf-8"))
            token = data.get("restore_token")
            return str(token).strip() if token else None
        except Exception:
            return None

    def _save_restore_token(self, token: str) -> None:
        self._token_path.parent.mkdir(parents=True, exist_ok=True)
        os.chmod(self._token_path.parent, 0o700)
        tmp_path = self._token_path.with_name(f".{self._token_path.name}.tmp.{os.getpid()}")
        payload = json.dumps({"restore_token": token}, indent=2) + "\n"
        fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(tmp_path, 0o600)
            os.replace(tmp_path, self._token_path)
            os.chmod(self._token_path, 0o600)
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise

    def get_status(self) -> PortalStatus:
        with self._lock:
            has_token = self._load_restore_token() is not None
            ready = self._state == "ready" and self._pipewire_fd is not None and self._node_id is not None
            return PortalStatus(
                state=self._state,
                has_restore_token=has_token,
                width=self._width if ready else None,
                height=self._height if ready else None,
                node_id=self._node_id if ready else None,
                detail=self._last_error,
            )

    def _sender_prefix(self, bus: Gio.DBusConnection) -> str:
        return bus.get_unique_name().lstrip(":").replace(".", "_")

    def _call_portal_request(
        self,
        bus: Gio.DBusConnection,
        iface: str,
        method: str,
        params: GLib.Variant,
        request_path: str,
        timeout_sec: float = 90.0,
    ) -> tuple[int, dict[str, Any]]:
        """Invoke a portal Request method and wait for its Response signal on a local context."""
        ctx = GLib.MainContext.new()
        ctx.push_thread_default()
        loop = GLib.MainLoop.new(ctx, False)
        result: dict[str, Any] = {"done": False, "code": -1, "data": {}, "error": None}

        def _on_response(
            _conn: Gio.DBusConnection,
            _sender: str,
            _path: str,
            _iface: str,
            _signal: str,
            variant: GLib.Variant,
        ) -> None:
            code, body = variant.unpack()
            result["code"] = int(code)
            result["data"] = dict(body) if isinstance(body, dict) else {}
            result["done"] = True
            loop.quit()

        sub_id = bus.signal_subscribe(
            PORTAL_BUS_NAME,
            REQUEST_IFACE,
            "Response",
            request_path,
            None,
            Gio.DBusSignalFlags.NO_MATCH_RULE,
            _on_response,
        )

        timeout_id = GLib.timeout_add(
            int(timeout_sec * 1000),
            lambda: (result.__setitem__("error", f"Portal {method} timed out."), loop.quit(), False)[2],
        )

        try:
            bus.call_sync(
                PORTAL_BUS_NAME,
                PORTAL_OBJ_PATH,
                iface,
                method,
                params,
                None,
                Gio.DBusCallFlags.NONE,
                30_000,
                None,
            )
            if not result["done"] and result["error"] is None:
                loop.run()
        finally:
            if timeout_id:
                try:
                    source = ctx.find_source_by_id(timeout_id)
                    if source is not None:
                        source.destroy()
                except Exception:
                    pass
            bus.signal_unsubscribe(sub_id)
            ctx.pop_thread_default()

        if result["error"] is not None:
            raise TimeoutError(result["error"])
        return int(result["code"]), dict(result["data"])

    def ensure_session(self, timeout_sec: float = 90.0) -> tuple[int, int, int, int]:
        """Ensure an active portal session exists and return (pipewire_fd, node_id, width, height)."""
        with self._lock:
            if self._state == "ready" and self._pipewire_fd is not None and self._node_id is not None:
                return self._pipewire_fd, self._node_id, self._width, self._height
            self._state = "prompting"
            self._last_error = None

        try:
            bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            sender = self._sender_prefix(bus)

            # 1. RemoteDesktop.CreateSession
            req_token = f"br_create_{secrets.token_hex(6)}"
            ses_token = f"br_ses_{secrets.token_hex(6)}"
            req_path = f"/org/freedesktop/portal/desktop/request/{sender}/{req_token}"
            code, data = self._call_portal_request(
                bus,
                REMOTE_DESKTOP_IFACE,
                "CreateSession",
                GLib.Variant(
                    "(a{sv})",
                    (
                        {
                            "handle_token": GLib.Variant("s", req_token),
                            "session_handle_token": GLib.Variant("s", ses_token),
                        },
                    ),
                ),
                req_path,
                timeout_sec=15.0,
            )
            if code != 0 or not data.get("session_handle"):
                raise RuntimeError(f"CreateSession failed (code={code}).")
            session_handle = str(data["session_handle"])

            restore_token = self._load_restore_token()

            # 2. RemoteDesktop.SelectDevices (keyboard=1 | pointer=2 = 3, persist_mode=2)
            req_token = f"br_dev_{secrets.token_hex(6)}"
            req_path = f"/org/freedesktop/portal/desktop/request/{sender}/{req_token}"
            dev_opts: dict[str, GLib.Variant] = {
                "handle_token": GLib.Variant("s", req_token),
                "types": GLib.Variant("u", 3),
                "persist_mode": GLib.Variant("u", 2),
            }
            if restore_token:
                dev_opts["restore_token"] = GLib.Variant("s", restore_token)

            code, _ = self._call_portal_request(
                bus,
                REMOTE_DESKTOP_IFACE,
                "SelectDevices",
                GLib.Variant("(oa{sv})", (session_handle, dev_opts)),
                req_path,
                timeout_sec=15.0,
            )
            if code != 0:
                raise RuntimeError(f"SelectDevices failed (code={code}).")

            # 3. ScreenCast.SelectSources (monitor=1, embedded cursor=2; persist_mode belongs on SelectDevices)
            req_token = f"br_src_{secrets.token_hex(6)}"
            req_path = f"/org/freedesktop/portal/desktop/request/{sender}/{req_token}"
            src_opts: dict[str, GLib.Variant] = {
                "handle_token": GLib.Variant("s", req_token),
                "types": GLib.Variant("u", 1),
                "multiple": GLib.Variant("b", False),
                "cursor_mode": GLib.Variant("u", 2),
            }
            code, _ = self._call_portal_request(
                bus,
                SCREENCAST_IFACE,
                "SelectSources",
                GLib.Variant("(oa{sv})", (session_handle, src_opts)),
                req_path,
                timeout_sec=15.0,
            )
            if code != 0:
                raise RuntimeError(f"SelectSources failed (code={code}).")

            # 4. RemoteDesktop.Start (triggers KDE prompt once; silent with valid restore_token)
            req_token = f"br_start_{secrets.token_hex(6)}"
            req_path = f"/org/freedesktop/portal/desktop/request/{sender}/{req_token}"
            code, data = self._call_portal_request(
                bus,
                REMOTE_DESKTOP_IFACE,
                "Start",
                GLib.Variant(
                    "(osa{sv})",
                    (session_handle, "", {"handle_token": GLib.Variant("s", req_token)}),
                ),
                req_path,
                timeout_sec=timeout_sec,
            )
            if code == 1:
                raise RuntimeError("Screen sharing was cancelled in the KDE permission dialog.")
            if code != 0:
                raise RuntimeError(f"Portal Start failed (code={code}).")

            new_token = data.get("restore_token")
            if isinstance(new_token, str) and new_token:
                try:
                    self._save_restore_token(new_token)
                except Exception as exc:
                    logger.warning("Could not save portal restore_token: %s", exc)

            streams = data.get("streams") or []
            if not streams:
                raise RuntimeError("Portal did not return any ScreenCast streams.")
            node_id, props = streams[0]
            node_id = int(node_id)
            width = 1920
            height = 1080
            if isinstance(props, dict) and "size" in props:
                size = props["size"]
                if isinstance(size, (tuple, list)) and len(size) == 2:
                    width = max(1, int(size[0]))
                    height = max(1, int(size[1]))

            # 5. ScreenCast.OpenPipeWireRemote -> PipeWire fd
            reply, fd_list = bus.call_with_unix_fd_list_sync(
                PORTAL_BUS_NAME,
                PORTAL_OBJ_PATH,
                SCREENCAST_IFACE,
                "OpenPipeWireRemote",
                GLib.Variant("(oa{sv})", (session_handle, {})),
                GLib.VariantType.new("(h)"),
                Gio.DBusCallFlags.NONE,
                15_000,
                None,
                None,
            )
            fd_idx = reply.unpack()[0]
            if fd_list is None:
                raise RuntimeError("OpenPipeWireRemote did not return a file descriptor list.")
            pw_fd = fd_list.get(fd_idx)

            with self._lock:
                self._bus = bus
                self._session_handle = session_handle
                self._pipewire_fd = pw_fd
                self._node_id = node_id
                self._width = width
                self._height = height
                self._state = "ready"
                self._last_error = None

            logger.info(
                "Portal session ready (node_id=%s, %sx%s, fd=%s)",
                node_id,
                width,
                height,
                pw_fd,
            )
            return pw_fd, node_id, width, height
        except Exception as exc:
            logger.exception("Portal authorization failed")
            with self._lock:
                self._state = "error"
                self._last_error = str(exc)
            raise

    def update_stream_size(self, width: int, height: int) -> None:
        if width <= 0 or height <= 0:
            return
        with self._lock:
            if self._width != width or self._height != height:
                logger.info("Updated portal stream size: %sx%s -> %sx%s", self._width, self._height, width, height)
                self._width = int(width)
                self._height = int(height)

    def pointer_move_abs(self, nx: float, ny: float) -> None:
        with self._lock:
            bus = self._bus
            session = self._session_handle
            node_id = self._node_id
            width = self._width
            height = self._height
        if not bus or not session or node_id is None:
            return
        x = max(0.0, min(1.0, float(nx))) * width
        y = max(0.0, min(1.0, float(ny))) * height
        try:
            bus.call(
                PORTAL_BUS_NAME,
                PORTAL_OBJ_PATH,
                REMOTE_DESKTOP_IFACE,
                "NotifyPointerMotionAbsolute",
                GLib.Variant("(oa{sv}udd)", (session, {}, node_id, x, y)),
                None,
                Gio.DBusCallFlags.NONE,
                -1,
                None,
                None,
                None,
            )
        except Exception as exc:
            logger.debug("pointer_move_abs failed: %s", exc)

    def pointer_move_rel(self, dx: float, dy: float) -> None:
        with self._lock:
            bus = self._bus
            session = self._session_handle
        if not bus or not session:
            return
        try:
            bus.call(
                PORTAL_BUS_NAME,
                PORTAL_OBJ_PATH,
                REMOTE_DESKTOP_IFACE,
                "NotifyPointerMotion",
                GLib.Variant("(oa{sv}dd)", (session, {}, float(dx), float(dy))),
                None,
                Gio.DBusCallFlags.NONE,
                -1,
                None,
                None,
                None,
            )
        except Exception as exc:
            logger.debug("pointer_move_rel failed: %s", exc)

    def pointer_button(self, button: int, pressed: bool) -> None:
        with self._lock:
            bus = self._bus
            session = self._session_handle
        if not bus or not session:
            return
        evdev_btn = _BUTTON_MAP.get(int(button), 272)
        state = 1 if pressed else 0
        try:
            bus.call(
                PORTAL_BUS_NAME,
                PORTAL_OBJ_PATH,
                REMOTE_DESKTOP_IFACE,
                "NotifyPointerButton",
                GLib.Variant("(oa{sv}iu)", (session, {}, evdev_btn, state)),
                None,
                Gio.DBusCallFlags.NONE,
                -1,
                None,
                None,
                None,
            )
        except Exception as exc:
            logger.debug("pointer_button failed: %s", exc)

    def pointer_axis(self, dx: float, dy: float) -> None:
        with self._lock:
            bus = self._bus
            session = self._session_handle
        if not bus or not session:
            return
        try:
            bus.call(
                PORTAL_BUS_NAME,
                PORTAL_OBJ_PATH,
                REMOTE_DESKTOP_IFACE,
                "NotifyPointerAxis",
                GLib.Variant("(oa{sv}dd)", (session, {}, float(dx), float(dy))),
                None,
                Gio.DBusCallFlags.NONE,
                -1,
                None,
                None,
                None,
            )
        except Exception as exc:
            logger.debug("pointer_axis failed: %s", exc)

    def keyboard_key(self, key: str, code: str, pressed: bool) -> None:
        with self._lock:
            bus = self._bus
            session = self._session_handle
        if not bus or not session:
            return
        keysym = _key_to_keysym(key, code)
        if keysym is None:
            return
        state = 1 if pressed else 0
        try:
            bus.call(
                PORTAL_BUS_NAME,
                PORTAL_OBJ_PATH,
                REMOTE_DESKTOP_IFACE,
                "NotifyKeyboardKeysym",
                GLib.Variant("(oa{sv}iu)", (session, {}, keysym, state)),
                None,
                Gio.DBusCallFlags.NONE,
                -1,
                None,
                None,
                None,
            )
        except Exception as exc:
            logger.debug("keyboard_key failed: %s", exc)

    def dispatch_input(self, message: dict[str, Any]) -> None:
        """Dispatch a browser input JSON payload to the KDE RemoteDesktop portal."""
        kind = message.get("kind")
        if kind == "move":
            self.pointer_move_abs(float(message.get("x", 0.0)), float(message.get("y", 0.0)))
        elif kind == "move_rel":
            self.pointer_move_rel(float(message.get("dx", 0.0)), float(message.get("dy", 0.0)))
        elif kind == "button":
            self.pointer_button(int(message.get("button", 0)), bool(message.get("pressed", False)))
        elif kind == "wheel":
            self.pointer_axis(float(message.get("dx", 0.0)), float(message.get("dy", 0.0)))
        elif kind == "key":
            self.keyboard_key(
                str(message.get("key", "")),
                str(message.get("code", "")),
                bool(message.get("pressed", False)),
            )

    def close(self) -> None:
        with self._lock:
            bus = self._bus
            session = self._session_handle
            pw_fd = self._pipewire_fd
            self._bus = None
            self._session_handle = None
            self._pipewire_fd = None
            self._node_id = None
            self._state = "idle"
            self._last_error = None

        if bus and session:
            try:
                bus.call_sync(
                    PORTAL_BUS_NAME,
                    session,
                    SESSION_IFACE,
                    "Close",
                    None,
                    None,
                    Gio.DBusCallFlags.NONE,
                    2_000,
                    None,
                )
            except Exception:
                pass
        if pw_fd is not None:
            try:
                os.close(pw_fd)
            except OSError:
                pass
