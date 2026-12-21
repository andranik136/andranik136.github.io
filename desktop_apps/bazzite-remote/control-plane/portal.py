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

# W3C KeyboardEvent.code -> Linux evdev keycode mapping (input-event-codes.h).
# Using keycodes instead of keysyms keeps Shift/modifier state strictly in sync
# with KWin/libxkbcommon and prevents stuck Shift or Caps Lock states.
_CODE_TO_EVDEV: dict[str, int] = {
    "Escape": 1,
    "Digit1": 2,
    "Digit2": 3,
    "Digit3": 4,
    "Digit4": 5,
    "Digit5": 6,
    "Digit6": 7,
    "Digit7": 8,
    "Digit8": 9,
    "Digit9": 10,
    "Digit0": 11,
    "Minus": 12,
    "Equal": 13,
    "Backspace": 14,
    "Tab": 15,
    "KeyQ": 16,
    "KeyW": 17,
    "KeyE": 18,
    "KeyR": 19,
    "KeyT": 20,
    "KeyY": 21,
    "KeyU": 22,
    "KeyI": 23,
    "KeyO": 24,
    "KeyP": 25,
    "BracketLeft": 26,
    "BracketRight": 27,
    "Enter": 28,
    "ControlLeft": 29,
    "KeyA": 30,
    "KeyS": 31,
    "KeyD": 32,
    "KeyF": 33,
    "KeyG": 34,
    "KeyH": 35,
    "KeyJ": 36,
    "KeyK": 37,
    "KeyL": 38,
    "Semicolon": 39,
    "Quote": 40,
    "Backquote": 41,
    "ShiftLeft": 42,
    "Backslash": 43,
    "KeyZ": 44,
    "KeyX": 45,
    "KeyC": 46,
    "KeyV": 47,
    "KeyB": 48,
    "KeyN": 49,
    "KeyM": 50,
    "Comma": 51,
    "Period": 52,
    "Slash": 53,
    "ShiftRight": 54,
    "NumpadMultiply": 55,
    "AltLeft": 56,
    "Space": 57,
    "CapsLock": 58,
    "F1": 59,
    "F2": 60,
    "F3": 61,
    "F4": 62,
    "F5": 63,
    "F6": 64,
    "F7": 65,
    "F8": 66,
    "F9": 67,
    "F10": 68,
    "NumLock": 69,
    "ScrollLock": 70,
    "Numpad7": 71,
    "Numpad8": 72,
    "Numpad9": 73,
    "NumpadSubtract": 74,
    "Numpad4": 75,
    "Numpad5": 76,
    "Numpad6": 77,
    "NumpadAdd": 78,
    "Numpad1": 79,
    "Numpad2": 80,
    "Numpad3": 81,
    "Numpad0": 82,
    "NumpadDecimal": 83,
    "IntlBackslash": 86,
    "F11": 87,
    "F12": 88,
    "NumpadEnter": 96,
    "ControlRight": 97,
    "NumpadDivide": 98,
    "PrintScreen": 99,
    "AltRight": 100,
    "Home": 102,
    "ArrowUp": 103,
    "PageUp": 104,
    "ArrowLeft": 105,
    "ArrowRight": 106,
    "End": 107,
    "ArrowDown": 108,
    "PageDown": 109,
    "Insert": 110,
    "Delete": 111,
    "Pause": 119,
    "MetaLeft": 125,
    "MetaRight": 126,
    "OSLeft": 125,
    "OSRight": 126,
    "ContextMenu": 127,
}

# Explicit modifier keycodes always released during release_all_inputs().
_MODIFIER_KEYCODES: tuple[int, ...] = (
    42,   # KEY_LEFTSHIFT
    54,   # KEY_RIGHTSHIFT
    29,   # KEY_LEFTCTRL
    97,   # KEY_RIGHTCTRL
    56,   # KEY_LEFTALT
    100,  # KEY_RIGHTALT
    125,  # KEY_LEFTMETA
    126,  # KEY_RIGHTMETA
)

