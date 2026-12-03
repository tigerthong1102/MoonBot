import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().with_name("ios-pairing-smoke.sh")
DEVICE = "11111111-2222-3333-4444-ABCDEF123456"
STUB = r'''#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[2:] if pathlib.Path(sys.argv[0]).name == "xcrun" else ["build", *sys.argv[1:]]
with open(os.environ["CALLS"], "a") as out:
    print(json.dumps(args), file=out)
if args[0] == "list":
    print(json.dumps({"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-27-2":[
        {"name":"iPhone SE","deviceTypeIdentifier":"fixture-type","udid":"existing"}]}}))
if args[0] == "create":
    print(os.environ["CREATED"])
sys.exit(json.loads(os.environ["FAILURES"]).get(args[0], 0))
'''


class PairingSmoke(unittest.TestCase):
    def exercise(self, status, created=DEVICE, **failures):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for tool in ["xcrun", "xcodebuild"]:
                path = root / tool
                path.write_text(STUB)
                path.chmod(0o700)
            calls = root / "calls"
            result = subprocess.run(["bash", str(SCRIPT)], cwd=root, text=True, capture_output=True,
                                    env={"PATH": folder + os.pathsep + os.environ["PATH"], "HOME": folder,
                                         "CALLS": str(calls), "CREATED": created, "FAILURES": json.dumps(failures)})
            self.assertEqual(result.returncode, status, result.stderr)
            return [json.loads(line) for line in calls.read_text().splitlines()]

    def test_waits_for_new_device_and_preserves_pairing_test(self):
        calls = self.exercise(0)
        self.assertEqual([c[0] for c in calls], ["list", "create", "bootstatus", "build", "shutdown", "delete"])
        self.assertEqual(calls[1][2:], ["fixture-type", "com.apple.CoreSimulator.SimRuntime.iOS-27-2"])
        self.assertEqual(calls[2], ["bootstatus", DEVICE, "-b"])
        self.assertIn("platform=iOS Simulator,id=" + DEVICE, calls[3])
        self.assertIn("-only-testing:StartupBotUITests/VietnameseOnboardingTests", calls[3])
        self.assertIn("STARTUPBOT_MOBILE_ORIGIN=", calls[3])
        self.assertIn("SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) DEBUG PAIRING_ONLY_FIXTURE", calls[3])
        self.assertEqual(calls[-2:], [["shutdown", DEVICE], ["delete", DEVICE]])

    def test_failed_test_keeps_exit_status_even_if_diagnostics_and_cleanup_fail(self):
        calls = self.exercise(65, build=65, get_app_container=1, spawn=1, shutdown=1, delete=1)
        self.assertEqual([c[0] for c in calls[3:]], ["build", "get_app_container", "spawn", "shutdown", "delete"])
        self.assertTrue(all(c[1] == DEVICE for c in calls[4:]))

    def test_failed_boot_skips_tests_and_cleans_up(self):
        calls = self.exercise(124, bootstatus=124)
        self.assertNotIn("build", [c[0] for c in calls])
        self.assertEqual(calls[-1], ["delete", DEVICE])

    def test_invalid_create_result_never_targets_an_existing_device(self):
        self.assertEqual([c[0] for c in self.exercise(1, created="booted")], ["list", "create"])

    def test_failed_create_never_guesses_which_device_to_delete(self):
        self.assertEqual([c[0] for c in self.exercise(124, create=124)], ["list", "create"])

    def test_cleanup_failure_is_visible_after_success(self):
        self.assertEqual(self.exercise(1, delete=1)[-1], ["delete", DEVICE])


if __name__ == "__main__":
    unittest.main()
