import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

from mobile_package_origin import expected_origin, qualify, verify

ORIGIN = "https://gateway.fixture.dev:8443"
AAPT2 = os.environ.get("AAPT2", "aapt2")


class MobilePackageOrigin(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_config(self):
        self.assertEqual(expected_origin("standalone", ORIGIN), ORIGIN)
        self.assertEqual(expected_origin("pairing-only", ""), "")
        for value in ("", "http://gateway.fixture.dev", "https://mobile.example.invalid",
                      "https://example.com", "https://localhost", "https://127.0.0.1",
                      "https://user@gateway.fixture.dev", ORIGIN + "/path", ORIGIN + "?a",
                      ORIGIN + "#b", ORIGIN + "\n", "https://gateway.fixture.dev:65536"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                expected_origin("standalone", value)
        for mode in ("", "pairing-only", "unknown"):
            with self.assertRaises(ValueError):
                expected_origin(mode, ORIGIN)

    def test_rejects_extra_target(self):
        result = subprocess.run([sys.executable, Path(__file__).with_name("mobile_package_origin.py"), "config", "ios"],
                                env={"MOBILE_MODE": "pairing-only", "STARTUPBOT_MOBILE_ORIGIN": ""},
                                capture_output=True)
        self.assertNotEqual(result.returncode, 0)

    def test_failure_does_not_print_input(self):
        result = subprocess.run([sys.executable, Path(__file__).with_name("mobile_package_origin.py"), "config"],
                                env={"MOBILE_MODE": "standalone", "STARTUPBOT_MOBILE_ORIGIN": ORIGIN + "?private"},
                                capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(b"private", result.stdout + result.stderr)

    def test_ios_inbox_host(self):
        def host(origin, override=""):
            return subprocess.run([sys.executable, Path(__file__).with_name("mobile_package_origin.py"), "ios-inbox-host"],
                                  env={"STARTUPBOT_INBOX_ORIGIN": origin, "STARTUPBOT_INBOX_HOST": override},
                                  capture_output=True, text=True)
        for origin, override, expected in [("", "", "inbox.invalid"),
                                            ("https://inbox.fixture.dev", "", "inbox.fixture.dev"),
                                            (ORIGIN, "gateway.fixture.dev", "gateway.fixture.dev")]:
            with self.subTest(origin=origin):
                result = host(origin, override)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, expected + "\n")
        for origin, override in [("", "other.fixture.dev"), (ORIGIN, "other.fixture.dev"),
                                 (ORIGIN, "gateway.fixture.dev:8443"), ("http://inbox.fixture.dev", ""),
                                 (ORIGIN + "?private", ""), (ORIGIN + "/", ""), ("https://private@inbox.fixture.dev", ""),
                                 ("https://inbox.fixture.dev:443", ""), ("https://inbox.fixture.dev:65536", "")]:
            with self.subTest(origin=origin, override=override):
                result = host(origin, override)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")
                self.assertNotIn("private", result.stderr)

    def ios(self, name, info):
        folder = self.root / name
        folder.mkdir(exist_ok=True)
        prefix = "StartupBot.xcarchive/Products/Applications/" if name == "ios-device" else ""
        with ZipFile(folder / "build.zip", "w") as archive:
            archive.writestr(prefix + "StartupBot.app/Info.plist", plistlib.dumps({"StartupBotInboxOrigin": "", **info}, fmt=plistlib.FMT_BINARY))

    def test_both_simulators_and_device(self):
        self.ios("ios-arm64", {"StartupBotMobileOrigin": ORIGIN})
        for info in ({}, {"StartupBotMobileOrigin": ""}, {"StartupBotMobileOrigin": "https://other.fixture.dev"}):
            self.ios("ios-x86_64", info)
            with self.assertRaises((KeyError, ValueError)):
                qualify("ios", self.root, "standalone", ORIGIN, None)
            self.assertFalse(list(self.root.glob("*/mobile-mode.json")))
        self.ios("ios-x86_64", {"StartupBotMobileOrigin": ORIGIN})
        qualify("ios", self.root, "standalone", ORIGIN, None)
        self.ios("ios-device", {"StartupBotMobileOrigin": ""})
        qualify("ios-device", self.root, "pairing-only", "", None)
        with self.assertRaises(ValueError):
            qualify("ios-device", self.root, "standalone", ORIGIN, None)

    def test_rejects_localized_plist_override(self):
        self.ios("ios-device", {"StartupBotMobileOrigin": ORIGIN})
        with ZipFile(self.root / "ios-device/build.zip", "a") as archive:
            archive.writestr("StartupBot.xcarchive/Products/Applications/StartupBot.app/vi.lproj/InfoPlist.strings",
                             plistlib.dumps({"StartupBotMobileOrigin": ""}))
        with self.assertRaises(ValueError):
            qualify("ios-device", self.root, "standalone", ORIGIN, None)

    def test_ios_inbox_associated_domains(self):
        def check():
            qualify("ios", self.root, "pairing-only", "", None, ORIGIN)

        domain = "applinks:gateway.fixture.dev"
        for arch in ("arm64", "x86_64"):
            self.ios("ios-" + arch, {"StartupBotMobileOrigin": "", "StartupBotInboxOrigin": ORIGIN})
            evidence = self.root / ("ios-" + arch) / f"ai.startupbot.ios.{arch}.simulated-entitlements.plist"
            evidence.write_bytes(plistlib.dumps({"com.apple.developer.associated-domains": [domain]}))
        check()
        for domains in ([], ["applinks:other.fixture.dev"], [domain, "applinks:other.fixture.dev"]):
            evidence.write_bytes(plistlib.dumps({"com.apple.developer.associated-domains": domains}))
            with self.assertRaises(ValueError):
                check()
            self.assertFalse(list(self.root.glob("*/mobile-mode.json")))
        evidence.unlink()
        with self.assertRaises((ValueError, FileNotFoundError)):
            check()

    def android(self, origin, override=False, backup=False, inbox=""):
        res = self.root / "res"
        for locale, value in [("values", origin)] + ([("values-vi", ORIGIN)] if override else []):
            (res / locale).mkdir(parents=True, exist_ok=True)
            entries = "" if value is None else f'<string name="startupbot_mobile_origin">{value}</string>'
            if locale == "values":
                entries += f'<string name="startupbot_inbox_origin">{inbox}</string>'
            if backup:
                entries += f'<string name="startupbot_mobile_origin_backup">{ORIGIN}</string>'
            (res / locale / "strings.xml").write_text(f"<resources>{entries}</resources>")
        manifest = self.root / "AndroidManifest.xml"
        manifest.write_text('<manifest package="ai.startupbot.android"><application/></manifest>')
        def run(*args):
            subprocess.run([AAPT2, *args], cwd=self.root, check=True, capture_output=True)
        run("compile", "--dir", "res", "-o", "res.zip")
        run("link", "--manifest", manifest, "-o", "binary.apk", "res.zip")
        run("link", "--proto-format", "--manifest", manifest, "-o", "proto.apk", "res.zip")
        root = self.root / "downloads/android"
        for arch in ("arm64-v8a", "armeabi-v7a", "x86_64", "x86", "universal"):
            (root / arch).mkdir(parents=True, exist_ok=True)
            shutil.copyfile(self.root / "binary.apk", root / arch / "app.apk")
        (root / "bundle").mkdir(exist_ok=True)
        with ZipFile(self.root / "proto.apk") as proto, ZipFile(root / "bundle/app.aab", "w") as bundle:
            bundle.writestr("base/resources.pb", proto.read("resources.pb"))
            bundle.writestr("base/manifest/AndroidManifest.xml", proto.read("AndroidManifest.xml"))
        return root

    def test_inbox_origin_independent_of_mobile_mode(self):
        self.ios("ios-device", {"StartupBotMobileOrigin": "", "StartupBotInboxOrigin": ORIGIN})
        qualify("ios-device", self.root, "pairing-only", "", None, ORIGIN)
        with self.assertRaises(ValueError):
            qualify("ios-device", self.root, "pairing-only", "", None)
        self.android("", inbox=ORIGIN)
        qualify("android", self.root, "pairing-only", "", AAPT2, ORIGIN)
        with self.assertRaises(ValueError):
            qualify("android", self.root, "pairing-only", "", AAPT2)

    def test_real_compiled_tables_and_unavailable_tool(self):
        root = self.android(ORIGIN)
        with self.assertRaises(FileNotFoundError):
            qualify("android", self.root, "standalone", ORIGIN, self.root / "absent")
        self.assertFalse(list(root.glob("*/mobile-mode.json")))
        qualify("android", self.root, "standalone", ORIGIN, AAPT2)
        reports = list(root.glob("*/mobile-mode.json"))
        self.assertEqual(len(reports), 6)
        for report in reports:
            self.assertEqual(json.loads(report.read_text()), {"mode": "standalone", "embeddedOriginMatches": True})
        original = (root / "bundle/app.aab").read_bytes()
        self.android("")
        qualify("android", self.root, "pairing-only", "", AAPT2)
        (root / "bundle/app.aab").write_bytes(original)
        with self.assertRaises(ValueError):
            qualify("android", self.root, "pairing-only", "", AAPT2)
        self.assertFalse(list(root.glob("*/mobile-mode.json")))

    def test_exact_resource_name(self):
        root = self.android(None, backup=True)
        for folder, suffix in [("universal", ".apk"), ("bundle", ".aab")]:
            with self.subTest(folder=folder), self.assertRaises(ValueError):
                verify(root / folder, suffix, ORIGIN, AAPT2)
        self.android("", backup=True)
        qualify("android", self.root, "pairing-only", "", AAPT2)
        with self.assertRaises(ValueError):
            qualify("android", self.root, "standalone", ORIGIN, AAPT2)

    def test_rejects_locale_override(self):
        self.android("", override=True)
        with self.assertRaises(ValueError):
            qualify("android", self.root, "pairing-only", "", AAPT2)


if __name__ == "__main__":
    unittest.main()
