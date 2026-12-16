"""Tests for AppImage name derivation, sanitization, and slugification."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from appimage_installer.naming import (
    build_install_plan,
    derive_app_name,
    is_appimage_filename,
    sanitize_app_name,
    slugify_app_name,
)


class NamingTests(unittest.TestCase):
    def test_is_appimage_filename(self) -> None:
        self.assertTrue(is_appimage_filename("Obsidian-1.7.7.AppImage"))
        self.assertTrue(is_appimage_filename("/tmp/krita.appimage"))
        self.assertFalse(is_appimage_filename("/tmp/archive.tar.gz"))

    def test_derive_app_name_examples(self) -> None:
        cases = [
            ("OpenClaw-2026.12.11-amd64.AppImage", "OpenClaw"),
            ("Bionic-1.2.3-7-linux-x64.AppImage", "Bionic"),
            ("LM_Studio-0.3.5-x86_64.AppImage", "LM Studio"),
            ("LibreWolf.x86_64.AppImage", "LibreWolf"),
            ("FreeCAD_1.0.0-conda-Linux-x86_64-py311.AppImage", "FreeCAD"),
            ("Godot_v4.3-stable_linux.x86_64.AppImage", "Godot"),
            ("krita-5.2.6-x86_64.appimage", "Krita"),
            ("Obsidian-1.7.7.AppImage", "Obsidian"),
            ("Cursor-0.44.11-build-250103-x86_64.AppImage", "Cursor"),
            ("comfyui-desktop-2-1.2.2-build-261125wtbx8bz4v-x86_64.AppImage", "Comfyui Desktop 2"),
        ]
        for filename, expected in cases:
            with self.subTest(filename=filename):
                self.assertEqual(derive_app_name(filename), expected)

    def test_sanitize_and_slugify(self) -> None:
        self.assertEqual(sanitize_app_name("  My / Cool\\App  "), "My - Cool-App")
        self.assertEqual(sanitize_app_name(".."), "AppImage App")
        self.assertEqual(slugify_app_name("LM Studio"), "lm-studio")
        self.assertEqual(slugify_app_name("OpenClaw"), "openclaw")
        self.assertEqual(slugify_app_name("!!!"), "appimage-app")

    def test_build_install_plan(self) -> None:
        plan = build_install_plan(
            Path("/tmp/Obsidian-1.7.7.AppImage"),
            "Obsidian Notes",
        )
        self.assertEqual(plan.app_name, "Obsidian Notes")
        self.assertEqual(plan.slug, "obsidian-notes")
        self.assertTrue(str(plan.target_appimage).endswith("Applications/Obsidian Notes/Obsidian-1.7.7.AppImage"))
        self.assertTrue(str(plan.app_menu_desktop_file).endswith("applications/obsidian-notes.desktop"))
        self.assertTrue(str(plan.desktop_shortcut_file).endswith("Desktop/obsidian-notes.desktop"))


if __name__ == "__main__":
    unittest.main()
