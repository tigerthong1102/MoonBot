"""Schedule discovered XCTest cases in balanced groups and verify their results."""
import json
import math
import os
from pathlib import Path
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
    subprocess.run([*command, "-resultBundlePath", str(result), *selection], check=True)
    report = subprocess.check_output(["xcrun", "xcresulttool", "get", "test-results",
                                      "tests", "--path", str(result)])
    verify(expected, json.loads(report))
    print(f"Verified {len(expected)} simulator tests in group {shard} of {len(groups)}")


if __name__ == "__main__":
    execute(*sys.argv[1:])