# US QWERTY printable ASCII -> (evdev keycode, needs_shift) for mobile virtual keyboard taps.
_ASCII_TO_EVDEV: dict[str, tuple[int, bool]] = {
    " ": (57, False),
    "\t": (15, False),
    "\n": (28, False),
    "\r": (28, False),
    "1": (2, False), "!": (2, True),
    "2": (3, False), "@": (3, True),
    "3": (4, False), "#": (4, True),
    "4": (5, False), "$": (5, True),
    "5": (6, False), "%": (6, True),
    "6": (7, False), "^": (7, True),
    "7": (8, False), "&": (8, True),
    "8": (9, False), "*": (9, True),
    "9": (10, False), "(": (10, True),
    "0": (11, False), ")": (11, True),
    "-": (12, False), "_": (12, True),
    "=": (13, False), "+": (13, True),
    "[": (26, False), "{": (26, True),
    "]": (27, False), "}": (27, True),
    "\\": (43, False), "|": (43, True),
    ";": (39, False), ":": (39, True),
    "'": (40, False), '"': (40, True),
    "`": (41, False), "~": (41, True),
    ",": (51, False), "<": (51, True),
    ".": (52, False), ">": (52, True),
    "/": (53, False), "?": (53, True),
}
for _ch, _ev in (
    ("q", 16), ("w", 17), ("e", 18), ("r", 19), ("t", 20), ("y", 21), ("u", 22), ("i", 23), ("o", 24), ("p", 25),
    ("a", 30), ("s", 31), ("d", 32), ("f", 33), ("g", 34), ("h", 35), ("j", 36), ("k", 37), ("l", 38),
    ("z", 44), ("x", 45), ("c", 46), ("v", 47), ("b", 48), ("n", 49), ("m", 50),
):
    _ASCII_TO_EVDEV[_ch] = (_ev, False)
    _ASCII_TO_EVDEV[_ch.upper()] = (_ev, True)

