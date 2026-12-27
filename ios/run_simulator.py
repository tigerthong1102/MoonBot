"""Schedule discovered XCTest cases in balanced groups and verify their results."""
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys

APP = "StartupBotAppTests"
UI = "StartupBotUITests"
MAX_RUNNERS = 5
TARGET_SECONDS = 900
INTEL_SECONDS = {
    "testWelcomeAndEmailAtLargeType": 940,
    "testAppearanceChoicesPersistWhenTheSignedInPhoneRelaunches": 246,
    "testQuietHomeOmitsRedundantShortcutsAndEmptyUpdates": 156,
    "testPhoneAccountAppPathAndSearchReturnToTheHub": 134,
    "testQuickSwitchAcrossThreadsAndRelaunch": 126,
}


def partition(catalog):
    if catalog["errors"] or len(catalog["values"]) != 1:
        raise ValueError("Incomplete or ambiguous XCTest discovery")
    plan = catalog["values"][0]
    cases = [row["identifier"] for row in plan["enabledTests"]]
    if plan["disabledTests"] or len(cases) != len(set(cases)):
        raise ValueError("Disabled or repeated XCTest cases")
    if {case.split("/")[0] for case in cases} != {APP, UI}:
        raise ValueError("Expected both the app and UI test bundles")

    units = sorted(case for case in cases if case.startswith(APP + "/"))
    batches = [(40, units)]
    for case in cases:
        if case.startswith(UI + "/"):
            method = case.rsplit("/", 1)[-1].removesuffix("()")
            batches.append((INTEL_SECONDS.get(method, 80), [case]))
    count = min(MAX_RUNNERS, len(batches), math.ceil(sum(t for t, _ in batches) / TARGET_SECONDS))
    groups = [[] for _ in range(count)]
    loads = [0] * count
    for seconds, batch in sorted(batches, reverse=True):
        index = loads.index(min(loads))
        groups[index].extend(batch)
        loads[index] += seconds
    return groups


def verify(expected, results):
    passed = []
    for plan in results["testNodes"]:
        for bundle in plan["children"]:
            for group in bundle["children"]:
                for case in group["children"]:
                    if case["nodeType"] != "Test Case" or case["result"] != "Passed":
                        raise ValueError(f"Unsuccessful test: {case['name']}")
                    passed.append(bundle["name"] + "/" + case["nodeIdentifier"])
    if not expected or sorted(passed) != sorted(expected):
        raise ValueError(f"Expected {len(expected)} cases, got {len(passed)}. "
                         f"Missing: {set(expected) - set(passed)}. Extra: {set(passed) - set(expected)}.")


BOOT_FAILURE = ("Early unexpected exit, operation never finished bootstrapping - no restart will be attempted. "
                "(Underlying Error: Test crashed with signal kill before establishing connection.)")
AX_BOOT_FAILURE = ("The test runner failed to initialize for UI testing. "
                   "(Underlying Error: Timed out waiting for AX loaded notification)")


def boot_failed_before_tests(report, simulator):
    # Xcode 26.2 reports runner initialization errors as synthetic System Failures.
    try:
        device, = report["devices"]
        plan, = report["testNodes"]
        bundle, = plan["children"]
        suite, = bundle["children"]
        case, = suite["children"]
        message, = case["children"]
        return (device["architecture"] == "x86_64" and device["platform"] == "iOS Simulator" and
                device["osVersion"] == "26.2" and device["deviceId"] == simulator and
                plan["nodeType"] == "Test Plan" and bundle["nodeType"] == "UI test bundle" and
                bundle["name"] == UI and suite["nodeType"] == "Test Suite" and suite["name"] == "System Failures" and
                case["nodeType"] == "Test Case" and case["result"] == "Failed" and
                re.fullmatch(r"StartupBotUITests-Runner \([0-9]+\) encountered an error", case["nodeIdentifier"]) is not None and
                message in ({"nodeType": "Failure Message", "name": BOOT_FAILURE},
                            {"nodeType": "Failure Message", "name": AX_BOOT_FAILURE}))
    except (KeyError, TypeError, ValueError):
        return False


def test_report(result):
    return json.loads(subprocess.check_output(["xcrun", "xcresulttool", "get", "test-results",
                                               "tests", "--path", str(result)]))


def launch(command, result, simulator, expected):
    try:
        subprocess.run(command, check=True)
    except subprocess.CalledProcessError as error:
        if (error.returncode != 65 or not result.is_dir() or not all(case.startswith(UI + "/") for case in expected)
                or not boot_failed_before_tests(test_report(result), simulator)):
            raise
        result.rename(result.with_name("Bootstrap.xcresult"))
        if "GITHUB_OUTPUT" in os.environ:
            with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                print("bootstrap=true", file=output)
        print("::warning::XCTest UI runner failed to initialize. Starting it once more on the same simulator.", flush=True)
        subprocess.run(["xcrun", "simctl", "bootstatus", simulator, "-b"], check=True)
        subprocess.run(command, check=True)


def execute(mode, root, simulator, shard=None):
    root = Path(root).resolve()
    spec, = (root / "Products").glob("*.xctestrun")
    command = ["xcodebuild", "test-without-building", "-xctestrun", str(spec),
               "-destination", f"platform=iOS Simulator,id={simulator}", "-parallel-testing-enabled", "NO"]
    plan = root / "plan.json"
    if mode == "plan":
        catalog = root / "catalog.json"
        subprocess.run([*command, "-enumerate-tests", "-test-enumeration-style", "flat",
                        "-test-enumeration-format", "json", "-test-enumeration-output-path", str(catalog)], check=True)
        groups = partition(json.loads(catalog.read_text()))
        plan.write_text(json.dumps(groups))
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("shards=" + json.dumps(list(range(1, len(groups) + 1))), file=output)
        return

    groups = json.loads(plan.read_text())
    if mode != "test" or not 1 <= int(shard) <= len(groups) <= MAX_RUNNERS:
        raise ValueError("Invalid simulator shard")
    expected = groups[int(shard) - 1]
    if not expected:
        raise ValueError("Empty simulator shard")
    result = root / "StartupBot.xcresult"
    selection = ["-only-testing:" + case.removesuffix("()") for case in expected]
    launch([*command, "-test-timeouts-enabled", "YES", "-default-test-execution-time-allowance", "600",
            "-maximum-test-execution-time-allowance", "2400",
            "-resultBundlePath", str(result), *selection], result, simulator, expected)
    verify(expected, test_report(result))
    print(f"Verified {len(expected)} simulator tests in group {shard} of {len(groups)}")


if __name__ == "__main__":
    execute(*sys.argv[1:])
