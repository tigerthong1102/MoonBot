"""Check the Firebase app actually embedded in each deliverable, without starting it."""
from pathlib import Path
import plistlib
import re
import sys
import zipfile


def verify(path, mode):
    path = Path(path)
    if path.suffix == ".app":
        actual = plistlib.loads((path / "GoogleService-Info.plist").read_bytes())
        expected = {"production": "1:534033596003:ios:31edd2cc8c73e68b7fc256",
                    "qa": "1:138385562076:ios:caa59eba6964ba0cf89719"}[mode]
        valid = actual.get("GOOGLE_APP_ID") == expected and actual.get("BUNDLE_ID") == "ai.startupbot.ios"
    else:
        with zipfile.ZipFile(path) as package:
            resource = package.read("base/resources.pb" if path.suffix == ".aab" else "resources.arsc")
        ids = set(re.findall(rb"1:[0-9]+:android:[a-f0-9]+", resource.replace(b"\0", b"")))
        expected = {"production": {b"1:534033596003:android:00cd3b56b43a839f7fc256"},
                    "qa": {b"1:138385562076:android:c6ef60bec044bb5af89719"}, "off": set()}[mode]
        valid = ids == expected
    if not valid:
        sys.exit(f"Unexpected Firebase configuration in {path.name} (expected {mode})")
    print(f"Firebase verified: {path.name} ({mode})")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit("Expected a mode and at least one package")
    for artifact in sys.argv[2:]:
        verify(artifact, sys.argv[1])