# W3C KeyboardEvent.key -> X11 keysym mapping (fallback when no evdev keycode applies).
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
        self._crop_left: int = 0
        self._crop_top: int = 0
        self._view_width: int = 1920
        self._view_height: int = 1080
        self._state: PortalState = "idle"
        self._last_error: str | None = None
        self._pressed_keycodes: set[int] = set()
        self._pressed_keysyms: set[int] = set()
        self._pressed_buttons: set[int] = set()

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

    def _clear_restore_token(self) -> None:
        try:
            self._token_path.unlink(missing_ok=True)
        except OSError as exc:
            logger.debug("Could not clear portal restore_token: %s", exc)

    def _format_portal_error(self, exc: Exception) -> str:
        msg = str(exc)
        lowered = msg.lower()
        if "serviceunknown" in lowered or "org.freedesktop.portal.desktop" in lowered:
            return (
                "KDE's screen-sharing portal (xdg-desktop-portal) isn't available. "
                "Make sure you are signed into a KDE Wayland desktop session."
            )
        if "could not connect" in lowered or "dbus_session_bus_address" in lowered or "failed to execute child process" in lowered:
            return (
                "Cannot reach your desktop D-Bus session. Log in directly on the host desktop "
                "(Wayland) and restart Remote Desktop."
            )
        if "notsupported" in lowered or "no such interface" in lowered:
            return (
                "This desktop session doesn't support RemoteDesktop + ScreenCast portals. "
                "Switch to KDE Plasma (Wayland) or check xdg-desktop-portal-kde."
            )
        if "cannot persist" in lowered:
            return (
                "Your desktop rejected persistent screen-sharing permissions. "
                "Click Approve Screen Sharing again after restarting Remote Desktop."
            )
        return msg

    def invalidate_session(self) -> None:
        """Close the active portal session & PipeWire FD while keeping the saved restore_token."""
        self.release_all_inputs()
        with self._lock:
            bus = self._bus
            session = self._session_handle
            pw_fd = self._pipewire_fd
            self._bus = None
            self._session_handle = None
            self._pipewire_fd = None
            self._node_id = None
            if self._state == "ready":
                self._state = "idle"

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

    def _acquire_session_once(
        self,
        timeout_sec: float,
        primary_hint: dict[str, int] | None,
        use_restore_token: bool,
    ) -> tuple[int, int, int, int]:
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

        restore_token = self._load_restore_token() if use_restore_token else None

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
            raise PermissionError("Screen sharing was cancelled in the KDE permission dialog.")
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
        chosen = self._pick_primary_stream(streams, primary_hint)
        node_id, props = chosen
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
            self._crop_left = 0
            self._crop_top = 0
            self._view_width = width
            self._view_height = height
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

    def ensure_session(
        self,
        timeout_sec: float = 90.0,
        primary_hint: dict[str, int] | None = None,
    ) -> tuple[int, int, int, int]:
        """Ensure an active portal session exists and return (pipewire_fd, node_id, width, height)."""
        with self._lock:
            if self._state == "ready" and self._pipewire_fd is not None and self._node_id is not None:
                return self._pipewire_fd, self._node_id, self._width, self._height
            self._state = "prompting"
            self._last_error = None

        had_restore_token = self._load_restore_token() is not None
        try:
            try:
                return self._acquire_session_once(timeout_sec, primary_hint, use_restore_token=had_restore_token)
            except PermissionError:
                raise
            except Exception as first_exc:
                # Auto-recover once if a saved restore_token went stale after reboot/upgrade/monitor change.
                if had_restore_token:
                    logger.warning(
                        "Portal restore_token failed (%s); clearing stale token and retrying cleanly.",
                        first_exc,
                    )
                    self._clear_restore_token()
                    return self._acquire_session_once(timeout_sec, primary_hint, use_restore_token=False)
                raise
        except Exception as exc:
            friendly = self._format_portal_error(exc)
            logger.exception("Portal authorization failed")
            with self._lock:
                self._state = "error"
                self._last_error = friendly
            raise RuntimeError(friendly) from exc

    @staticmethod
    def _pick_primary_stream(
        streams: list[Any],
        primary_hint: dict[str, int] | None,
    ) -> Any:
        if len(streams) <= 1:
            return streams[0]

        def _extract_rect(item: Any) -> tuple[int, int, int, int]:
            _, props = item
            x = y = w = h = 0
            if isinstance(props, dict):
                pos = props.get("position")
                if isinstance(pos, (tuple, list)) and len(pos) == 2:
                    x, y = int(pos[0]), int(pos[1])
                size = props.get("size")
                if isinstance(size, (tuple, list)) and len(size) == 2:
                    w, h = int(size[0]), int(size[1])
            return x, y, w, h

        if primary_hint:
            hx = int(primary_hint.get("x", 0))
            hy = int(primary_hint.get("y", 0))
            hw = int(primary_hint.get("width", 0))
            hh = int(primary_hint.get("height", 0))
            best = min(
                streams,
                key=lambda item: (
                    abs(_extract_rect(item)[0] - hx)
                    + abs(_extract_rect(item)[1] - hy)
                    + abs(_extract_rect(item)[2] - hw)
                    + abs(_extract_rect(item)[3] - hh)
                ),
            )
            return best

        zero_origin = [item for item in streams if _extract_rect(item)[:2] == (0, 0)]
        return zero_origin[0] if zero_origin else streams[0]

    def set_pointer_region(
        self,
        crop_left: int,
        crop_top: int,
        view_width: int,
        view_height: int,
        stream_width: int,
        stream_height: int,
    ) -> None:
        if stream_width <= 0 or stream_height <= 0 or view_width <= 0 or view_height <= 0:
            return
        with self._lock:
            self._crop_left = max(0, int(crop_left))
            self._crop_top = max(0, int(crop_top))
            self._view_width = int(view_width)
            self._view_height = int(view_height)
            self._width = int(stream_width)
            self._height = int(stream_height)

    def update_stream_size(self, width: int, height: int) -> None:
        if width <= 0 or height <= 0:
            return
        with self._lock:
            if self._width != width or self._height != height or self._crop_left != 0 or self._crop_top != 0:
                logger.info("Updated portal stream size: %sx%s -> %sx%s", self._width, self._height, width, height)
                self._width = int(width)
                self._height = int(height)
                self._crop_left = 0
                self._crop_top = 0
                self._view_width = int(width)
                self._view_height = int(height)

    def pointer_move_abs(self, nx: float, ny: float) -> None:
        with self._lock:
            bus = self._bus
            session = self._session_handle
            node_id = self._node_id
            crop_left = self._crop_left
            crop_top = self._crop_top
            view_w = self._view_width
            view_h = self._view_height
        if not bus or not session or node_id is None:
            return
        x = crop_left + max(0.0, min(1.0, float(nx))) * view_w
        y = crop_top + max(0.0, min(1.0, float(ny))) * view_h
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
            evdev_btn = _BUTTON_MAP.get(int(button), 272)
            if pressed:
                self._pressed_buttons.add(evdev_btn)
            else:
                self._pressed_buttons.discard(evdev_btn)
        if not bus or not session:
            return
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

    def _emit_keycode(self, bus: Gio.DBusConnection, session: str, keycode: int, pressed: bool) -> None:
        state = 1 if pressed else 0
        try:
            bus.call(
                PORTAL_BUS_NAME,
                PORTAL_OBJ_PATH,
                REMOTE_DESKTOP_IFACE,
                "NotifyKeyboardKeycode",
                GLib.Variant("(oa{sv}iu)", (session, {}, int(keycode), state)),
                None,
                Gio.DBusCallFlags.NONE,
                -1,
                None,
                None,
                None,
            )
        except Exception as exc:
            logger.debug("keyboard_keycode failed: %s", exc)

    def _emit_keysym(self, bus: Gio.DBusConnection, session: str, keysym: int, pressed: bool) -> None:
        state = 1 if pressed else 0
        try:
            bus.call(
                PORTAL_BUS_NAME,
                PORTAL_OBJ_PATH,
                REMOTE_DESKTOP_IFACE,
                "NotifyKeyboardKeysym",
                GLib.Variant("(oa{sv}iu)", (session, {}, int(keysym), state)),
                None,
                Gio.DBusCallFlags.NONE,
                -1,
                None,
                None,
                None,
            )
        except Exception as exc:
            logger.debug("keyboard_keysym failed: %s", exc)

    def keyboard_keycode(self, keycode: int, pressed: bool) -> None:
        with self._lock:
            bus = self._bus
            session = self._session_handle
            if pressed:
                self._pressed_keycodes.add(int(keycode))
            else:
                self._pressed_keycodes.discard(int(keycode))
        if not bus or not session:
            return
        self._emit_keycode(bus, session, int(keycode), pressed)

    def keyboard_key(self, key: str, code: str, pressed: bool) -> None:
        evdev_code = _CODE_TO_EVDEV.get(code) if code else None
        if evdev_code is not None:
            self.keyboard_keycode(evdev_code, pressed)
            return

        keysym = _key_to_keysym(key, code)
        if keysym is None:
            return
        with self._lock:
            bus = self._bus
            session = self._session_handle
            if pressed:
                self._pressed_keysyms.add(int(keysym))
            else:
                self._pressed_keysyms.discard(int(keysym))
        if not bus or not session:
            return
        self._emit_keysym(bus, session, int(keysym), pressed)

    def keyboard_tap(self, key: str, code: str = "") -> None:
        """Send an atomic press+release tap (used for CapsLock and mobile virtual keyboards)."""
        with self._lock:
            bus = self._bus
            session = self._session_handle
            shift_held = 42 in self._pressed_keycodes or 54 in self._pressed_keycodes
        if not bus or not session:
            return

        if len(key) == 1 and key in _ASCII_TO_EVDEV:
            evdev_code, needs_shift = _ASCII_TO_EVDEV[key]
            if needs_shift and not shift_held:
                self._emit_keycode(bus, session, 42, True)
            self._emit_keycode(bus, session, evdev_code, True)
            self._emit_keycode(bus, session, evdev_code, False)
            if needs_shift and not shift_held:
                self._emit_keycode(bus, session, 42, False)
            return

        evdev_code = _CODE_TO_EVDEV.get(code) if code else None
        if evdev_code is None and key in _CODE_TO_EVDEV:
            evdev_code = _CODE_TO_EVDEV[key]
        if evdev_code is not None:
            self._emit_keycode(bus, session, evdev_code, True)
            self._emit_keycode(bus, session, evdev_code, False)
            return

        keysym = _key_to_keysym(key, code)
        if keysym is not None:
            self._emit_keysym(bus, session, keysym, True)
            self._emit_keysym(bus, session, keysym, False)

    def release_all_inputs(self) -> None:
        """Release all tracked keys, modifier keycodes, and mouse buttons to avoid stuck state."""
        with self._lock:
            bus = self._bus
            session = self._session_handle
            keycodes = set(self._pressed_keycodes) | set(_MODIFIER_KEYCODES)
            keysyms = set(self._pressed_keysyms)
            buttons = set(self._pressed_buttons)
            self._pressed_keycodes.clear()
            self._pressed_keysyms.clear()
            self._pressed_buttons.clear()
        if not bus or not session:
            return
        for kc in sorted(keycodes):
            self._emit_keycode(bus, session, kc, False)
        for ks in sorted(keysyms):
            self._emit_keysym(bus, session, ks, False)
        for btn in sorted(buttons):
            try:
                bus.call(
                    PORTAL_BUS_NAME,
                    PORTAL_OBJ_PATH,
                    REMOTE_DESKTOP_IFACE,
                    "NotifyPointerButton",
                    GLib.Variant("(oa{sv}iu)", (session, {}, int(btn), 0)),
                    None,
                    Gio.DBusCallFlags.NONE,
                    -1,
                    None,
                    None,
                    None,
                )
            except Exception as exc:
                logger.debug("release button failed: %s", exc)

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
        elif kind == "key_tap":
            self.keyboard_tap(
                str(message.get("key", "")),
                str(message.get("code", "")),
            )
        elif kind == "release_all":
            self.release_all_inputs()

    def close(self) -> None:
        self.release_all_inputs()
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
