import base64
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parent


class FirebaseBuild(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.app = self.root / "Fixture.app"
        self.app.mkdir()
        self.env = dict(os.environ, RUNNER_TEMP=str(self.root), GITHUB_ENV=str(self.root / "env"),
                        TARGET_BUILD_DIR=str(self.root), UNLOCALIZED_RESOURCES_FOLDER_PATH=self.app.name,
                        CONFIGURATION="Release", PLATFORM_NAME="iphoneos", PRODUCT_BUNDLE_IDENTIFIER="ai.startupbot.ios",
                        STARTUPBOT_FIREBASE_DIR=str(self.root), STARTUPBOT_FIREBASE_REQUIRED="1")

    def check(self, script, *args, success=True):
        result = subprocess.run([sys.executable, SCRIPTS / script, *args], env=self.env, capture_output=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        self.assertNotIn(b"fixture-value", result.stdout + result.stderr)

    def test_apple(self):
        for mode, project, app_id in [
            ("production", "startupbotai", "1:534033596003:ios:31edd2cc8c73e68b7fc256"),
            ("qa", "startupbot-qa-isolated-tests", "1:138385562076:ios:caa59eba6964ba0cf89719"),
        ]:
            data = plistlib.dumps(dict(PROJECT_ID=project, BUNDLE_ID="ai.startupbot.ios",
                                      GCM_SENDER_ID=app_id.split(":")[1], GOOGLE_APP_ID=app_id, API_KEY="fixture-value"))
            self.env[mode.upper() + "_B64"] = base64.b64encode(data).decode()
            self.check("stage-firebase-ci.py", "ios-device" if mode == "production" else "ios")
            self.env.update(line.split("=", 1) for line in (self.root / "env").read_text().splitlines())
            if mode == "qa":
                self.check("embed-ios-firebase.py", success=False)
                self.assertFalse((self.app / "GoogleService-Info.plist").exists())
                self.env["PLATFORM_NAME"] = "iphonesimulator"
            self.check("embed-ios-firebase.py")
            self.check("verify-firebase-package.py", mode, self.app)
            if mode == "qa":
                self.check("verify-firebase-package.py", "production", self.app, success=False)
                root = Path(self.env["STARTUPBOT_FIREBASE_DIR"])
                (root / "qa").rename(root / "production")
                self.env["PLATFORM_NAME"] = "iphoneos"
                self.check("embed-ios-firebase.py", success=False)

    def test_android(self):
        self.env.update(PRODUCTION_B64="", QA_B64="cWE=")
        self.check("stage-firebase-ci.py", "android", success=False)
        self.env["PRODUCTION_B64"] = "cHJvZA=="
        self.check("stage-firebase-ci.py", "android")
        self.env.update(line.split("=", 1) for line in (self.root / "env").read_text().splitlines())
        root = Path(self.env["STARTUPBOT_FIREBASE_DIR"])
        for mode, expected in [("production", "prod"), ("qa", "qa")]:
            self.assertEqual((root / mode / "google-services.json").read_text(), expected)


if __name__ == "__main__":
    unittest.main()
