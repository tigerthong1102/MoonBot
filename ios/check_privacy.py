"""Check the source app manifest or the manifest in an extracted app bundle."""

import argparse
import plistlib
from pathlib import Path


def check(path):
    with path.open("rb") as stream:
        manifest = plistlib.load(stream)
    tracking = manifest["NSPrivacyTracking"]
    domains = manifest.get("NSPrivacyTrackingDomains", [])
    if not isinstance(domains, list) or any(not isinstance(d, str) or not d.strip() for d in domains):
        raise ValueError("Tracking domains must be nonempty strings in an array")
    if type(tracking) is not bool or tracking != bool(domains):
        raise ValueError("Tracking requires domains and nontracking must omit them or use an empty list")
    entries = manifest["NSPrivacyCollectedDataTypes"]
    for entry in entries:
        tracked = entry["NSPrivacyCollectedDataTypeTracking"]
        if type(tracked) is not bool or (tracked and not tracking):
            raise ValueError("Each tracking flag must be boolean and consistent with app tracking")
    by_type = {item["NSPrivacyCollectedDataType"]: item for item in entries}
    if len(by_type) != len(entries):
        raise ValueError("Duplicate collected data type")
    for name in ("EmailAddress", "UserID", "EmailsOrTextMessages", "OtherUserContent", "PhotosorVideos", "AudioData"):
        entry = by_type["NSPrivacyCollectedDataType" + name]
        if entry["NSPrivacyCollectedDataTypeLinked"] is not True:
            raise ValueError(f"{name} must include account linkage")
        purposes = entry["NSPrivacyCollectedDataTypePurposes"]
        if not isinstance(purposes, list) or "NSPrivacyCollectedDataTypePurposeAppFunctionality" not in purposes:
            raise ValueError(f"{name} must include app functionality")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", nargs="?", type=Path, default=Path(__file__).parent / "App/PrivacyInfo.xcprivacy")
    check(parser.parse_args().manifest)
