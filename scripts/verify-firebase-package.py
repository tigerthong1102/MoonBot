"""Check the Firebase app actually embedded in each deliverable, without starting it."""
import json
import os
from pathlib import Path
import plistlib
import re
import sys
import zipfile


def staged(mode, filename):
    root = Path(os.environ.get("STARTUPBOT_FIREBASE_DIR", Path.home() / "Library/Application Support/StartupBot Analytics"))
    source = root / mode / filename
    if source.is_file():
        return source.read_bytes()
    if os.environ.get("STARTUPBOT_FIREBASE_REQUIRED") == "1" or "STARTUPBOT_FIREBASE_DIR" in os.environ:
        sys.exit(f"Missing {mode} Firebase reference file")
    return None


def android_key(data, app_id, project, mode):
    config = json.loads(data)
    info = config["project_info"]
    if info["project_id"] != project or info["project_number"] != app_id.split(":")[1]:
        return None
    package_name = "ai.startupbot.android" + (".preview" if mode == "qa" else "")
    clients = [c for c in config["client"] if c["client_info"]["mobilesdk_app_id"] == app_id]
    if len(clients) != 1 or clients[0]["client_info"]["android_client_info"]["package_name"] != package_name:
        return None
    key = clients[0]["api_key"][0]["current_key"]
    return key.encode() if isinstance(key, str) and key.strip() else None


def verify(path, mode):
    path = Path(path)
    project = "startupbotai" if mode == "production" else "startupbot-qa-isolated-tests"
    if path.suffix == ".app":
        actual = plistlib.loads((path / "GoogleService-Info.plist").read_bytes())
        expected = {"production": "1:534033596003:ios:31edd2cc8c73e68b7fc256",
                    "qa": "1:138385562076:ios:caa59eba6964ba0cf89719"}[mode]
        reference = staged(mode, "GoogleService-Info.plist")
        info = plistlib.loads((path / "Info.plist").read_bytes())
        key = actual.get("API_KEY")
        valid = (actual.get("GOOGLE_APP_ID") == expected and actual.get("PROJECT_ID") == project
                 and actual.get("GCM_SENDER_ID") == expected.split(":")[1]
                 and actual.get("BUNDLE_ID") == info.get("CFBundleIdentifier") == "ai.startupbot.ios"
                 and info.get("FIREBASE_ANALYTICS_COLLECTION_ENABLED") is False
                 and isinstance(key, str) and bool(key.strip())
                 and (reference is None or key == plistlib.loads(reference).get("API_KEY")))
    else:
        with zipfile.ZipFile(path) as package:
            resource = package.read("base/resources.pb" if path.suffix == ".aab" else "resources.arsc")
        ids = set(re.findall(rb"1:[0-9]+:android:[a-f0-9]+", resource.replace(b"\0", b"")))
        expected = {"production": {b"1:534033596003:android:00cd3b56b43a839f7fc256"},
                    "qa": {b"1:138385562076:android:c6ef60bec044bb5af89719"}, "off": set()}[mode]
        valid = ids == expected
        if valid and mode != "off":
            reference = staged(mode, "google-services.json")
            if reference is not None:
                key = android_key(reference, next(iter(ids)).decode(), project, mode)
                # Binary resources use UTF-8 or UTF-16LE string pools depending on the packager.
                valid = bool(key) and (key in resource or key.decode().encode("utf-16-le") in resource)
    if not valid:
        sys.exit(f"Unexpected Firebase configuration in {path.name} (expected {mode})")
    print(f"Firebase verified: {path.name} ({mode})")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit("Expected a mode and at least one package")
    for artifact in sys.argv[2:]:
        verify(artifact, sys.argv[1])
