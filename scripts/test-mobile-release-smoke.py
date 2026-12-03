import os
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

SCRIPTS = Path(__file__).resolve().parent


class ReleaseSmoke(unittest.TestCase):
    def test_unsigned_bundle(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory) / "fixture.aab"
            for extra, valid in [("", True), ("META-INF/MANIFEST.MF", True), ("META-INF/FIXTURE.SF", False),
                                 ("meta-inf/FIXTURE.ec", False), ("META-INF/SIG-FIXTURE", False)]:
                with self.subTest(extra=extra):
                    with ZipFile(bundle, "w") as archive:
                        archive.writestr("BundleConfig.pb", b"fixture")
                        archive.writestr("base/manifest/AndroidManifest.xml", b"fixture")
                        if extra:
                            archive.writestr(extra, b"fixture")
                    result = subprocess.run([sys.executable, SCRIPTS / "verify-unsigned-android-bundle.py", bundle],
                                            capture_output=True)
                    self.assertEqual(result.returncode == 0, valid)

    def test_bundle_with_apk_signing_block_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory) / "fixture.aab"
            with ZipFile(bundle, "w") as archive:
                archive.writestr("BundleConfig.pb", b"fixture")
                archive.writestr("base/manifest/AndroidManifest.xml", b"fixture")
            raw = bytearray(bundle.read_bytes())
            end = raw.rindex(b"PK\x05\x06")
            central = struct.unpack_from("<I", raw, end + 16)[0]
            block = struct.pack("<QQ", 24, 24) + b"APK Sig Block 42"
            struct.pack_into("<I", raw, end + 16, central + len(block))
            bundle.write_bytes(raw[:central] + block + raw[central:])
            result = subprocess.run([sys.executable, SCRIPTS / "verify-unsigned-android-bundle.py", bundle],
                                    capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b"Unexpected APK signing block", result.stderr)

    def test_ios_failure_cleans_up_fixture_without_exporting_host_inventory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "scripts").symlink_to(SCRIPTS, target_is_directory=True)
            diagnostics = root / "mobile-artifacts/ios"
            diagnostics.mkdir(parents=True)
            (diagnostics / "crashes").touch()
            (root / "Library/Developer/CoreSimulator/Devices/fixture-udid/data/Library/Logs/CrashReporter").mkdir(parents=True)
            xcrun = root / "xcrun"
            xcrun.write_text("""#!/bin/sh
echo "$*" >> "$RUNNER_TEMP/calls"
case "$*" in
  "simctl list devices available --json")
    echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-2":[{"isAvailable":true,"name":"iPhone PersonalFixture","deviceTypeIdentifier":"type-iphone","udid":"unrelated-udid"}]}}';;
  "--sdk iphonesimulator --show-sdk-version") echo 26.2;;
  "simctl create "*) echo fixture-udid;;
esac
""")
            xcrun.chmod(0o755)
            xcodebuild = root / "xcodebuild"
            xcodebuild.write_text("#!/bin/sh\nexit 7\n")
            xcodebuild.chmod(0o755)
            result = subprocess.run(["bash", SCRIPTS / "smoke-ios-internal.sh"], cwd=root,
                                    env={**os.environ, "RUNNER_TEMP":str(root), "HOME":str(root),
                                         "PATH":str(root) + os.pathsep + os.environ["PATH"]},
                                    capture_output=True, timeout=15)
            self.assertEqual(result.returncode, 7)
            calls = (root / "calls").read_text().splitlines()
            self.assertIn("simctl shutdown fixture-udid", calls)
            self.assertIn("simctl delete fixture-udid", calls)
            self.assertFalse(list(root.glob("startupbot-simulators.*")))
            for artifact in diagnostics.glob("*"):
                if artifact.is_file():
                    self.assertNotIn(b"unrelated-udid", artifact.read_bytes())
                    self.assertNotIn(b"PersonalFixture", artifact.read_bytes())

    def test_unrelated_emulator_is_never_modified(self):
        self.run_emulator_fixture("unrelated")

    def test_reused_emulator_port_is_never_modified(self):
        self.run_emulator_fixture("replaced")

    def run_emulator_fixture(self, mode):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sdk = root / "sdk"
            bin_dir = sdk / "platform-tools"
            bin_dir.mkdir(parents=True)
            (root / "scripts").symlink_to(SCRIPTS, target_is_directory=True)
            def tool(name, body):
                path = bin_dir / name
                path.write_text("#!/bin/sh\nset -eu\n" + body + "\n")
                path.chmod(0o755)
            tool("sdkmanager", "exit 0")
            tool("avdmanager", 'while [ "$1" != "-n" ]; do shift; done; echo "$2" > "$RUNNER_TEMP/avd"')
            tool("emulator", 'if [ "$1" = "-list-avds" ]; then cat "$RUNNER_TEMP/avd"; else echo "emulator-$2" > "$RUNNER_TEMP/serial"; exec /bin/sleep 300; fi')
            tool("adb", """
echo "$*" >> "$RUNNER_TEMP/calls"
case "$*" in
  *wait-for-device) while [ ! -f "$RUNNER_TEMP/serial" ]; do /bin/sleep 0.01; done;;
  "devices -l") echo "emulator-5710 device transport_id:24"; echo "$(cat "$RUNNER_TEMP/serial") device transport_id:17";;
  "-s $(cat "$RUNNER_TEMP/serial") emu avd name")
    if [ "$MODE" = "unrelated" ]; then echo UnrelatedAVD; else cat "$RUNNER_TEMP/avd"; fi;;
  "-t 17 shell getprop sys.boot_completed") exit 1;;
  *) echo touched > "$RUNNER_TEMP/unsafe"; exit 1;;
esac
""")
            tool("sleep", "exit 0")
            result = subprocess.run(["bash", SCRIPTS / "smoke-android-internal.sh"], cwd=root, timeout=30,
                                    env={**os.environ, "ANDROID_HOME":str(sdk), "RUNNER_TEMP":str(root), "MODE":mode},
                                    capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            calls = (root / "calls").read_text().splitlines()
            self.assertTrue(any("emu avd name" in call for call in calls))
            for call in calls:
                self.assertRegex(call, r"^(-s emulator-\d+ (wait-for-device|emu avd name)|devices -l|-t 17 shell getprop sys.boot_completed)$")
            if mode == "replaced":
                self.assertIn("-t 17 shell getprop sys.boot_completed", calls)
            self.assertFalse((root / "unsafe").exists())
            self.assertFalse(list(root.glob("startupbot-internal-avd.*")))


if __name__ == "__main__":
    unittest.main()
