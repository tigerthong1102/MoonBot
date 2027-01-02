import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
from zipfile import ZipFile


def expected_origin(mode, origin):
    if mode == "pairing-only" and origin == "":
        return ""
    match = re.fullmatch(r"https://([a-z0-9.-]+)(?::([1-9][0-9]{0,4}))?", origin)
    if mode != "standalone" or not match or int(match[2] or 443) > 65535:
        raise ValueError()
    host = match[1]
    labels = host.split(".")
    if (len(host) > 253 or len(labels) < 2 or not re.fullmatch("[a-z]{2,63}", labels[-1])
            or any(not re.fullmatch("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels)
            or labels[-1] in {"invalid", "localhost", "local", "test", "example", "internal"}
            or host.endswith((".example.com", ".example.net", ".example.org"))
            or host in {"example.com", "example.net", "example.org"}):
        raise ValueError()
    return origin


def ios_inbox_host(origin, override=""):
    host = "inbox.invalid"
    if origin:
        parsed = urlsplit(expected_origin("standalone", origin))
        if parsed.port == 443:
            raise ValueError()
        host = parsed.hostname
    if override and override != host:
        raise ValueError()
    return host


def unique_entry(archive, name):
    if archive.namelist().count(name) != 1:
        raise ValueError()
    return archive.read(name)


def android_origin(path, aapt2, resource):
    with tempfile.TemporaryDirectory() as directory:
        apk = path
        if path.suffix == ".aab":
            # AAPT2 reads protobuf resource tables at the root of a proto APK.
            apk = Path(directory) / "base.apk"
            with ZipFile(path) as bundle, ZipFile(apk, "w") as base:
                if [p for p in bundle.namelist() if p.endswith("/resources.pb")] != ["base/resources.pb"]:
                    raise ValueError()
                base.writestr("resources.pb", unique_entry(bundle, "base/resources.pb"))
                base.writestr("AndroidManifest.xml", unique_entry(bundle, "base/manifest/AndroidManifest.xml"))
        else:
            with ZipFile(path) as archive:
                unique_entry(archive, "resources.arsc")
        dump = subprocess.run([aapt2, "dump", "resources", apk], check=True,
                              capture_output=True, text=True, timeout=60).stdout
    blocks = re.findall(rf"^    resource \S+ string/{resource}(?:[ \t][^\n]*)?\n((?:      [^\n]*\n)+)", dump, re.M)
    if len(blocks) != 1:
        raise ValueError()
    value = re.fullmatch(r'      \(\) "([^"\n]*)"(?: src=[^\n]*)?\n', blocks[0])
    if not value:
        raise ValueError()
    return value[1]


def verify(directory, suffix, expected, aapt2, inbox=""):
    files = [p for p in directory.iterdir() if p.suffix in {".apk", ".aab", ".zip"}]
    if len(files) != 1 or files[0].suffix != suffix:
        raise ValueError()
    path = files[0]
    if suffix == ".zip":
        prefix = "StartupBot.xcarchive/Products/Applications/" if directory.name == "ios-device" else ""
        with ZipFile(path) as archive:
            app = prefix + "StartupBot.app/"
            info = plistlib.loads(unique_entry(archive, app + "Info.plist"))
            for name in archive.namelist():
                if not re.fullmatch(re.escape(app) + r"([^/]+\.lproj/)?InfoPlist\.strings", name):
                    continue
                data = unique_entry(archive, name)
                try:
                    localized = plistlib.loads(data)
                except plistlib.InvalidFileException:
                    converted = subprocess.run(["plutil", "-convert", "xml1", "-o", "-", "--", "-"],
                                               input=data, capture_output=True, check=True, timeout=10)
                    localized = plistlib.loads(converted.stdout)
                if "StartupBotMobileOrigin" in localized or "StartupBotInboxOrigin" in localized:
                    raise ValueError()
        if info["StartupBotInboxOrigin"] != inbox:
            raise ValueError()
        actual = info["StartupBotMobileOrigin"]
    else:
        if android_origin(path, aapt2, "startupbot_inbox_origin") != inbox:
            raise ValueError()
        actual = android_origin(path, aapt2, "startupbot_mobile_origin")
    if actual != expected:
        raise ValueError()


def qualify(target, root, mode, origin, aapt2, inbox="", inbox_host=""):
    if target == "config":
        expected_origin(mode, origin)
        return
    packages = {
        "android": [(root / "downloads/android" / arch, ".apk")
                    for arch in ("arm64-v8a", "armeabi-v7a", "x86_64", "x86", "universal")]
                   + [(root / "downloads/android/bundle", ".aab")],
        "ios": [(root / "ios-arm64", ".zip"), (root / "ios-x86_64", ".zip")],
        "ios-device": [(root / "ios-device", ".zip")],
    }[target]
    for directory, _ in packages:
        (directory / "mobile-mode.json").unlink(missing_ok=True)
    expected = expected_origin(mode, origin)
    if target in ("ios", "ios-device"):
        host = ios_inbox_host(inbox, inbox_host)
    for directory, suffix in packages:
        verify(directory, suffix, expected, aapt2, inbox)
        if target == "ios" and inbox:
            arch = directory.name.removeprefix("ios-")
            evidence = directory / f"ai.startupbot.ios.{arch}.simulated-entitlements.plist"
            domains = plistlib.loads(evidence.read_bytes()).get("com.apple.developer.associated-domains")
            if domains != ["applinks:" + host]:
                raise ValueError()
    for directory, _ in packages:
        (directory / "mobile-mode.json").write_text(json.dumps({"mode": mode, "embeddedOriginMatches": True}) + "\n")


if __name__ == "__main__":
    try:
        _, target = sys.argv
        inbox = os.environ.get("STARTUPBOT_INBOX_ORIGIN", "")
        host = os.environ.get("STARTUPBOT_INBOX_HOST", "")
        if target == "ios-inbox-host":
            print(ios_inbox_host(inbox, host))
        else:
            qualify(target, Path("mobile-artifacts"), os.environ["MOBILE_MODE"],
                    os.environ["STARTUPBOT_MOBILE_ORIGIN"], os.environ.get("AAPT2", "aapt2"), inbox, host)
    except Exception:
        sys.exit("Mobile mode or embedded origin could not be verified. Check configuration, artifacts and SDK tools.")
