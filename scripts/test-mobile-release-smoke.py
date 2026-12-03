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

    def test_unrelated_emulator_is_never_modified(self):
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
            tool("emulator", 'if [ "$1" = "-list-avds" ]; then cat "$RUNNER_TEMP/avd"; else exec /bin/sleep 300; fi')
            tool("adb", 'echo "$*" >> "$RUNNER_TEMP/calls"; case "$*" in *"emu avd name") echo UnrelatedAVD;; esac')
            tool("sleep", "exit 0")
            result = subprocess.run(["bash", SCRIPTS / "smoke-android-internal.sh"], cwd=root, timeout=30,
                                    env={**os.environ, "ANDROID_HOME":str(sdk), "RUNNER_TEMP":str(root)},
                                    capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            calls = (root / "calls").read_text().splitlines()
            self.assertTrue(any("emu avd name" in call for call in calls))
            for call in calls:
                self.assertRegex(call, r"^-s emulator-\d+ (wait-for-device|emu avd name)$")
            self.assertFalse(list(root.glob("startupbot-internal-avd.*")))


if __name__ == "__main__":
    unittest.main()
