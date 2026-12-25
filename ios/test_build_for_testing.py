import io
import unittest
from unittest.mock import patch

from build_for_testing import build, retryable

HEADER = "xcodebuild: error: Could not resolve package dependencies:"
FAILURE = ("failed downloading 'https://dl.google.com/firebase/ios/bin/grpc/1.69.1/rc0/grpc.zip' "
           "which is required by binary target 'grpc': downloadError(\"The request timed out.\")")
SETTINGS = ["-project", "StartupBot.xcodeproj", "-skipPackageUpdates",
            "-onlyUsePackageVersionsFromResolvedFile", "-derivedDataPath", "/tmp/path with spaces"]


class SimulatorBuildTests(unittest.TestCase):
    def test_only_package_timeouts(self):
        self.assertTrue(retryable(74, [HEADER, FAILURE, FAILURE, "fatalError"]))
        for tail in ([FAILURE], [HEADER, "fatalError"], [HEADER, FAILURE, "checksum mismatch"],
                     [HEADER, "certificate error", FAILURE], [HEADER, FAILURE, "test failed"],
                     [HEADER, FAILURE.replace("dl.google.com", "mirror.invalid")],
                     [HEADER, FAILURE.replace("The request timed out.", "HTTP 403")]):
            with self.subTest(tail=tail):
                self.assertFalse(retryable(74, tail))

    def simulate(self, first, second, message):
        with patch("build_for_testing.subprocess.Popen") as start, \
             patch("build_for_testing.subprocess.call", return_value=second) as retry, \
             patch("build_for_testing.time.sleep") as wait, patch("build_for_testing.sys.stdout"):
            child = start.return_value.__enter__.return_value
            child.stdout = io.BytesIO(message.encode())
            child.returncode = first
            result = build(SETTINGS)
            start.assert_called_once()
            command = ["xcodebuild", "build-for-testing", "-jobs", "2", *SETTINGS]
            self.assertEqual(start.call_args.args[0], command)
            if second is None:
                wait.assert_not_called()
                retry.assert_not_called()
                self.assertEqual(result, first)
            else:
                wait.assert_called_once_with(5)
                retry.assert_called_once_with(command)
                self.assertEqual(result, second)

    def test_recovery_and_final_status(self):
        for status in (0, 65, 74):
            with self.subTest(status=status):
                self.simulate(74, status, "Resolve Package Graph\n" + HEADER + "\n  " + FAILURE + "\n  fatalError\n\n")

    def test_success_and_other_failures_are_final(self):
        for status in (0, 1, 65, -15):
            with self.subTest(status=status):
                self.simulate(status, None, HEADER + "\n" + FAILURE)
        self.simulate(74, None, HEADER + "\n" + FAILURE + "\nchecksum mismatch")
