# AppImage Installer (Bazzite / KDE Plasma)

A lightweight GTK 4 + Libadwaita desktop application for Bazzite Linux (KDE Plasma) that lets you drag and drop a `.AppImage` file (or pick one via file dialog) and automatically installs it for the current user.

## Stack

- **Python 3 + PyGObject (`Gtk 4.0` & `Adw 1`) + Pillow** — preinstalled on Bazzite Linux, with native Wayland/X11 drag-and-drop and zero external `pip` dependencies required.

## What It Does

1. **Clean App Name Detection & Confirmation**: Derives a clean application name from the `.AppImage` filename (stripping versions, architectures, build hashes, and tags) and lets you edit it before installing.
2. **Managed Storage & Permissions**: Copies the `.AppImage` into `~/Applications/<AppName>/<filename>.AppImage` and marks it executable (`chmod +x`).
3. **FUSE-Free Icon Extraction**: Runs `--appimage-extract` in an isolated temporary directory (with `unsquashfs` offset fallback) so it works reliably even without FUSE, selects the best `.png` or `.svg` icon, and installs it into `~/.local/share/icons/hicolor/256x256/apps/<slug>.png` (or `.svg`). Generates a clean fallback icon if none is found.
4. **KDE Menu & Desktop Integration**: Creates valid `.desktop` launchers in `~/.local/share/applications/<slug>.desktop` and `~/Desktop/<slug>.desktop` (marked executable).
5. **KDE Cache Refresh & Diagnostics**: Runs `update-desktop-database`, `gtk-update-icon-cache`, and `kbuildsycoca6` (when available) and surfaces step-by-step status and full command logs in the UI.

## Running

```bash
# Launch the GUI
./run.sh

# Pre-load a specific .AppImage in the GUI
./run.sh /path/to/MyApp-1.2.3-x86_64.AppImage

# Headless CLI mode
./run.sh --cli /path/to/MyApp-1.2.3-x86_64.AppImage
```

## Installing AppImage Installer to KDE Menu

```bash
./install-desktop.sh
```

## Testing

```bash
/usr/bin/python3 -m unittest discover -s tests -v
```
