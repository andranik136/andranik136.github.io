#!/usr/bin/env python3
"""Native GTK 4 + Libadwaita installer & launcher GUI for the Remote Desktop AppImage."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
import urllib.request
from pathlib import Path
from typing import Callable

APP_ID = "io.github.andranik136.RemoteDesktopInstaller"
DATA_DIR = Path.home() / ".local" / "share" / "bazzite-remote"
CONFIG_DIR = Path.home() / ".config" / "bazzite-remote"
VERSION_STAMP = DATA_DIR / ".version"
LOCAL_LAUNCHER = Path.home() / ".local" / "bin" / "bazzite-remote"
API_SERVICE = "bazzite-remote-api.service"
TRAY_SERVICE = "bazzite-remote-tray.service"
LOCAL_URL = "http://127.0.0.1:8787/"
STATUS_URL = "http://127.0.0.1:8787/api/v1/status"

UNINSTALL_PATHS = [
    Path.home() / ".config" / "systemd" / "user" / API_SERVICE,
    Path.home() / ".config" / "systemd" / "user" / TRAY_SERVICE,
    Path.home() / ".local" / "bin" / "bazzite-remote",
    Path.home() / ".local" / "share" / "applications" / "bazzite-remote.desktop",
    Path.home() / "Desktop" / "bazzite-remote.desktop",
    Path.home() / ".local" / "share" / "icons" / "hicolor" / "scalable" / "apps" / "bazzite-remote.svg",
]

CSS = b"""
window.rd-window {
    background-color: #09090b;
    color: #f4f4f5;
}
.rd-card {
    background-color: #18181b;
    border: 1px solid #27272a;
    border-radius: 16px;
    padding: 16px;
}
.rd-pill-ok {
    background-color: rgba(16, 185, 129, 0.16);
    border: 1px solid rgba(52, 211, 153, 0.45);
    color: #6ee7b7;
    border-radius: 999px;
    padding: 3px 12px;
    font-size: 12px;
    font-weight: 600;
}
.rd-pill-warn {
    background-color: rgba(245, 158, 11, 0.16);
    border: 1px solid rgba(251, 191, 36, 0.45);
    color: #fcd34d;
    border-radius: 999px;
    padding: 3px 12px;
    font-size: 12px;
    font-weight: 600;
}
.rd-pill-muted {
    background-color: #27272a;
    border: 1px solid #3f3f46;
    color: #d4d4d8;
    border-radius: 999px;
    padding: 3px 12px;
    font-size: 12px;
    font-weight: 600;
}
.rd-banner-ok {
    background-color: rgba(16, 185, 129, 0.12);
    border: 1px solid rgba(52, 211, 153, 0.4);
    border-radius: 12px;
    padding: 10px 14px;
    color: #a7f3d0;
}
.rd-banner-err {
    background-color: rgba(239, 68, 68, 0.12);
    border: 1px solid rgba(248, 113, 113, 0.4);
    border-radius: 12px;
    padding: 10px 14px;
    color: #fecaca;
}
.rd-primary-btn {
    background-image: none;
    background-color: #10b981;
    color: #052e16;
    border-radius: 12px;
    font-weight: 700;
    padding: 10px 20px;
}
.rd-primary-btn:hover {
    background-color: #34d399;
}
.rd-log-view {
    background-color: #09090b;
    color: #d4d4d8;
    font-family: monospace;
    font-size: 12px;
    padding: 10px;
}
.rd-muted {
    color: #a1a1aa;
}
"""


def _resolve_share_dir() -> Path:
    appdir_env = os.environ.get("REMOTE_DESKTOP_APPDIR")
    if appdir_env:
        candidate = Path(appdir_env) / "usr" / "share" / "remote-desktop"
        if candidate.is_dir():
            return candidate
    return Path(__file__).resolve().parent.parent


def _read_version(path: Path) -> str:
    try:
        val = path.read_text(encoding="utf-8").strip()
        return val or "0.0.0"
    except OSError:
        return "0.0.0"


def _service_active(unit: str) -> bool:
    try:
        res = subprocess.run(
            ["systemctl", "--user", "is-active", "--quiet", unit],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        return res.returncode == 0
    except OSError:
        return False


def _detect_state(app_version: str) -> tuple[str, str, bool]:
    """Return (label, css_class, is_installed)."""
    installed = (DATA_DIR / "venv" / "bin" / "uvicorn").exists()
    if not installed:
        return "Not Installed", "rd-pill-muted", False
    inst_ver = _read_version(VERSION_STAMP)
    if inst_ver != "0.0.0" and inst_ver != app_version:
        return f"Update Available ({inst_ver} → {app_version})", "rd-pill-warn", True
    if _service_active(API_SERVICE):
        return "Running", "rd-pill-ok", True
    return "Stopped", "rd-pill-warn", True


def _run_system_checks() -> list[tuple[str, str, str]]:
    """Return list of (name, status_text, level) where level in {'ok','warn','err'}."""
    checks: list[tuple[str, str, str]] = []

    py_ok = subprocess.run(
        [sys.executable, "-m", "venv", "--help"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    ).returncode == 0
    if py_ok:
        ver = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"
        checks.append(("Python 3 & venv", f"Ready ({ver})", "ok"))
    else:
        checks.append(("Python 3 & venv", "Missing python3-venv package", "err"))

    gst_missing: list[str] = []
    if shutil.which("gst-inspect-1.0"):
        for plugin in ("pipewiresrc", "videoconvert", "videorate", "appsink"):
            res = subprocess.run(
                ["gst-inspect-1.0", plugin],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
            if res.returncode != 0:
                gst_missing.append(plugin)
    else:
        gst_missing.append("gstreamer1")
    if not gst_missing:
        checks.append(("GStreamer & PipeWire", "Ready", "ok"))
    else:
        checks.append(("GStreamer & PipeWire", f"Missing: {', '.join(gst_missing)}", "warn"))

    if not shutil.which("tailscale"):
        checks.append(("Tailscale (Optional)", "Not installed — Local Wi-Fi works without it", "muted"))
    else:
        daemon_res = subprocess.run(
            ["systemctl", "is-active", "--quiet", "tailscaled.service"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        ts_res = subprocess.run(
            ["tailscale", "status"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        if ts_res.returncode == 0:
            checks.append(("Tailscale (Optional)", "Connected", "ok"))
        elif daemon_res.returncode != 0:
            checks.append(("Tailscale (Optional)", "Inactive (setup wizard can start it)", "warn"))
        else:
            checks.append(("Tailscale (Optional)", "Not signed in (or use Local Wi-Fi)", "warn"))

    if shutil.which("systemctl") and shutil.which("loginctl"):
        checks.append(("systemd --user", "Ready", "ok"))
    else:
        checks.append(("systemd --user", "Unavailable", "err"))

    return checks


def _resolve_open_url() -> str:
    try:
        with urllib.request.urlopen(STATUS_URL, timeout=1.5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            val = ((data.get("tailscale") or {}).get("web_url") or "").strip()
            if val:
                return val
    except Exception:
        pass
    return LOCAL_URL


def _open_remote_desktop() -> None:
    if LOCAL_LAUNCHER.is_file() and os.access(LOCAL_LAUNCHER, os.X_OK):
        subprocess.Popen(
            [str(LOCAL_LAUNCHER)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return
    url = _resolve_open_url()
    if shutil.which("xdg-open"):
        subprocess.Popen(
            ["xdg-open", url],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )


def _uninstall_user_space(log_fn: Callable[[str], None]) -> bool:
    log_fn("[uninstall] Stopping and disabling systemd user services...")
    subprocess.run(
        ["systemctl", "--user", "disable", "--now", API_SERVICE, TRAY_SERVICE],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    for path in UNINSTALL_PATHS:
        try:
            if path.exists() or path.is_symlink():
                path.unlink()
                log_fn(f"[uninstall] Removed {path}")
        except OSError as exc:
            log_fn(f"[uninstall] WARN: Could not remove {path}: {exc}")

    for directory in (DATA_DIR, CONFIG_DIR):
        try:
            if directory.exists():
                shutil.rmtree(directory)
                log_fn(f"[uninstall] Removed {directory}")
        except OSError as exc:
            log_fn(f"[uninstall] WARN: Could not remove {directory}: {exc}")

    subprocess.run(
        ["systemctl", "--user", "daemon-reload"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    if shutil.which("tailscale"):
        subprocess.run(
            ["tailscale", "serve", "off"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    if shutil.which("kbuildsycoca6"):
        subprocess.run(
            ["kbuildsycoca6", "--noincremental"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    log_fn("[uninstall] Remote Desktop has been removed from user space.")
    return True


def _run_gtk4() -> int:
    import gi

    gi.require_version("Gtk", "4.0")
    gi.require_version("Adw", "1")
    from gi.repository import Adw, Gdk, GLib, Gtk

    share_dir = _resolve_share_dir()
    app_version = _read_version(share_dir / "VERSION")
    bootstrap_path = share_dir / "bootstrap.sh"
    icon_svg = share_dir / "desktop" / "bazzite-remote.svg"

    class InstallerWindow(Adw.ApplicationWindow):
        def __init__(self, app: Adw.Application) -> None:
            super().__init__(application=app, title="Remote Desktop")
            self.set_default_size(640, 620)
            self.add_css_class("rd-window")
            self._busy = False

            toolbar_view = Adw.ToolbarView()
            header = Adw.HeaderBar()
            header.set_title_widget(Gtk.Label(label="Remote Desktop"))
            toolbar_view.add_top_bar(header)

            scrolled = Gtk.ScrolledWindow(vexpand=True, hexpand=True)
            scrolled.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)

            content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=16)
            content.set_margin_top(20)
            content.set_margin_bottom(24)
            content.set_margin_start(24)
            content.set_margin_end(24)

            # Hero header card
            hero = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=14)
            hero.add_css_class("rd-card")
            hero.set_valign(Gtk.Align.CENTER)

            if icon_svg.is_file():
                logo = Gtk.Image.new_from_file(str(icon_svg))
                logo.set_pixel_size(56)
                hero.append(logo)

            hero_text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4, hexpand=True)
            title_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
            title_lbl = Gtk.Label(label="Remote Desktop", xalign=0)
            title_lbl.add_css_class("title-2")
            ver_lbl = Gtk.Label(label=f"v{app_version}")
            ver_lbl.add_css_class("rd-pill-muted")
            title_row.append(title_lbl)
            title_row.append(ver_lbl)
            sub_lbl = Gtk.Label(
                label="Low-latency Bazzite Linux / KDE Wayland remote desktop over Tailscale HTTPS.",
                xalign=0,
                wrap=True,
            )
            sub_lbl.add_css_class("rd-muted")
            hero_text.append(title_row)
            hero_text.append(sub_lbl)
            hero.append(hero_text)

            self.status_pill = Gtk.Label(label="Checking…")
            self.status_pill.set_valign(Gtk.Align.CENTER)
            hero.append(self.status_pill)
            content.append(hero)

            # Status banner (hidden until install/error/uninstall finishes)
            self.banner = Gtk.Label(xalign=0, wrap=True, visible=False)
            content.append(self.banner)

            # System checks card
            checks_card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
            checks_card.add_css_class("rd-card")
            checks_title = Gtk.Label(label="System Checks", xalign=0)
            checks_title.add_css_class("heading")
            checks_card.append(checks_title)

            self.checks_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
            checks_card.append(self.checks_box)
            content.append(checks_card)

            # Progress + log expander
            prog_card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
            prog_card.add_css_class("rd-card")

            self.step_label = Gtk.Label(
                label="Ready to install in user space (no rpm-ostree, Node, or Podman required).",
                xalign=0,
                wrap=True,
            )
            self.progress = Gtk.ProgressBar(fraction=0.0)
            self.progress.set_visible(False)

            self.log_expander = Gtk.Expander(label="Installation Log")
            log_scroll = Gtk.ScrolledWindow(min_content_height=170)
            log_scroll.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
            self.log_view = Gtk.TextView(editable=False, cursor_visible=False, monospace=True)
            self.log_view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
            self.log_view.add_css_class("rd-log-view")
            self.log_buffer = self.log_view.get_buffer()
            log_scroll.set_child(self.log_view)
            self.log_expander.set_child(log_scroll)

            prog_card.append(self.step_label)
            prog_card.append(self.progress)
            prog_card.append(self.log_expander)
            content.append(prog_card)

            # Actions row
            actions = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
            actions.set_halign(Gtk.Align.END)

            self.uninstall_btn = Gtk.Button(label="Uninstall")
            self.uninstall_btn.add_css_class("destructive-action")
            self.uninstall_btn.connect("clicked", self._on_uninstall_clicked)

            self.reinstall_btn = Gtk.Button(label="Reinstall")
            self.reinstall_btn.connect("clicked", self._on_install_clicked)

            self.primary_btn = Gtk.Button(label="Install & Launch")
            self.primary_btn.add_css_class("rd-primary-btn")
            self.primary_btn.connect("clicked", self._on_primary_clicked)

            actions.append(self.uninstall_btn)
            actions.append(self.reinstall_btn)
            actions.append(self.primary_btn)
            content.append(actions)

            scrolled.set_child(content)
            toolbar_view.set_content(scrolled)
            self.set_content(toolbar_view)

            self._refresh_status()
            self._populate_checks()

        def _populate_checks(self) -> None:
            child = self.checks_box.get_first_child()
            while child is not None:
                nxt = child.get_next_sibling()
                self.checks_box.remove(child)
                child = nxt
            for name, detail, level in _run_system_checks():
                row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=12)
                name_lbl = Gtk.Label(label=name, xalign=0, hexpand=True)
                pill = Gtk.Label(label=detail)
                pill.add_css_class(
                    "rd-pill-ok" if level == "ok" else ("rd-pill-warn" if level == "warn" else "rd-pill-muted")
                )
                row.append(name_lbl)
                row.append(pill)
                self.checks_box.append(row)

        def _refresh_status(self) -> None:
            label, css_class, installed = _detect_state(app_version)
            for cls in ("rd-pill-ok", "rd-pill-warn", "rd-pill-muted"):
                self.status_pill.remove_css_class(cls)
            self.status_pill.set_text(label)
            self.status_pill.add_css_class(css_class)

            self._installed = installed
            self._running = label == "Running"
            self.uninstall_btn.set_visible(installed)
            self.reinstall_btn.set_visible(installed and label == "Running")

            if not installed:
                self.primary_btn.set_label("Install & Launch")
            elif label.startswith("Update Available"):
                self.primary_btn.set_label("Update & Restart")
            elif self._running:
                self.primary_btn.set_label("Open Remote Desktop")
            else:
                self.primary_btn.set_label("Start & Open")

        def _show_banner(self, text: str, ok: bool = True) -> None:
            self.banner.remove_css_class("rd-banner-ok")
            self.banner.remove_css_class("rd-banner-err")
            self.banner.add_css_class("rd-banner-ok" if ok else "rd-banner-err")
            self.banner.set_text(text)
            self.banner.set_visible(True)

        def _append_log(self, line: str) -> None:
            end_iter = self.log_buffer.get_end_iter()
            self.log_buffer.insert(end_iter, line.rstrip("\n") + "\n")
            mark = self.log_buffer.create_mark(None, self.log_buffer.get_end_iter(), False)
            self.log_view.scroll_to_mark(mark, 0.0, False, 0.0, 0.0)
            self.log_buffer.delete_mark(mark)

        def _set_busy(self, busy: bool) -> None:
            self._busy = busy
            self.primary_btn.set_sensitive(not busy)
            self.reinstall_btn.set_sensitive(not busy)
            self.uninstall_btn.set_sensitive(not busy)
            self.progress.set_visible(busy)

        def _on_primary_clicked(self, _btn: Gtk.Button) -> None:
            if self._busy:
                return
            if self._installed and self._running:
                _open_remote_desktop()
                self._show_banner("Opened Remote Desktop in your browser.")
                return
            if self._installed and not self.status_pill.get_text().startswith("Update"):
                subprocess.run(
                    ["systemctl", "--user", "start", API_SERVICE, TRAY_SERVICE],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    check=False,
                )
                self._refresh_status()
                _open_remote_desktop()
                self._show_banner("Started Remote Desktop and opened your browser.")
                return
            self._start_install()

        def _on_install_clicked(self, _btn: Gtk.Button) -> None:
            if not self._busy:
                self._start_install()

        def _start_install(self) -> None:
            self.banner.set_visible(False)
            self.log_buffer.set_text("")
            self.log_expander.set_expanded(True)
            self._set_busy(True)
            self.step_label.set_text("Installing Remote Desktop in user space…")
            self.progress.set_fraction(0.08)

            def worker() -> None:
                env = os.environ.copy()
                env["REMOTE_DESKTOP_NONINTERACTIVE"] = "1"
                try:
                    proc = subprocess.Popen(
                        ["bash", str(bootstrap_path)],
                        stdout=subprocess.PIPE,
                        stderr=subprocess.STDOUT,
                        text=True,
                        env=env,
                        bufsize=1,
                    )
                except OSError as exc:
                    GLib.idle_add(self._finish_install, False, f"Failed to launch installer: {exc}")
                    return

                step_hints = [
                    ("Checking prerequisites", 0.15),
                    ("Creating user-space directories", 0.25),
                    ("Setting up Python virtual environment", 0.35),
                    ("Installing Python dependencies", 0.55),
                    ("Using pre-built frontend", 0.72),
                    ("Building web/", 0.72),
                    ("Installing systemd user unit", 0.85),
                    ("KDE desktop integration", 0.94),
                    ("Bootstrap complete", 1.0),
                ]
                assert proc.stdout is not None
                last_error_line = ""
                for raw in proc.stdout:
                    line = raw.rstrip("\n")
                    GLib.idle_add(self._append_log, line)
                    if "[bazzite-remote] ERROR:" in line:
                        last_error_line = line.split("ERROR:", 1)[1].strip()
                    for marker, frac in step_hints:
                        if marker in line:
                            GLib.idle_add(self._update_progress, frac, line.replace("[bazzite-remote] ", ""))
                            break

                code = proc.wait()
                if code == 0:
                    GLib.idle_add(self._finish_install, True, "Installed! Launching Remote Desktop…")
                else:
                    detail = f" — {last_error_line}" if last_error_line else ""
                    GLib.idle_add(
                        self._finish_install,
                        False,
                        f"Installation exited with code {code}{detail} (Expand Installation Log for details.)",
                    )

            threading.Thread(target=worker, daemon=True).start()

        def _update_progress(self, fraction: float, text: str) -> None:
            self.progress.set_fraction(fraction)
            self.step_label.set_text(text)

        def _finish_install(self, ok: bool, message: str) -> None:
            self._set_busy(False)
            self._refresh_status()
            self._populate_checks()
            self.step_label.set_text(message)
            self._show_banner(message, ok=ok)
            if ok:
                _open_remote_desktop()

        def _on_uninstall_clicked(self, _btn: Gtk.Button) -> None:
            if self._busy:
                return
            dialog = Adw.MessageDialog.new(
                self,
                "Uninstall Remote Desktop?",
                "This stops both background services and removes user-space files, launchers, and saved configuration.",
            )
            dialog.add_response("cancel", "Cancel")
            dialog.add_response("remove", "Uninstall")
            dialog.set_response_appearance("remove", Adw.ResponseAppearance.DESTRUCTIVE)
            dialog.set_default_response("cancel")
            dialog.set_close_response("cancel")
            dialog.connect("response", self._on_uninstall_confirmed)
            dialog.present()

        def _on_uninstall_confirmed(self, _dialog: Adw.MessageDialog, response: str) -> None:
            if response != "remove":
                return
            self.banner.set_visible(False)
            self.log_buffer.set_text("")
            self.log_expander.set_expanded(True)
            self._set_busy(True)
            self.step_label.set_text("Uninstalling Remote Desktop…")

            def worker() -> None:
                _uninstall_user_space(lambda line: GLib.idle_add(self._append_log, line))
                GLib.idle_add(self._finish_uninstall)

            threading.Thread(target=worker, daemon=True).start()

        def _finish_uninstall(self) -> None:
            self._set_busy(False)
            self._refresh_status()
            self._populate_checks()
            self.step_label.set_text("Remote Desktop has been uninstalled.")
            self._show_banner("Remote Desktop was removed from user space.", ok=True)

    class InstallerApp(Adw.Application):
        def __init__(self) -> None:
            super().__init__(application_id=APP_ID)

        def do_activate(self) -> None:
            style = Adw.StyleManager.get_default()
            style.set_color_scheme(Adw.ColorScheme.FORCE_DARK)
            provider = Gtk.CssProvider()
            provider.load_from_data(CSS)
            display = Gdk.Display.get_default()
            if display is not None:
                Gtk.StyleContext.add_provider_for_display(
                    display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
                )
            win = self.props.active_window
            if win is None:
                win = InstallerWindow(self)
            win.present()

    return InstallerApp().run(None)


def _run_terminal_fallback() -> int:
    share_dir = _resolve_share_dir()
    bootstrap_path = share_dir / "bootstrap.sh"
    print("GTK 4 / Libadwaita not available — running terminal installer...")
    res = subprocess.run(["bash", str(bootstrap_path)], check=False)
    if res.returncode == 0:
        _open_remote_desktop()
    return res.returncode


def main() -> int:
    try:
        return _run_gtk4()
    except Exception as exc:
        print(f"[remote-desktop] GUI unavailable ({exc}); falling back to terminal installer.", file=sys.stderr)
        return _run_terminal_fallback()


if __name__ == "__main__":
    sys.exit(main())
