import configparser
import gzip
import json
import os
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class TestDarkGlassTheme(unittest.TestCase):
    def test_color_scheme_valid(self):
        path = os.path.join(ROOT, "color-schemes", "DarkGlass.colors")
        self.assertTrue(os.path.isfile(path))
        cfg = configparser.ConfigParser(interpolation=None)
        cfg.optionxform = str
        cfg.read(path, encoding="utf-8")

        required_sections = [
            "ColorEffects:Disabled",
            "ColorEffects:Inactive",
            "Colors:Button",
            "Colors:Complementary",
            "Colors:Header",
            "Colors:Header][Inactive",
            "Colors:Selection",
            "Colors:Tooltip",
            "Colors:View",
            "Colors:Window",
            "General",
            "KDE",
            "WM",
        ]
        for sec in required_sections:
            self.assertIn(sec, cfg.sections(), f"Missing section {sec}")

        for sec in required_sections:
            if sec.startswith("Colors:") or sec == "WM":
                for key, val in cfg.items(sec):
                    parts = val.split(",")
                    self.assertEqual(len(parts), 3, f"{sec}.{key}={val} is not R,G,B")
                    for p in parts:
                        num = int(p)
                        self.assertTrue(0 <= num <= 255, f"{sec}.{key} out of range: {num}")

    def test_metadata_json_files(self):
        meta_paths = [
            os.path.join(ROOT, "wallpapers", "DarkGlass", "metadata.json"),
            os.path.join(ROOT, "plasma", "desktoptheme", "Dark-Glass", "metadata.json"),
            os.path.join(
                ROOT,
                "plasma",
                "look-and-feel",
                "io.github.andranik136.DarkGlass",
                "metadata.json",
            ),
        ]
        for mp in meta_paths:
            self.assertTrue(os.path.isfile(mp), f"Missing {mp}")
            with open(mp, "r", encoding="utf-8") as f:
                data = json.load(f)
            self.assertIn("KPlugin", data)
            self.assertIn("Id", data["KPlugin"])
            self.assertIn("Name", data["KPlugin"])

    def test_svgz_files_valid_and_complete(self):
        theme_dir = os.path.join(ROOT, "plasma", "desktoptheme", "Dark-Glass")
        expected_svgs = [
            "widgets/panel-background.svgz",
            "translucent/widgets/panel-background.svgz",
            "opaque/widgets/panel-background.svgz",
            "solid/widgets/panel-background.svgz",
            "dialogs/background.svgz",
            "translucent/dialogs/background.svgz",
            "opaque/dialogs/background.svgz",
            "solid/dialogs/background.svgz",
            "widgets/tooltip.svgz",
            "translucent/widgets/tooltip.svgz",
            "opaque/widgets/tooltip.svgz",
            "solid/widgets/tooltip.svgz",
            "widgets/background.svgz",
            "translucent/widgets/background.svgz",
            "solid/widgets/background.svgz",
            "widgets/plasmoidheading.svgz",
            "widgets/tasks.svgz",
        ]
        for rel in expected_svgs:
            full = os.path.join(theme_dir, rel)
            self.assertTrue(os.path.isfile(full), f"Missing {rel}")
            with gzip.open(full, "rt", encoding="utf-8") as f:
                svg_text = f.read()
            root = ET.fromstring(svg_text)
            for el in root.iter():
                self.assertNotIn("stroke-width", el.attrib, f"{rel} must not use stroke-width")
                stroke_val = el.attrib.get("stroke")
                self.assertIn(stroke_val, (None, "none"), f"{rel} must not use stroked paths ({stroke_val})")
            ids = {el.attrib["id"] for el in root.iter() if "id" in el.attrib}
            if rel.endswith("tasks.svgz"):
                for state in ("normal", "focus", "hover", "minimized"):
                    self.assertIn(f"{state}-center", ids)
            elif rel.endswith("plasmoidheading.svgz"):
                self.assertIn("header-center", ids)
                self.assertIn("footer-center", ids)
            else:
                for slice_name in ("center", "top", "bottom", "left", "right", "topleft", "topright", "bottomleft", "bottomright"):
                    self.assertIn(slice_name, ids, f"{rel} missing {slice_name}")
                    self.assertIn(f"mask-{slice_name}", ids, f"{rel} missing mask-{slice_name}")

    def test_install_uninstall_and_kpackagetool6(self):
        install_sh = os.path.join(ROOT, "install.sh")
        uninstall_sh = os.path.join(ROOT, "uninstall.sh")
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = os.path.join(tmp, "share")
            cfg_dir = os.path.join(tmp, "config")
            env = os.environ.copy()
            env["XDG_DATA_HOME"] = data_dir
            env["XDG_CONFIG_HOME"] = cfg_dir

            res = subprocess.run([install_sh], env=env, capture_output=True, text=True, check=True)
            self.assertIn("Installing Dark Glass", res.stdout)

            lnf = subprocess.run(
                ["kpackagetool6", "--type", "Plasma/LookAndFeel", "--list"],
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("io.github.andranik136.DarkGlass", lnf.stdout)
            self.assertEqual(lnf.stderr.strip(), "")

            pt = subprocess.run(
                ["kpackagetool6", "--type", "Plasma/Theme", "--list"],
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("Dark-Glass", pt.stdout)
            self.assertEqual(pt.stderr.strip(), "")

            subprocess.run([uninstall_sh], env=env, capture_output=True, text=True, check=True)
            self.assertFalse(os.path.exists(os.path.join(data_dir, "color-schemes", "DarkGlass.colors")))
            self.assertFalse(os.path.exists(os.path.join(data_dir, "plasma", "desktoptheme", "Dark-Glass")))

    def test_apply_script(self):
        apply_sh = os.path.join(ROOT, "apply.sh")
        self.assertTrue(os.access(apply_sh, os.X_OK), "apply.sh must be executable")

        help_res = subprocess.run([apply_sh, "--help"], capture_output=True, text=True, check=True)
        self.assertIn("--layout", help_res.stdout)

        with tempfile.TemporaryDirectory() as tmp:
            bin_dir = os.path.join(tmp, "bin")
            data_dir = os.path.join(tmp, "share")
            cfg_dir = os.path.join(tmp, "config")
            cache_dir = os.path.join(tmp, "cache")
            os.makedirs(bin_dir)
            log_file = os.path.join(tmp, "calls.log")

            for tool in (
                "plasma-apply-colorscheme",
                "plasma-apply-desktoptheme",
                "plasma-apply-wallpaperimage",
                "plasma-apply-lookandfeel",
                "kwriteconfig6",
            ):
                stub = os.path.join(bin_dir, tool)
                with open(stub, "w", encoding="utf-8") as f:
                    f.write(f"#!/usr/bin/env bash\necho \"{tool} $*\" >> \"{log_file}\"\n")
                os.chmod(stub, 0o755)

            env = os.environ.copy()
            env["PATH"] = f"{bin_dir}:{env['PATH']}"
            env["XDG_DATA_HOME"] = data_dir
            env["XDG_CONFIG_HOME"] = cfg_dir
            env["XDG_CACHE_HOME"] = cache_dir

            res = subprocess.run([apply_sh], env=env, capture_output=True, text=True, check=True)
            self.assertIn("Applying KDE Plasma 6 theme settings...", res.stdout)

            with open(log_file, "r", encoding="utf-8") as f:
                calls = f.read()
            self.assertIn("plasma-apply-colorscheme DarkGlass", calls)
            self.assertIn("plasma-apply-desktoptheme Dark-Glass", calls)
            self.assertIn("plasma-apply-wallpaperimage", calls)
            self.assertIn("kwriteconfig6 --file konsolerc", calls)


if __name__ == "__main__":
    unittest.main()
