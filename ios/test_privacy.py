import plistlib
import tempfile
import unittest
from pathlib import Path

from check_privacy import check


class PrivacyTests(unittest.TestCase):
    def check_tracking(self, tracking, domains, item=False):
        source = Path(__file__).parent / "App/PrivacyInfo.xcprivacy"
        data = plistlib.loads(source.read_bytes())
        data["NSPrivacyTracking"] = tracking
        data.pop("NSPrivacyTrackingDomains", None)
        if domains is not None:
            data["NSPrivacyTrackingDomains"] = domains
        for entry in data["NSPrivacyCollectedDataTypes"]:
            entry["NSPrivacyCollectedDataTypeTracking"] = item
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "PrivacyInfo.xcprivacy"
            path.write_bytes(plistlib.dumps(data))
            check(path)

    def test_consistent_tracking(self):
        self.check_tracking(False, None)
        self.check_tracking(False, [])
        self.check_tracking(True, ["example.org"])
        self.check_tracking(True, ["sub-domain.example.org", "xn--bcher-kva.example"], True)

    def test_invalid_tracking(self):
        for case in [(True, []), (True, None), (False, ["example.org"]), (False, [], True),
                     (False, [], 0), (1, ["example.org"]), (True, "example.org")]:
            with self.subTest(case=case), self.assertRaises(ValueError):
                self.check_tracking(*case)

    def test_invalid_domains(self):
        for domain in ["https://example.org", "example.org/", "example.org/a", "example.org?q",
                       "example.org#fragment", "example.org:443", "user@example.org", "*.example.org",
                       "a..example.org", "-bad.example", "bad-.example", "127.0.0.1", " ", 7]:
            with self.subTest(domain=domain), self.assertRaises(ValueError):
                self.check_tracking(True, [domain])
