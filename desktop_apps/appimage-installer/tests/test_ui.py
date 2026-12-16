"""Tests for GTK4 drag-and-drop payload parsing and UI module loading."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Gdk, Gio

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from appimage_installer.ui import _extract_dropped_path


class DropPayloadTests(unittest.TestCase):
    def test_extract_from_uri_list_string(self) -> None:
        payload = "# comment\r\nfile:///home/user/Downloads/My%20App-1.0.AppImage\r\n"
        self.assertEqual(
            _extract_dropped_path(payload),
            Path("/home/user/Downloads/My App-1.0.AppImage"),
        )

    def test_extract_from_gio_file(self) -> None:
        gfile = Gio.File.new_for_path("/tmp/Sample.AppImage")
        self.assertEqual(_extract_dropped_path(gfile), Path("/tmp/Sample.AppImage"))

    def test_extract_from_gdk_file_list(self) -> None:
        gfile = Gio.File.new_for_path("/tmp/Another.AppImage")
        flist = Gdk.FileList.new_from_list([gfile])
        self.assertEqual(_extract_dropped_path(flist), Path("/tmp/Another.AppImage"))


if __name__ == "__main__":
    unittest.main()
