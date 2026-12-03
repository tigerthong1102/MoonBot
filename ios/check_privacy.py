"""Check the source app manifest or the manifest in an extracted app bundle."""

import argparse
import plistlib
from pathlib import Path


def check(path):
    with path.open("rb") as stream:
        manifest = plistlib.load(stream)
    entries = manifest["NSPrivacyCollectedDataTypes"]
    by_type = {item["NSPrivacyCollectedDataType"]: item for item in entries}
    if len(by_type) != len(entries):
        raise ValueError("Duplicate collected data type")
    for name in ("EmailAddress", "UserID", "EmailsOrTextMessages", "OtherUserContent", "PhotosorVideos", "AudioData"):
        entry = by_type["NSPrivacyCollectedDataType" + name]
        if entry["NSPrivacyCollectedDataTypeLinked"] is not True:
            raise ValueError(f"{name} must include account linkage")
        if type(entry["NSPrivacyCollectedDataTypeTracking"]) is not bool:
            raise ValueError(f"{name} needs a tracking decision")
        purposes = entry["NSPrivacyCollectedDataTypePurposes"]
        if not isinstance(purposes, list) or "NSPrivacyCollectedDataTypePurposeAppFunctionality" not in purposes:
            raise ValueError(f"{name} must include app functionality")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", nargs="?", type=Path, default=Path(__file__).parent / "App/PrivacyInfo.xcprivacy")
    check(parser.parse_args().manifest)
