import base64
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import unittest
import zipfile

SCRIPTS = Path(__file__).resolve().parent


class FirebaseBuild(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.app = self.root / "Fixture.app"
        self.app.mkdir()
        (self.app / "Info.plist").write_bytes(plistlib.dumps({
            "CFBundleIdentifier": "ai.startupbot.ios", "FIREBASE_ANALYTICS_COLLECTION_ENABLED": False,
        }))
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
            config = self.app / "GoogleService-Info.plist"
            config.write_bytes(plistlib.dumps(dict(plistlib.loads(data), API_KEY="wrong")))
            self.check("verify-firebase-package.py", mode, self.app, success=False)
            config.write_bytes(data)
            if mode == "qa":
                self.check("verify-firebase-package.py", "production", self.app, success=False)
                root = Path(self.env["STARTUPBOT_FIREBASE_DIR"])
                (root / "qa").rename(root / "production")
                self.env["PLATFORM_NAME"] = "iphoneos"
                self.check("embed-ios-firebase.py", success=False)

    def test_packaged_android_key(self):
        app_id = "1:534033596003:android:00cd3b56b43a839f7fc256"
        config = {
            "project_info": {"project_id": "startupbotai", "project_number": app_id.split(":")[1]},
            "client": [{"client_info": {"mobilesdk_app_id": app_id,
                                        "android_client_info": {"package_name": "ai.startupbot.android"}},
                        "api_key": [{"current_key": "fixture-value"}]}],
        }
        (self.root / "production").mkdir()
        (self.root / "production/google-services.json").write_text(json.dumps(config))
        for kind, filename, encoding in [("apk", "resources.arsc", "utf-16-le"), ("aab", "base/resources.pb", "utf-8")]:
            path = self.root / ("test." + kind)
            for key in ["fixture-value", "wrong", ""]:
                with zipfile.ZipFile(path, "w") as archive:
                    archive.writestr(filename, (app_id + " " + key).encode(encoding))
                self.check("verify-firebase-package.py", "production", path, success=key == "fixture-value")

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
