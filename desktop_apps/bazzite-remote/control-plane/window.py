#!/usr/bin/env python3
"""Native GTK 4 + Libadwaita + WebKit 6.0 desktop window for Remote Desktop."""

from __future__ import annotations

import os
import shutil
import signal
import subprocess
import sys
from urllib.parse import urlparse

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
gi.require_version("WebKit", "6.0")
from gi.repository import Adw, Gdk, Gio, GLib, Gtk, WebKit  # noqa: E402

APP_ID = "io.github.andranik136.RemoteDesktop"
DEFAULT_URL = "http://127.0.0.1:8787/"
DARK_BG_CSS = """
window, webview {
    background-color: #09090b;
}
headerbar {
    background-color: #09090b;
    color: #f4f4f5;
    box-shadow: none;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
"""


def _is_internal_url(url: str) -> bool:
    if not url:
        return True
    parsed = urlparse(url)
    if parsed.scheme in ("about", "blob", "data"):
        return True
    if parsed.scheme not in ("http", "https"):
        return False
    host = (parsed.hostname or "").lower()
    return host in ("127.0.0.1", "localhost", "::1") or host.endswith(".ts.net")


def _open_external(url: str) -> None:
    if not url:
        return
    xdg_open = shutil.which("xdg-open")
    if xdg_open:
        subprocess.Popen(
            [xdg_open, url],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )


def _configure_settings(settings: WebKit.Settings) -> None:
    flags = (
        ("set_enable_webrtc", True),
        ("set_enable_media_stream", True),
        ("set_enable_webgl", True),
        ("set_enable_smooth_scrolling", True),
        ("set_enable_javascript", True),
        ("set_javascript_can_access_clipboard", True),
        ("set_media_playback_requires_user_gesture", False),
        ("set_enable_developer_extras", False),
        ("set_enable_fullscreen", True),
    )
    for name, value in flags:
        setter = getattr(settings, name, None)
        if callable(setter):
            try:
                setter(value)
            except Exception:
                pass


