#!/usr/bin/env python3
"""Run pinned Git blobs against shared offline fixtures in disposable homes."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile

HARNESS = Path(__file__).with_name("contracts.mjs")
MODULES = (
    "server/atomic.ts",
    "server/perf/loop-stalls.ts",
    "server/context-budget.ts",
    "server/model-context-window.ts",
    "server/drivers/local-inject.ts",
    "server/drivers/ollama-context.ts",
    "server/host/sse-replay.ts",
    "packages/phone-protocol/src/pairing-code.ts",
    "shared/pairing-code.ts",
    "src/locales/en.json",
)
OPTIONAL = ("server/thread-lookup.ts", "server/perf/loop-pause.ts", "server/thread-lookup-cache.test.ts")
PREVIEW = ("server/thread-lookup.ts", "server/thread-lookup-cache.test.ts")
TESTS = ("server/atomic.test.ts", "server/context-budget.test.ts", "server/host/sse-replay.test.ts", "shared/pairing-code.test.ts")


def git(repo, *args):
    return subprocess.check_output(["git", "-C", repo, *args])


def extract(repo, revision, names, dest):
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("Expected a full immutable commit SHA")
    if git(repo, "cat-file", "-t", revision).strip() != b"commit":
        raise ValueError("Expected a commit object")
    blobs = {}
    for name in names:
        spec = revision + ":" + name
        if name in OPTIONAL and not git(repo, "ls-tree", revision, name):
            continue
        data = git(repo, "cat-file", "blob", spec)
        file = dest / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(data)
        blobs[name] = git(repo, "rev-parse", spec).decode().strip()
    return blobs


def run_lane(repo, revision, node, dependencies, scratch, overlay=None):
    with tempfile.TemporaryDirectory(dir=scratch, prefix="oss-contracts-") as tmp:
        root = Path(tmp).resolve()
        fixture = root / "fixture"
        fixture.mkdir()
        blobs = extract(repo, revision, ("LICENSE", "NOTICE", *MODULES, *OPTIONAL, *TESTS), fixture)
        overlay_hashes = {}
        if overlay:
            for name in PREVIEW:
                data = (overlay / name).read_bytes()
                (fixture / name).write_bytes(data)
                overlay_hashes[name] = hashlib.sha256(data).hexdigest()
        home = root / "home"
        home.mkdir()
        temp = root / "tmp"
        temp.mkdir()
        env = {
            "HOME": str(home), "USERPROFILE": str(home), "TMPDIR": str(temp),
            "PATH": str(Path(node).parent) + os.pathsep + os.defpath,
            "XDG_CACHE_HOME": str(home / "cache"), "XDG_CONFIG_HOME": str(home / "config"),
            "OPENMAUSBOT_DATA_DIR": str(home / "data"), "CI": "1", "TZ": "UTC",
            "LC_ALL": "C", "VITEST": "1",
        }
        (fixture / "package.json").write_text('{"private":true,"type":"module"}\n')
        # Resolve the preinstalled runner, but keep its mutable cache inside the fixture.
        package_dir = fixture / "node_modules"
        package_dir.mkdir()
        runner = dependencies / "vitest"
        (package_dir / "vitest").symlink_to(runner.resolve(), target_is_directory=True)
        version = json.loads((runner / "package.json").read_text())["version"]
        output = subprocess.check_output([node, str(HARNESS)], cwd=fixture, env=env, timeout=90)
        outcome = json.loads(output)
        report = root / "vitest.json"
        selected_tests = list(TESTS)
        if (fixture / "server/thread-lookup-cache.test.ts").is_file():
            selected_tests.append("server/thread-lookup-cache.test.ts")
        invocation = [node, str(runner / "vitest.mjs"), "run", "--maxWorkers=1", "--reporter=json",
                      "--outputFile=" + str(report), *selected_tests]
        run = subprocess.run(invocation, cwd=fixture, env=env, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, text=True, timeout=120)
        if not report.is_file():
            raise RuntimeError(run.stdout[-3000:])
        suites = json.loads(report.read_text())
        tests = [{"file": str(Path(suite["name"]).relative_to(fixture)),
                  "status": suite["status"], "tests": [
                      {"name": test["fullName"], "status": test["status"]} for test in suite["assertionResults"]
                  ]} for suite in suites["testResults"]]
        outcome.update({"sourceCommit": revision, "sourceBlobs": blobs, "previewOverlaySha256": overlay_hashes, "vitest": {
            "version": version, "exitCode": run.returncode, "passed": suites["numPassedTests"],
            "failed": suites["numFailedTests"], "total": suites["numTotalTests"], "suites": tests}})
        return outcome


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", nargs=2, metavar=("REPO", "SHA"), required=True)
    parser.add_argument("--compare", nargs=2, metavar=("REPO", "SHA"), required=True)
    parser.add_argument("--role", choices=("pre-sync-baseline", "module-preview", "integration-candidate"), required=True)
    parser.add_argument("--module-overlay", type=Path, help="Worktree with thread lookup fix, for module-preview only")
    parser.add_argument("--node", default=shutil.which("node"))
    parser.add_argument("--dependencies", type=Path, required=True, help="Installed node_modules containing Vitest")
    parser.add_argument("--scratch", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if bool(args.module_overlay) != (args.role == "module-preview"):
        parser.error("--module-overlay requires --role module-preview and vice versa")
    node = shutil.which(args.node)
    if not node:
        parser.error("Node executable unavailable")
    deps = args.dependencies.resolve()
    reference = run_lane(*args.reference, node, deps, args.scratch)
    comparison = run_lane(*args.compare, node, deps, args.scratch, args.module_overlay)
    lanes = [reference, comparison]
    ref_contracts, other_contracts = [lane["contracts"] for lane in lanes]
    differences = [key for key in sorted(set(ref_contracts) | set(other_contracts))
                   if ref_contracts.get(key) != other_contracts.get(key)]
    host = {"os": platform.system(), "kernel": platform.release(), "arch": platform.machine(),
            "cpuCount": os.cpu_count(), "node": subprocess.check_output([node, "-v"], text=True).strip()}
    if platform.system() == "Darwin":
        for field, key in (("cpu", "machdep.cpu.brand_string"), ("ramBytes", "hw.memsize")):
            host[field] = subprocess.check_output(["sysctl", "-n", key], text=True).strip()
    blocked = sorted(key for key in set(ref_contracts) | set(other_contracts)
                     if not other_contracts.get(key, {}).get("passed"))
    improved = sorted(key for key, result in ref_contracts.items()
                      if not result["passed"] and other_contracts.get(key, {}).get("passed"))
    result = {"schema": 1, "scope": "isolated module contracts; synthetic offline fixtures",
              "harnessSha256": hashlib.sha256(HARNESS.read_bytes()).hexdigest(),
              "host": host, "comparisonRole": args.role, "reference": reference, "comparison": comparison,
              "differingContracts": differences, "comparisonFailures": blocked, "correctedReferenceFailures": improved}
    args.output.write_text(json.dumps(result, indent=2) + "\n")
    print(f"{len(ref_contracts)} reference contracts, {len(other_contracts)} comparison contracts, "
          f"{len(differences)} differences. Evidence: {args.output}")
    return int(any(lane["vitest"]["exitCode"] for lane in lanes) or bool(blocked))


if __name__ == "__main__":
    sys.exit(main())
