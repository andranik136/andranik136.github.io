"""CLI and GUI entry point for AppImage Installer."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Optional


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="appimage-installer",
        description="Drag-and-drop AppImage installer for Bazzite Linux (KDE Plasma).",
    )
    parser.add_argument(
        "appimage",
        nargs="?",
        help="Optional path to a .AppImage file to pre-load in the installer window.",
    )
    parser.add_argument(
        "--cli",
        action="store_true",
        help="Install headlessly via CLI without launching the GUI.",
    )
    parser.add_argument(
        "--name",
        default=None,
        help="Override derived application name when using --cli.",
    )
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)

    if args.cli:
        if not args.appimage:
            print("Error: --cli requires a path to a .AppImage file.", file=sys.stderr)
            return 2
        from .installer import install_appimage
        from .naming import derive_app_name

        src = Path(args.appimage)
        app_name = args.name or derive_app_name(src)
        result = install_appimage(src, app_name, progress_cb=print)
        print(result.format_log())
        return 0 if result.success else 1

    from .ui import AppImageInstallerApp

    initial_file = Path(args.appimage) if args.appimage else None
    app = AppImageInstallerApp(initial_file=initial_file)
    gtk_argv = [sys.argv[0]]
    if args.appimage:
        gtk_argv.append(args.appimage)
    return app.run(gtk_argv)


if __name__ == "__main__":
    raise SystemExit(main())