class RemoteDesktopWindow(Adw.ApplicationWindow):
    def __init__(self, app: Adw.Application, initial_url: str) -> None:
        super().__init__(application=app, title="Remote Desktop")
        self._initial_url = initial_url
        self.set_default_size(1160, 760)
        self.set_size_request(420, 600)

        icon_name = "bazzite-remote"
        icon_theme = Gtk.IconTheme.get_for_display(Gdk.Display.get_default())
        local_icon_dir = os.path.expanduser("~/.local/share/icons/hicolor")
        if os.path.isdir(local_icon_dir) and icon_theme is not None:
            icon_theme.add_search_path(local_icon_dir)
        if icon_theme is not None and icon_theme.has_icon(icon_name):
            self.set_icon_name(icon_name)

        self._webview = WebKit.WebView()
        _configure_settings(self._webview.get_settings())
        rgba = Gdk.RGBA()
        rgba.parse("#09090b")
        try:
            self._webview.set_background_color(rgba)
        except Exception:
            pass

        self._retried_load = False
        self._webview.connect("decide-policy", self._on_decide_policy)
        self._webview.connect("permission-request", self._on_permission_request)
        self._webview.connect("create", self._on_create)
        self._webview.connect("load-changed", self._on_load_changed)
        self._webview.connect("load-failed", self._on_load_failed)
        self._webview.connect("notify::title", self._on_title_changed)

        toolbar_view = Adw.ToolbarView()
        header = Adw.HeaderBar()
        self._title_widget = Adw.WindowTitle(title="Remote Desktop", subtitle="")
        header.set_title_widget(self._title_widget)

        reload_btn = Gtk.Button(icon_name="view-refresh-symbolic")
        reload_btn.set_tooltip_text("Reload")
        reload_btn.connect("clicked", lambda _btn: self._webview.reload())
        header.pack_start(reload_btn)

        browser_btn = Gtk.Button(icon_name="external-link-symbolic")
        browser_btn.set_tooltip_text("Open in Web Browser")
        browser_btn.connect("clicked", self._on_open_browser)
        header.pack_end(browser_btn)

        toolbar_view.add_top_bar(header)
        toolbar_view.set_content(self._webview)
        self.set_content(toolbar_view)

        self._webview.load_uri(self._initial_url)

    def _on_load_changed(self, _webview: WebKit.WebView, event: WebKit.LoadEvent) -> None:
        if event == WebKit.LoadEvent.FINISHED:
            self._retried_load = False

    def _on_load_failed(
        self,
        webview: WebKit.WebView,
        _event: WebKit.LoadEvent,
        failing_uri: str,
        error: GLib.Error,
    ) -> bool:
        if not failing_uri or not _is_internal_url(failing_uri):
            return False
        if not self._retried_load:
            self._retried_load = True
            GLib.timeout_add(1500, lambda u=failing_uri: (webview.load_uri(u), False)[1])
            return True
        target = failing_uri.replace('"', "&quot;")
        msg = (error.message if error is not None else "Connection refused").replace("<", "&lt;")
        html = (
            "<!doctype html><html><head><meta charset='utf-8'>"
            "<style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;"
            "justify-content:center;background:#09090b;color:#f4f4f5;font-family:system-ui,sans-serif;"
            "text-align:center;padding:24px}h2{margin:0 0 8px;font-size:18px}p{margin:0 0 20px;"
            "color:#a1a1aa;font-size:13px;max-width:420px}button{background:#10b981;color:#052e16;"
            "border:none;border-radius:12px;padding:10px 20px;font-weight:700;cursor:pointer;font-size:13px}"
            "</style></head><body><h2>Waiting for Remote Desktop service…</h2>"
            f"<p>{msg}</p><button onclick=\"location.href='{target}'\">Retry Connection</button>"
            "</body></html>"
        )
        webview.load_html(html, failing_uri)
        return True

    def _on_title_changed(self, webview: WebKit.WebView, _param: object) -> None:
        title = (webview.get_title() or "").strip()
        if title:
            self.set_title(title)
            self._title_widget.set_title(title)

    def _on_open_browser(self, _btn: Gtk.Button) -> None:
        uri = self._webview.get_uri() or self._initial_url
        _open_external(uri)

    def _on_decide_policy(
        self,
        _webview: WebKit.WebView,
        decision: WebKit.PolicyDecision,
        decision_type: WebKit.PolicyDecisionType,
    ) -> bool:
        if decision_type in (
            WebKit.PolicyDecisionType.NAVIGATION_ACTION,
            WebKit.PolicyDecisionType.NEW_WINDOW_ACTION,
        ):
            action = decision.get_navigation_action()
            request = action.get_request() if action is not None else None
            uri = request.get_uri() if request is not None else ""
            if uri and not _is_internal_url(uri):
                decision.ignore()
                _open_external(uri)
                return True
            if decision_type == WebKit.PolicyDecisionType.NEW_WINDOW_ACTION and uri:
                decision.ignore()
                self._webview.load_uri(uri)
                return True
        return False

    def _on_create(
        self,
        _webview: WebKit.WebView,
        navigation_action: WebKit.NavigationAction,
    ) -> None:
        request = navigation_action.get_request() if navigation_action is not None else None
        uri = request.get_uri() if request is not None else ""
        if uri:
            if _is_internal_url(uri):
                self._webview.load_uri(uri)
            else:
                _open_external(uri)
        return None

    def _on_permission_request(
        self,
        webview: WebKit.WebView,
        request: WebKit.PermissionRequest,
    ) -> bool:
        uri = webview.get_uri() or self._initial_url
        if _is_internal_url(uri):
            request.allow()
            return True
        request.deny()
        return True

    def load_url(self, url: str) -> None:
        if url and url != self._webview.get_uri():
            self._webview.load_uri(url)


class RemoteDesktopApp(Adw.Application):
    def __init__(self, initial_url: str) -> None:
        super().__init__(
            application_id=APP_ID,
            flags=Gio.ApplicationFlags.DEFAULT_FLAGS,
        )
        self._initial_url = initial_url
        self._window: RemoteDesktopWindow | None = None

    def do_startup(self) -> None:
        Adw.Application.do_startup(self)
        style_mgr = Adw.StyleManager.get_default()
        if style_mgr is not None:
            style_mgr.set_color_scheme(Adw.ColorScheme.FORCE_DARK)

        display = Gdk.Display.get_default()
        if display is not None:
            provider = Gtk.CssProvider()
            provider.load_from_string(DARK_BG_CSS)
            Gtk.StyleContext.add_provider_for_display(
                display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
            )

    def do_activate(self) -> None:
        if self._window is None:
            self._window = RemoteDesktopWindow(self, self._initial_url)
        self._window.present()


def main() -> int:
    url = sys.argv[1].strip() if len(sys.argv) > 1 and sys.argv[1].strip() else DEFAULT_URL
    app = RemoteDesktopApp(url)

    try:
        gi.require_version("GLibUnix", "2.0")
        from gi.repository import GLibUnix

        GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, lambda: (app.quit(), False)[1])
        GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, lambda: (app.quit(), False)[1])
    except Exception:
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, lambda: (app.quit(), False)[1])
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, lambda: (app.quit(), False)[1])
    return app.run(None)


if __name__ == "__main__":
    raise SystemExit(main())
