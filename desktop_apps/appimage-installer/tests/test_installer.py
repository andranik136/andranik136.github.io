"""Integration tests for the core AppImage installer pipeline."""

from __future__ import annotations

import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from appimage_installer.desktop_entry import format_desktop_exec
from appimage_installer.installer import install_appimage
from appimage_installer.models import InstallPaths, StepStatus


def _create_png(path: Path, size: int, color: tuple[int, int, int, int]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGBA", (size, size), color)
    img.save(path, format="PNG")


def _write_mock_appimage(
    dest: Path,
    payload_setup_script: str,
) -> None:
    """Create an executable mock AppImage script supporting `--appimage-extract`."""
    script = f"""#!/usr/bin/env bash
set -euo pipefail
if [[ "${{1:-}}" == "--appimage-extract" ]]; then
  mkdir -p squashfs-root
{payload_setup_script}
  exit 0
fi
exit 0
"""
    dest.write_text(script, encoding="utf-8")
    os.chmod(dest, 0o644)  # Deliberately non-executable source to verify installer sets +x


class InstallerTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.home = self.root / "home"
        self.home.mkdir()
        self.paths = InstallPaths.from_environment(home_dir=self.home)
        self.downloads = self.root / "downloads"
        self.downloads.mkdir()

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_format_desktop_exec_quoting(self) -> None:
        self.assertEqual(
            format_desktop_exec(Path("/home/user/Applications/App/app.AppImage")),
            "/home/user/Applications/App/app.AppImage",
        )
        self.assertEqual(
            format_desktop_exec(Path("/home/user/Applications/My App/my app.AppImage")),
            '"/home/user/Applications/My App/my app.AppImage"',
        )

    def test_full_install_with_png_extraction_and_desktop_files(self) -> None:
        src_icons = self.root / "fixture_icons"
        small_png = src_icons / "64.png"
        large_png = src_icons / "256.png"
        _create_png(small_png, 64, (255, 0, 0, 255))
        _create_png(large_png, 256, (0, 180, 255, 255))

        appimage_src = self.downloads / "MyTool-1.4.2-x86_64.AppImage"
        _write_mock_appimage(
            appimage_src,
            f"""
  mkdir -p squashfs-root/usr/share/icons/hicolor/64x64/apps
  mkdir -p squashfs-root/usr/share/icons/hicolor/256x256/apps
  cp "{small_png}" squashfs-root/usr/share/icons/hicolor/64x64/apps/mytool.png
  cp "{large_png}" squashfs-root/usr/share/icons/hicolor/256x256/apps/mytool.png
  cat > squashfs-root/mytool.desktop <<'EOF'
[Desktop Entry]
Type=Application
Name=MyTool
Comment=Test AppImage tool
Icon=mytool
Categories=Development;
EOF
""",
        )

        with mock.patch("appimage_installer.cache_refresh.shutil.which", return_value=None):
            result = install_appimage(
                source_appimage=appimage_src,
                app_name="My Tool",
                paths=self.paths,
            )

        self.assertTrue(result.success, result.format_log())
        self.assertFalse(result.used_fallback_icon)

        expected_bin = self.home / "Applications" / "My Tool" / "MyTool-1.4.2-x86_64.AppImage"
        self.assertTrue(expected_bin.is_file())
        self.assertTrue(bool(expected_bin.stat().st_mode & stat.S_IXUSR))

        expected_icon = (
            self.home / ".local" / "share" / "icons" / "hicolor" / "256x256" / "apps" / "my-tool.png"
        )
        self.assertTrue(expected_icon.is_file())
        with Image.open(expected_icon) as img:
            self.assertEqual(img.size, (256, 256))

        menu_desktop = self.home / ".local" / "share" / "applications" / "my-tool.desktop"
        desk_desktop = self.home / "Desktop" / "my-tool.desktop"
        self.assertTrue(menu_desktop.is_file())
        self.assertTrue(desk_desktop.is_file())
        self.assertTrue(bool(desk_desktop.stat().st_mode & stat.S_IXUSR))

        text = menu_desktop.read_text(encoding="utf-8")
        self.assertIn("Type=Application", text)
        self.assertIn("Name=My Tool", text)
        self.assertIn(f'Exec="{expected_bin}"', text)
        self.assertIn("Icon=my-tool", text)
        self.assertIn("Terminal=false", text)
        self.assertIn("Categories=Development;", text)

    def test_svg_extraction_and_symlink_escape_ignored(self) -> None:
        outside_secret = self.root / "outside.png"
        _create_png(outside_secret, 256, (0, 255, 0, 255))

        svg_src = self.root / "fixture_svg" / "vector.svg"
        svg_src.parent.mkdir(parents=True, exist_ok=True)
        svg_src.write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28"/></svg>',
            encoding="utf-8",
        )

        appimage_src = self.downloads / "VectorApp-2.0.AppImage"
        _write_mock_appimage(
            appimage_src,
            f"""
  ln -s "{outside_secret}" squashfs-root/.DirIcon
  cp "{svg_src}" squashfs-root/vectorapp.svg
""",
        )

        with mock.patch("appimage_installer.cache_refresh.shutil.which", return_value=None):
            result = install_appimage(
                source_appimage=appimage_src,
                app_name="VectorApp",
                paths=self.paths,
            )

        self.assertTrue(result.success, result.format_log())
        self.assertFalse(result.used_fallback_icon)
        expected_svg_256 = (
            self.home / ".local" / "share" / "icons" / "hicolor" / "256x256" / "apps" / "vectorapp.svg"
        )
        expected_svg_scalable = (
            self.home / ".local" / "share" / "icons" / "hicolor" / "scalable" / "apps" / "vectorapp.svg"
        )
        self.assertTrue(expected_svg_256.is_file())
        self.assertTrue(expected_svg_scalable.is_file())

    def test_fallback_icon_generated_when_no_icon_present(self) -> None:
        appimage_src = self.downloads / "NoIconApp-1.0.AppImage"
        _write_mock_appimage(appimage_src, "  true")

        with mock.patch("appimage_installer.cache_refresh.shutil.which", return_value=None):
            result = install_appimage(
                source_appimage=appimage_src,
                app_name="NoIconApp",
                paths=self.paths,
            )

        self.assertTrue(result.success, result.format_log())
        self.assertTrue(result.used_fallback_icon)
        expected_icon = (
            self.home / ".local" / "share" / "icons" / "hicolor" / "256x256" / "apps" / "noiconapp.png"
        )
        self.assertTrue(expected_icon.is_file())
        with Image.open(expected_icon) as img:
            self.assertEqual(img.size, (256, 256))

    def test_cache_refresh_failure_is_reported_clearly(self) -> None:
        appimage_src = self.downloads / "CacheTest-1.0.AppImage"
        _write_mock_appimage(appimage_src, "  true")

        fake_fail = self.root / "fake_kbuildsycoca6"
        fake_fail.write_text("#!/usr/bin/env bash\necho 'sycoca broken' >&2\nexit 1\n", encoding="utf-8")
        os.chmod(fake_fail, 0o755)

        def fake_which(name: str) -> str | None:
            if name == "kbuildsycoca6":
                return str(fake_fail)
            return None

        with mock.patch("appimage_installer.cache_refresh.shutil.which", side_effect=fake_which):
            result = install_appimage(
                source_appimage=appimage_src,
                app_name="CacheTest",
                paths=self.paths,
            )

        self.assertFalse(result.success)
        self.assertIn("kbuildsycoca6", result.error_message or "")
        kbuild_steps = [s for s in result.steps if s.key == "kbuildsycoca"]
        self.assertEqual(len(kbuild_steps), 1)
        self.assertEqual(kbuild_steps[0].status, StepStatus.FAILED)
        self.assertIn("sycoca broken", "\n".join(kbuild_steps[0].details))

    def test_missing_source_file_fails_cleanly(self) -> None:
        result = install_appimage(
            source_appimage=self.downloads / "does-not-exist.AppImage",
            app_name="Missing",
            paths=self.paths,
        )
        self.assertFalse(result.success)
        self.assertEqual(result.steps[0].status, StepStatus.FAILED)


if __name__ == "__main__":
    unittest.main()
