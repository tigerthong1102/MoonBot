"""Install only the platform-appropriate Firebase client plist before code signing."""
import os
from pathlib import Path
import plistlib
import sys

APP_IDS = {
    "production": ("startupbotai", "1:534033596003:ios:31edd2cc8c73e68b7fc256"),
    "qa": ("startupbot-qa-isolated-tests", "1:138385562076:ios:caa59eba6964ba0cf89719"),
}


def embed():
    env = os.environ
    production = env["CONFIGURATION"] == "Release" and env["PLATFORM_NAME"] == "iphoneos"
    mode = "production" if production else "qa"
    root = Path(env.get("STARTUPBOT_FIREBASE_DIR", Path.home() / "Library/Application Support/StartupBot Analytics"))
    destination = Path(env["TARGET_BUILD_DIR"]) / env["UNLOCALIZED_RESOURCES_FOLDER_PATH"] / "GoogleService-Info.plist"
    source = root / mode / destination.name
    destination.unlink(missing_ok=True)
    if not source.is_file():
        internal = env.get("STARTUPBOT_INTERNAL_OFFLINE") == "1" and env.get("CODE_SIGNING_ALLOWED") == "NO"
        if (production and not internal) or env.get("STARTUPBOT_FIREBASE_REQUIRED") == "1":
            sys.exit(f"error: Missing {mode} Firebase iOS configuration")
        return
    project, app_id = APP_IDS[mode]
    data = plistlib.loads(source.read_bytes())
    expected = {
        "BUNDLE_ID": "ai.startupbot.ios", "GOOGLE_APP_ID": app_id,
        "PROJECT_ID": project, "GCM_SENDER_ID": app_id.split(":")[1],
    }
    if (env["PRODUCT_BUNDLE_IDENTIFIER"] != expected["BUNDLE_ID"]
            or any(data.get(k) != v for k, v in expected.items())
            or not isinstance(data.get("API_KEY"), str) or not data["API_KEY"].strip()):
        sys.exit(f"error: Invalid {mode} Firebase iOS configuration")
    destination.write_bytes(plistlib.dumps(data, fmt=plistlib.FMT_BINARY))


if __name__ == "__main__":
    embed()
