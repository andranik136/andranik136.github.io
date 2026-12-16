"""GTK4 + Libadwaita desktop UI for dragging, confirming, and installing AppImages."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Optional
from urllib.parse import unquote, urlparse

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Adw, Gdk, Gio, GLib, GObject, Gtk  # noqa: E402

from .installer import install_appimage  # noqa: E402
from .models import InstallPaths, InstallResult, StepStatus  # noqa: E402
from .naming import (  # noqa: E402
    build_install_plan,
    derive_app_name,
    is_appimage_filename,
)

APP_ID = "io.github.andranik136.AppImageInstaller"
ASSETS_DIR = Path(__file__).resolve().parents[1] / "assets"
APP_ICON_SVG = ASSETS_DIR / f"{APP_ID}.svg"
APP_ICON_PNG = ASSETS_DIR / f"{APP_ID}.png"

_CSS = """
.drop-zone {
    border: 2px dashed alpha(@accent_color, 0.45);
    border-radius: 16px;
    background-color: alpha(@card_bg_color, 0.75);
    transition: all 150ms ease-in-out;
}
.drop-zone-active {
    border-color: @accent_color;
    background-color: alpha(@accent_color, 0.14);
}
.drop-zone-loaded {
    border-style: solid;
    border-color: alpha(@accent_color, 0.65);
}
.monospace-log {
    font-family: monospace;
    font-size: 0.9em;
}
"""


def _extract_dropped_path(value: object) -> Optional[Path]:
    """Extract a local filesystem Path from a GTK4 DropTarget payload."""
    if isinstance(value, Gdk.FileList):
        files = value.get_files()
        for gfile in files:
            path_str = gfile.get_path()
            if path_str:
                return Path(path_str)
    elif isinstance(value, Gio.File):
        path_str = value.get_path()
        if path_str:
            return Path(path_str)
    elif isinstance(value, str):
        for raw_line in value.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("file://"):
                parsed = urlparse(line)
                return Path(unquote(parsed.path))
            return Path(line)
    return None


class AppImageInstallerWindow(Adw.ApplicationWindow):
    """Main window featuring an AppImage drop zone, name confirmation, and install log."""

    def __init__(
        self,
        app: Adw.Application,
        initial_file: Optional[Path] = None,
    ) -> None:
        super().__init__(application=app)
        self.set_title("AppImage Installer")
        self.set_icon_name(APP_ID)
        Gtk.Window.set_default_icon_name(APP_ID)
        self.set_default_size(640, 720)
        self.set_size_request(480, 560)

        self._paths = InstallPaths.from_environment()
        self._selected_file: Optional[Path] = None
        self._installing = False

        self._install_css()
        self._build_ui()

        if initial_file is not None:
            self.load_appimage_file(initial_file)

    def _install_css(self) -> None:
        provider = Gtk.CssProvider()
        provider.load_from_data(_CSS.encode("utf-8"))
        display = Gdk.Display.get_default()
        if display is not None:
            Gtk.StyleContext.add_provider_for_display(
                display,
                provider,
                Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
            )

    def _build_ui(self) -> None:
        toolbar_view = Adw.ToolbarView()
        self.set_content(toolbar_view)

        header = Adw.HeaderBar()
        toolbar_view.add_top_bar(header)

        self._banner = Adw.Banner()
        self._banner.set_revealed(False)
        toolbar_view.add_top_bar(self._banner)

        scrolled = Gtk.ScrolledWindow()
        scrolled.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        toolbar_view.set_content(scrolled)

        clamp = Adw.Clamp()
        clamp.set_maximum_size(600)
        clamp.set_margin_top(18)
        clamp.set_margin_bottom(24)
        clamp.set_margin_start(18)
        clamp.set_margin_end(18)
        scrolled.set_child(clamp)

        root_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=18)
        clamp.set_child(root_box)

        # 1. Drag & Drop zone
        self._drop_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        self._drop_box.add_css_class("drop-zone")
        self._drop_box.set_margin_top(2)
        self._drop_box.set_margin_bottom(2)
        self._drop_box.set_valign(Gtk.Align.FILL)
        self._drop_box.set_halign(Gtk.Align.FILL)
        self._drop_box.set_vexpand(False)

        inner_drop = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        inner_drop.set_margin_top(24)
        inner_drop.set_margin_bottom(24)
        inner_drop.set_margin_start(20)
        inner_drop.set_margin_end(20)
        inner_drop.set_halign(Gtk.Align.CENTER)
        self._drop_box.append(inner_drop)

        if APP_ICON_SVG.is_file():
            self._drop_icon = Gtk.Image.new_from_file(str(APP_ICON_SVG))
            self._drop_icon.set_pixel_size(64)
        elif APP_ICON_PNG.is_file():
            self._drop_icon = Gtk.Image.new_from_file(str(APP_ICON_PNG))
            self._drop_icon.set_pixel_size(64)
        else:
            self._drop_icon = Gtk.Image.new_from_icon_name("system-software-install-symbolic")
            self._drop_icon.set_pixel_size(48)
            self._drop_icon.add_css_class("accent")
        inner_drop.append(self._drop_icon)

        self._drop_title = Gtk.Label(label="Drop a .AppImage file here")
        self._drop_title.add_css_class("title-3")
        self._drop_title.set_wrap(True)
        self._drop_title.set_justify(Gtk.Justification.CENTER)
        inner_drop.append(self._drop_title)

        self._drop_subtitle = Gtk.Label(
            label="Installs to ~/Applications, extracts icon, and adds KDE menu & Desktop launchers"
        )
        self._drop_subtitle.add_css_class("dim-label")
        self._drop_subtitle.set_wrap(True)
        self._drop_subtitle.set_justify(Gtk.Justification.CENTER)
        inner_drop.append(self._drop_subtitle)

        self._choose_button = Gtk.Button(label="Choose .AppImage…")
        self._choose_button.set_halign(Gtk.Align.CENTER)
        self._choose_button.set_margin_top(6)
        self._choose_button.add_css_class("pill")
        self._choose_button.connect("clicked", self._on_choose_clicked)
        inner_drop.append(self._choose_button)

        # Configure Drag-and-Drop controller
        drop_target = Gtk.DropTarget.new(GObject.TYPE_NONE, Gdk.DragAction.COPY)
        drop_target.set_gtypes([Gdk.FileList, Gio.File, GObject.TYPE_STRING])
        drop_target.connect("enter", self._on_drop_enter)
        drop_target.connect("leave", self._on_drop_leave)
        drop_target.connect("drop", self._on_drop)
        self._drop_box.add_controller(drop_target)

        root_box.append(self._drop_box)

        # 2. App name confirmation & install plan preview
        config_group = Adw.PreferencesGroup()
        config_group.set_title("Application Details")
        config_group.set_description("Confirm or edit the app name before installing.")
        root_box.append(config_group)

        self._name_row = Adw.EntryRow()
        self._name_row.set_title("App Name")
        self._name_row.connect("changed", self._on_name_changed)
        config_group.add(self._name_row)

        self._binary_row = Adw.ActionRow()
        self._binary_row.set_title("Install Location")
        self._binary_row.set_subtitle("Select an AppImage to preview path")
        self._binary_row.add_prefix(
            Gtk.Image.new_from_icon_name("folder-symbolic")
        )
        config_group.add(self._binary_row)

        self._icon_row = Adw.ActionRow()
        self._icon_row.set_title("Icon Target")
        self._icon_row.set_subtitle("~/.local/share/icons/hicolor/256x256/apps/")
        self._icon_row.add_prefix(
            Gtk.Image.new_from_icon_name("image-x-generic-symbolic")
        )
        config_group.add(self._icon_row)

        self._desktop_row = Adw.ActionRow()
        self._desktop_row.set_title("Launchers")
        self._desktop_row.set_subtitle("~/.local/share/applications/ & ~/Desktop/")
        self._desktop_row.add_prefix(
            Gtk.Image.new_from_icon_name("applications-other-symbolic")
        )
        config_group.add(self._desktop_row)

        # 3. Install action row
        action_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=12)
        action_box.set_halign(Gtk.Align.CENTER)
        root_box.append(action_box)

        self._spinner = Gtk.Spinner()
        self._spinner.set_visible(False)
        action_box.append(self._spinner)

        self._install_button = Gtk.Button(label="Install AppImage")
        self._install_button.add_css_class("suggested-action")
        self._install_button.add_css_class("pill")
        self._install_button.set_sensitive(False)
        self._install_button.connect("clicked", self._on_install_clicked)
        action_box.append(self._install_button)

        self._progress_label = Gtk.Label(label="")
        self._progress_label.add_css_class("dim-label")
        self._progress_label.set_halign(Gtk.Align.CENTER)
        self._progress_label.set_wrap(True)
        self._progress_label.set_visible(False)
        root_box.append(self._progress_label)

        # 4. Results & detailed logs
        self._results_group = Adw.PreferencesGroup()
        self._results_group.set_title("Installation Status")
        self._results_group.set_visible(False)
        root_box.append(self._results_group)

        self._step_rows: list[Gtk.Widget] = []

        self._log_expander = Adw.ExpanderRow()
        self._log_expander.set_title("Detailed Execution Log")
        self._log_expander.set_subtitle("View command outputs and diagnostics")
        self._log_expander.set_visible(False)

        log_scroll = Gtk.ScrolledWindow()
        log_scroll.set_min_content_height(180)
        log_scroll.set_max_content_height(260)
        log_scroll.set_margin_top(6)
        log_scroll.set_margin_bottom(8)
        log_scroll.set_margin_start(8)
        log_scroll.set_margin_end(8)

        self._log_view = Gtk.TextView()
        self._log_view.set_editable(False)
        self._log_view.set_cursor_visible(False)
        self._log_view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        self._log_view.add_css_class("monospace-log")
        log_scroll.set_child(self._log_view)
        self._log_expander.add_row(log_scroll)

        self._log_group = Adw.PreferencesGroup()
        self._log_group.set_visible(False)
        self._log_group.add(self._log_expander)
        root_box.append(self._log_group)

    def _set_banner(self, text: str, revealed: bool = True) -> None:
        self._banner.set_title(text)
        self._banner.set_revealed(revealed)

    def _on_drop_enter(self, _target: Gtk.DropTarget, _x: float, _y: float) -> Gdk.DragAction:
        self._drop_box.add_css_class("drop-zone-active")
        return Gdk.DragAction.COPY

    def _on_drop_leave(self, _target: Gtk.DropTarget) -> None:
        self._drop_box.remove_css_class("drop-zone-active")

    def _on_drop(
        self,
        _target: Gtk.DropTarget,
        value: object,
        _x: float,
        _y: float,
    ) -> bool:
        self._drop_box.remove_css_class("drop-zone-active")
        if self._installing:
            return False
        path = _extract_dropped_path(value)
        if path is None:
            self._set_banner("Could not read dropped file path.")
            return False
        self.load_appimage_file(path)
        return True

    def _on_choose_clicked(self, _button: Gtk.Button) -> None:
        if self._installing:
            return
        dialog = Gtk.FileDialog()
        dialog.set_title("Select AppImage")

        appimage_filter = Gtk.FileFilter()
        appimage_filter.set_name("AppImage files (*.AppImage)")
        appimage_filter.add_pattern("*.AppImage")
        appimage_filter.add_pattern("*.appimage")

        all_filter = Gtk.FileFilter()
        all_filter.set_name("All files")
        all_filter.add_pattern("*")

        filters = Gio.ListStore.new(Gtk.FileFilter)
        filters.append(appimage_filter)
        filters.append(all_filter)
        dialog.set_filters(filters)
        dialog.set_default_filter(appimage_filter)

        dialog.open(self, None, self._on_file_dialog_done)

    def _on_file_dialog_done(self, dialog: Gtk.FileDialog, res: Gio.AsyncResult) -> None:
        try:
            gfile = dialog.open_finish(res)
        except GLib.Error:
            return
        if gfile is None:
            return
        path_str = gfile.get_path()
        if path_str:
            self.load_appimage_file(Path(path_str))

    def load_appimage_file(self, path: Path) -> None:
        """Load an AppImage path into the confirmation UI."""
        resolved = path.expanduser()
        if not resolved.exists() or not resolved.is_file():
            self._set_banner(f"File not found: {resolved}")
            return

        self._selected_file = resolved
        self._drop_box.add_css_class("drop-zone-loaded")
        self._drop_title.set_text(resolved.name)
        self._drop_subtitle.set_text(str(resolved.parent))

        if not is_appimage_filename(resolved):
            self._set_banner(
                f"Warning: '{resolved.name}' does not end with .AppImage. You can still install it."
            )
        else:
            self._set_banner("", revealed=False)

        derived = derive_app_name(resolved)
        self._name_row.set_text(derived)
        self._update_plan_preview()
        self._install_button.set_sensitive(True)

    def _on_name_changed(self, _entry: Adw.EntryRow) -> None:
        self._update_plan_preview()

    def _update_plan_preview(self) -> None:
        if self._selected_file is None:
            return
        app_name = self._name_row.get_text().strip() or derive_app_name(self._selected_file)
        plan = build_install_plan(self._selected_file, app_name, paths=self._paths)
        self._binary_row.set_subtitle(str(plan.target_appimage))
        self._icon_row.set_subtitle(f"{plan.icon_dir_256}/{plan.slug}.png (or .svg)")
        self._desktop_row.set_subtitle(
            f"{plan.app_menu_desktop_file} & {plan.desktop_shortcut_file}"
        )

    def _clear_step_rows(self) -> None:
        for row in self._step_rows:
            self._results_group.remove(row)
        self._step_rows.clear()

    def _on_install_clicked(self, _button: Gtk.Button) -> None:
        if self._selected_file is None or self._installing:
            return

        app_name = self._name_row.get_text().strip() or derive_app_name(self._selected_file)
        self._installing = True
        self._set_banner("", revealed=False)
        self._install_button.set_sensitive(False)
        self._choose_button.set_sensitive(False)
        self._name_row.set_sensitive(False)
        self._spinner.set_visible(True)
        self._spinner.start()
        self._progress_label.set_visible(True)
        self._progress_label.set_text("Starting installation…")
        self._results_group.set_visible(False)
        self._log_group.set_visible(False)
        self._clear_step_rows()

        source_path = self._selected_file

        def worker() -> None:
            result = install_appimage(
                source_appimage=source_path,
                app_name=app_name,
                paths=self._paths,
                progress_cb=lambda msg: GLib.idle_add(self._on_progress, msg),
            )
            GLib.idle_add(self._on_install_finished, result)

        threading.Thread(target=worker, daemon=True).start()

    def _on_progress(self, message: str) -> bool:
        self._progress_label.set_text(message)
        return False

    def _on_install_finished(self, result: InstallResult) -> bool:
        self._installing = False
        self._spinner.stop()
        self._spinner.set_visible(False)
        self._progress_label.set_visible(False)
        self._install_button.set_sensitive(True)
        self._choose_button.set_sensitive(True)
        self._name_row.set_sensitive(True)

        # Preview extracted or fallback icon in the drop zone if available
        if result.installed_icon and result.installed_icon.is_file():
            self._drop_icon.set_from_file(str(result.installed_icon))
            self._drop_icon.remove_css_class("accent")

        if result.success:
            self._set_banner(
                f"Installed '{result.plan.app_name}' to Applications, KDE Menu, and Desktop."
            )
        else:
            self._set_banner(
                f"Installation finished with errors: {result.error_message or 'Check logs below.'}"
            )

        self._clear_step_rows()
        for step in result.steps:
            row = Adw.ActionRow()
            row.set_title(step.title)
            row.set_subtitle(step.message)

            if step.status == StepStatus.SUCCESS:
                icon = Gtk.Image.new_from_icon_name("emblem-ok-symbolic")
                icon.add_css_class("success")
            elif step.status == StepStatus.WARNING:
                icon = Gtk.Image.new_from_icon_name("dialog-warning-symbolic")
                icon.add_css_class("warning")
            elif step.status == StepStatus.SKIPPED:
                icon = Gtk.Image.new_from_icon_name("go-next-symbolic")
                icon.add_css_class("dim-label")
            else:
                icon = Gtk.Image.new_from_icon_name("dialog-error-symbolic")
                icon.add_css_class("error")

            row.add_prefix(icon)
            self._results_group.add(row)
            self._step_rows.append(row)

        self._results_group.set_visible(True)

        buf = self._log_view.get_buffer()
        buf.set_text(result.format_log())
        self._log_group.set_visible(True)
        self._log_expander.set_visible(True)
        self._log_expander.set_expanded(not result.success)
        return False


class AppImageInstallerApp(Adw.Application):
    """GTK4/Libadwaita application wrapper supporting optional file argument."""

    def __init__(self, initial_file: Optional[Path] = None) -> None:
        super().__init__(
            application_id=APP_ID,
            flags=Gio.ApplicationFlags.HANDLES_OPEN,
        )
        self._initial_file = initial_file
        self._window: Optional[AppImageInstallerWindow] = None

    def do_activate(self) -> None:
        if self._window is None:
            self._window = AppImageInstallerWindow(self, initial_file=self._initial_file)
            self._initial_file = None
        self._window.present()

    def do_open(self, files: list[Gio.File], _n_files: int, _hint: str) -> None:
        self.do_activate()
        if files and self._window is not None:
            path_str = files[0].get_path()
            if path_str:
                self._window.load_appimage_file(Path(path_str))
