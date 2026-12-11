#!/usr/bin/env python3
"""Independently replay unresolved source decisions from four immutable Git blobs."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile


def reproduce(repo, binary, row):
    entries = [row.get(key) for key in ("common", "baseline", "vendor", "candidate")]
    if row["kind"] != "overlapping" or row["category"] != "requires_review" or not all(entries) or row.get("relocation_evidence"):
        return None
    refs = [entry.split(":") for entry in entries]
    if len({ref[0] for ref in refs}) != 1 or refs[0][0] not in {"100644", "100755"}:
        return None
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        inputs = []
        for side, (_, oid) in zip(("base", "left", "right"), refs[:3]):
            dest = root / side
            dest.write_bytes(subprocess.check_output(["git", "-C", repo, "cat-file", "blob", oid]))
            inputs.append(dest)
        try:
            result = subprocess.run([binary, "merge", "--path-name", row["path"], *inputs],
                                    capture_output=True, timeout=30)
        except subprocess.TimeoutExpired:
            return None
        if result.returncode != 0 or b"<<<<<<<" in result.stdout:
            return None
        final = subprocess.check_output(["git", "-C", repo, "cat-file", "blob", refs[-1][1]])
        if result.stdout != final:
            return None
    return row["path"], {
        "category": "imported_with_adaptation", "fingerprint": row["fingerprint"],
        "reason": "Replayed both independent source histories through Mergiraf 0.20.0. The clean output equals the candidate byte for byte with its original file mode.",
        "evidence": ["scripts/upstream-sync/structural_decisions.py"],
        "candidate_sha256": hashlib.sha256(final).hexdigest(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--mergiraf", type=Path, required=True)
    parser.add_argument("--inventory", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    binary = args.mergiraf.resolve()
    if subprocess.check_output([binary, "--version"], text=True).strip().split() != ["mergiraf", "0.20.0"]:
        parser.error("this reference uses Mergiraf 0.20.0")
    rows = json.loads(args.inventory.read_text())["rows"]
    with ThreadPoolExecutor(max_workers=3) as workers:
        decisions = dict(result for result in workers.map(lambda row: reproduce(args.repo, binary, row), rows) if result)
    args.output.write_text(json.dumps(decisions, indent=2, sort_keys=True) + "\n")
    print(f"{len(decisions)} structural merges reproduced")


if __name__ == "__main__":
    main()
