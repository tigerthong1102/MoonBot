"""Check the source app manifest or the manifest in an extracted app bundle."""

import argparse
import plistlib
import re
from pathlib import Path


def is_domain(value):
    if not isinstance(value, str):
        return False
    try:
        host = value.encode("idna").decode("ascii")
    except UnicodeError:
        return False
    labels = host.split(".")
    return (
        len(host) <= 253
        and len(labels) >= 2
        and not labels[-1].isdigit()
        and all(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label) for label in labels)
    )


def check(path):
    with path.open("rb") as stream:
        manifest = plistlib.load(stream)
    tracking = manifest["NSPrivacyTracking"]
    domains = manifest.get("NSPrivacyTrackingDomains", [])
    if not isinstance(domains, list) or not all(is_domain(domain) for domain in domains):
        raise ValueError("Use an array of bare tracking domain names without URLs, ports, paths or queries")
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
