"""Stage Firebase client files on an ephemeral GitHub runner."""
from pathlib import Path
import base64
import os
import sys
import tempfile

targets = {
    "android": ("google-services.json", ("production", "qa")),
    "ios": ("GoogleService-Info.plist", ("qa",)),
    "ios-device": ("GoogleService-Info.plist", ("production",)),
}
filename, modes = targets[sys.argv[1]]
root = Path(tempfile.mkdtemp(dir=os.environ["RUNNER_TEMP"]))
for mode in modes:
    data = base64.b64decode(os.environ[mode.upper() + "_B64"], validate=True)
    if not data:
        sys.exit(f"Missing {mode} Firebase configuration for {sys.argv[1]}")
    folder = root / mode
    folder.mkdir()
    (folder / filename).write_bytes(data)

with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as output:
    print(f"STARTUPBOT_FIREBASE_DIR={root}", file=output)
    print("STARTUPBOT_FIREBASE_REQUIRED=1", file=output)
