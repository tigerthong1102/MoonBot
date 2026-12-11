#!/usr/bin/env python3
"""Run both #327 cases on immutable product sources, then on the one-line timer mutant."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

TEST = "server/drivers/claude-turns-4.test.ts"
DRIVER = "server/drivers/claude.ts"
LINE = b"      if (!turn.settled && turn.continuationGrace) turn.armGrace?.();\n"
SELECT = "steer that lands while a result is held"


def run(source, home, phase):
    work = home / phase
    work.mkdir()
    env = {key: os.environ[key] for key in ("PATH", "TMPDIR", "SYSTEMROOT", "COMSPEC") if key in os.environ}
    report = work / "result.json"
    env.update(HOME=str(work), USERPROFILE=str(work), OMB_DATA_DIR=str(work / "data"), CI="true")
    cmd = ["node", str(source / "node_modules/vitest/vitest.mjs"), "run", "--maxWorkers=1",
           "--reporter=json", f"--outputFile={report}", TEST, "-t", SELECT]
    result = subprocess.run(cmd, cwd=source, env=env, capture_output=True, text=True, timeout=180)
    if not report.exists():
        raise RuntimeError((result.stdout + result.stderr)[-3000:])
    tests = [c for suite in json.loads(report.read_text())["testResults"] for c in suite["assertionResults"]
             if c["status"] != "pending" and SELECT in c["fullName"]]
    expected = "failed" if phase == "mutant" else "passed"
    if result.returncode != int(phase == "mutant") or len(tests) != 2 or any(t["status"] != expected for t in tests):
        raise ValueError(f"{phase}: unexpected result {[(t['fullName'], t['status'], t.get('failureMessages', [])[:1]) for t in tests]}")
    if phase == "mutant" and not all("expected true to be false" in " ".join(t["failureMessages"]) for t in tests):
        raise ValueError("Both cases must fail on premature completion")
    return {"exit": result.returncode, "cases": {t["fullName"]: t["status"] for t in tests},
            "driver_sha256": hashlib.sha256((source / DRIVER).read_bytes()).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.candidate):
        parser.error("Provide a full candidate commit ID")
    repo = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
    with tempfile.TemporaryDirectory(prefix="startupbot-claude-grace-") as tmp:
        base = Path(tmp)
        source = base / "source"
        source.mkdir()
        with subprocess.Popen(["git", "-C", repo, "archive", args.candidate], stdout=subprocess.PIPE) as archive:
            subprocess.run(["tar", "-xf", "-", "-C", source], stdin=archive.stdout, check=True)
            if archive.wait() != 0:
                raise RuntimeError("Failed to export candidate")
        (source / "node_modules").symlink_to(repo / "node_modules", target_is_directory=True)
        driver = source / DRIVER
        original = driver.read_bytes()
        if original.count(LINE) != 1:
            raise ValueError("The renewal implementation changed. Inspect the driver before mutating.")
        receipt = {"candidate": args.candidate, "fixture": TEST,
                   "test_sha256": hashlib.sha256((source / TEST).read_bytes()).hexdigest(),
                   "runtime": subprocess.check_output(["node", "--version"], text=True).strip(),
                   "vitest": json.loads((source / "node_modules/vitest/package.json").read_text())["version"],
                   "mutation": LINE.decode().strip()}
        receipt["original"] = run(source, base, "original")
        driver.write_bytes(original.replace(LINE, b""))
        receipt["mutant"] = run(source, base, "mutant")
        driver.write_bytes(original)
        receipt["restored"] = run(source, base, "restored")
    args.output.write_text(json.dumps(receipt, indent=2) + "\n")
    print("Both cases passed, detected premature completion after mutation, and passed after restoration.")


if __name__ == "__main__":
    main()
