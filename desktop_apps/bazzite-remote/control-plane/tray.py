"""Native KDE Plasma system tray indicator for Bazzite Remote (AppIndicator3)."""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import threading
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("AppIndicator3", "0.1")
from gi.repository import AppIndicator3, Gdk, GLib, Gtk  # noqa: E402

API_BASE = "http://127.0.0.1:8787"
API_SERVICE = "bazzite-remote-api.service"
ICON_THEME_DIR = str(Path.home() / ".local" / "share" / "icons" / "hicolor" / "scalable" / "apps")
POLL_INTERVAL_SECONDS = 10


def _notify(message: str) -> None:
    notify_send = shutil.which("notify-send")
    if not notify_send:
        return
    try:
        subprocess.Popen(
            [notify_send, "-a", "Remote Desktop", "-i", "bazzite-remote", "Remote Desktop", message],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except Exception:
        pass


def _read_env_hostname() -> str | None:
    api_env = Path.home() / ".config" / "bazzite-remote" / "api.env"
    if not api_env.is_file():
        return None
    try:
        for line in api_env.read_text(encoding="utf-8").splitlines():
            if line.startswith("TAILSCALE_HOSTNAME="):
                host = line.split("=", 1)[1].strip().rstrip(".")
                return host or None
    except OSError:
        pass
    return None


def _http_get_json(path: str, timeout: float = 1.5) -> dict[str, Any] | None:
    try:
        with urllib.request.urlopen(f"{API_BASE}{path}", timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


def _http_post_json(path: str, payload: dict[str, Any] | None = None, timeout: float = 95.0) -> tuple[bool, str]:
    body = json.dumps(payload or {}).encode("utf-8")
    req = urllib.request.Request(
        f"{API_BASE}{path}",
        data=body,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return True, str(data.get("message") or "Done.")
    except urllib.error.HTTPError as exc:
        try:
            data = json.loads(exc.read().decode("utf-8"))
            return False, str(data.get("detail") or f"HTTP {exc.code}")
        except Exception:
            return False, f"HTTP {exc.code}"
    except Exception as exc:
        return False, str(exc)


class BazziteRemoteTray:
    def __init__(self) -> None:
        self._online = False
        self._hostname = "Bazzite"
        self._encoder = "auto"
        self._active_session = "desktop"
        self._web_url: str | None = None
        self._portal_ready = False
        self._refreshing = False

        self._indicator = AppIndicator3.Indicator.new(
            "bazzite-remote",
            "bazzite-remote",
            AppIndicator3.IndicatorCategory.APPLICATION_STATUS,
        )
        if os.path.isdir(ICON_THEME_DIR):
            self._indicator.set_icon_theme_path(ICON_THEME_DIR)
        self._indicator.set_icon_full("bazzite-remote", "Remote Desktop")
        self._indicator.set_title("Remote Desktop")
        self._indicator.set_status(AppIndicator3.IndicatorStatus.ACTIVE)

        self._menu = Gtk.Menu()

        # Status header (non-clickable)
        self._status_item = Gtk.MenuItem(label="Checking Remote Desktop…")
        self._status_item.set_sensitive(False)
        self._menu.append(self._status_item)
        self._menu.append(Gtk.SeparatorMenuItem())

        # Quick launch & share shortcuts
        open_item = Gtk.MenuItem(label="Open Remote Desktop")
        open_item.connect("activate", self._on_open_dashboard)
        self._menu.append(open_item)

        browser_item = Gtk.MenuItem(label="Open in Web Browser")
        browser_item.connect("activate", self._on_open_browser)
        self._menu.append(browser_item)

        copy_item = Gtk.MenuItem(label="Copy Remote URL")
        copy_item.connect("activate", self._on_copy_url)
        self._menu.append(copy_item)

        self._portal_item = Gtk.MenuItem(label="Approve Screen Sharing")
        self._portal_item.connect("activate", self._on_authorize_portal)
        self._menu.append(self._portal_item)

        self._menu.append(Gtk.SeparatorMenuItem())

        # Session switch
        self._switch_item = Gtk.MenuItem(label="Switch to Game Mode")
        self._switch_item.connect("activate", self._on_switch_session)
        self._menu.append(self._switch_item)

        self._menu.append(Gtk.SeparatorMenuItem())

        # Service controls
        restart_item = Gtk.MenuItem(label="Restart Service")
        restart_item.connect("activate", self._on_restart_service)
        self._menu.append(restart_item)

        self._toggle_service_item = Gtk.MenuItem(label="Stop Service")
        self._toggle_service_item.connect("activate", self._on_toggle_service)
        self._menu.append(self._toggle_service_item)

        self._menu.append(Gtk.SeparatorMenuItem())

        quit_item = Gtk.MenuItem(label="Quit Tray Icon")
        quit_item.connect("activate", self._on_quit)
        self._menu.append(quit_item)

        self._menu.show_all()
        self._indicator.set_menu(self._menu)

        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, self._on_signal)
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, self._on_signal)

        self._trigger_refresh()
        GLib.timeout_add_seconds(POLL_INTERVAL_SECONDS, self._on_poll_timer)

    def _resolve_url(self) -> str:
        if self._web_url:
            return self._web_url
        if getattr(self, "_lan_url", None):
            return str(self._lan_url)
        return f"{API_BASE}/"

    def _on_poll_timer(self) -> bool:
        self._trigger_refresh()
        return True

    def _trigger_refresh(self) -> None:
        if self._refreshing:
            return
        self._refreshing = True

        def _worker() -> None:
            data = _http_get_json("/api/v1/status", timeout=1.5)
            GLib.idle_add(self._apply_status, data)

        threading.Thread(target=_worker, daemon=True).start()

    def _apply_status(self, data: dict[str, Any] | None) -> bool:
        self._refreshing = False
        if not data:
            self._online = False
            self._status_item.set_label("Offline · Service stopped")
            self._toggle_service_item.set_label("Start Service")
            self._switch_item.set_sensitive(False)
            self._portal_item.set_sensitive(False)
            return False

        self._online = True
        self._hostname = str(data.get("hostname") or "Bazzite")
        gpu = data.get("gpu") or {}
        self._encoder = str(gpu.get("encoder") or "auto").upper()
        self._active_session = str(data.get("active_session") or "desktop")
        ts = data.get("tailscale") or {}
        self._web_url = (ts.get("web_url") if ts.get("https_ready", True) else None) or None
        lan = data.get("lan") or {}
        self._lan_url = None
        if lan.get("enabled"):
            if lan.get("https_active") and lan.get("https_url"):
                self._lan_url = lan["https_url"]
            elif lan.get("http_active") and lan.get("http_url"):
                self._lan_url = lan["http_url"]
        portal = data.get("portal") or {}
        self._portal_ready = bool(portal.get("has_restore_token") or portal.get("state") == "ready")

        session_label = "Game Mode" if self._active_session == "gamemode" else "KDE Desktop"
        self._status_item.set_label(f"Online · {self._hostname} ({self._encoder} · {session_label})")
        self._switch_item.set_label(
            "Switch to KDE Desktop" if self._active_session == "gamemode" else "Switch to Game Mode"
        )
        self._switch_item.set_sensitive(True)
        self._portal_item.set_label(
            "Re-authorize Screen Sharing" if self._portal_ready else "Approve Screen Sharing"
        )
        self._portal_item.set_sensitive(True)
        self._toggle_service_item.set_label("Stop Service")
        return False

    def _on_open_dashboard(self, _item: Gtk.MenuItem) -> None:
        launcher = os.path.expanduser("~/.local/bin/bazzite-remote")
        if os.path.isfile(launcher) and os.access(launcher, os.X_OK):
            subprocess.Popen(
                [launcher],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            return
        self._on_open_browser(_item)

    def _on_open_browser(self, _item: Gtk.MenuItem) -> None:
        url = self._resolve_url()
        xdg_open = shutil.which("xdg-open")
        if xdg_open:
            subprocess.Popen(
                [xdg_open, url],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )

    def _on_copy_url(self, _item: Gtk.MenuItem) -> None:
        url = self._resolve_url()
        wl_copy = shutil.which("wl-copy")
        if wl_copy:
            try:
                proc = subprocess.Popen(
                    [wl_copy],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                proc.communicate(url.encode("utf-8"), timeout=2)
                _notify(f"Copied remote URL: {url}")
                return
            except Exception:
                pass
        try:
            cb = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
            cb.set_text(url, -1)
            cb.store()
            _notify(f"Copied remote URL: {url}")
        except Exception:
            _notify(f"Remote URL: {url}")

    def _on_authorize_portal(self, _item: Gtk.MenuItem) -> None:
        _notify("Opening KDE screen sharing permission prompt…")

        def _worker() -> None:
            ok, msg = _http_post_json("/api/v1/portal/authorize", {}, timeout=95.0)
            _notify(msg if ok else f"Screen sharing failed: {msg}")
            GLib.idle_add(self._trigger_refresh)

        threading.Thread(target=_worker, daemon=True).start()

    def _on_switch_session(self, _item: Gtk.MenuItem) -> None:
        target = "plasma" if self._active_session == "gamemode" else "gamescope"

        def _worker() -> None:
            ok, msg = _http_post_json("/api/v1/session/switch", {"target": target}, timeout=10.0)
            _notify(msg if ok else f"Session switch failed: {msg}")
            GLib.idle_add(self._trigger_refresh)

        threading.Thread(target=_worker, daemon=True).start()

    def _run_service_action(self, action: str, label: str) -> None:
        def _worker() -> None:
            try:
                res = subprocess.run(
                    ["systemctl", "--user", action, API_SERVICE],
                    capture_output=True,
                    text=True,
                    timeout=15,
                )
                if res.returncode == 0:
                    _notify(f"{label} Remote Desktop service.")
                else:
                    detail = (res.stderr or res.stdout).strip() or f"exit {res.returncode}"
                    _notify(f"Failed to {action} service: {detail}")
            except Exception as exc:
                _notify(f"Failed to {action} service: {exc}")
            GLib.idle_add(self._trigger_refresh)

        threading.Thread(target=_worker, daemon=True).start()

    def _on_restart_service(self, _item: Gtk.MenuItem) -> None:
        self._run_service_action("restart", "Restarted")

    def _on_toggle_service(self, _item: Gtk.MenuItem) -> None:
        if self._online:
            self._run_service_action("stop", "Stopped")
        else:
            self._run_service_action("start", "Started")

    def _on_signal(self) -> bool:
        Gtk.main_quit()
        return False

    def _on_quit(self, _item: Gtk.MenuItem) -> None:
        Gtk.main_quit()


def main() -> None:
    BazziteRemoteTray()
    Gtk.main()


if __name__ == "__main__":
    main()
