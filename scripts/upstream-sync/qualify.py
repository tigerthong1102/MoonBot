#!/usr/bin/env python3
"""Produce the full original-to-product inventory and bind its reviewed decisions."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-repo", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--mergiraf", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    tools = Path(__file__).resolve().parent
    repo = tools.parent.parent
    candidate = subprocess.check_output(["git", "-C", repo, "rev-parse", "--verify",
                                         "--end-of-options", args.candidate + "^{commit}"], text=True).strip()
    manifest_path = args.manifest.resolve().relative_to(repo)
    def candidate_file(path):
        return subprocess.check_output(["git", "-C", repo, "show", f"{candidate}:{path}"])

    manifest = json.loads(candidate_file(manifest_path))
    base = [sys.executable, tools / "inventory.py", "--repo", repo, "--upstream-repo", args.source_repo.resolve(),
            "--upstream", manifest["upstream_sha"], "--baseline", manifest["destination_baseline"],
            "--common", manifest["vendor_parent"], "--vendor", manifest["vendor_sha"],
            "--candidate", candidate]
    if manifest.get("previous_upstream_sha"):
        base.extend(["--upstream-base", manifest["previous_upstream_sha"]])
    with tempfile.TemporaryDirectory(prefix="startupbot-sync-inventory-") as tmp:
        exclusions = Path(tmp) / "exclusions.json"
        exclusions.write_bytes(candidate_file(manifest["exclusion_manifest"]))
        base.extend(["--exclusions", exclusions])
        raw, merge, ast, decisions = [Path(tmp) / (name + ".json") for name in ("raw", "merge", "ast", "bound")]
        # Initial inventory normally reports open decisions. Corruption/ancestry failures
        # cannot be masked by proceeding to the semantic review.
        first = subprocess.run([*base, "--output", raw], cwd=repo)
        if first.returncode:
            if not raw.exists():
                return first.returncode
            issues = json.loads(raw.read_text())["issues"]
            if issues != ["candidate has unresolved or confirmed blocked changes"]:
                raise ValueError(issues)
        subprocess.run([sys.executable, tools / "structural_decisions.py", "--repo", repo,
                        "--mergiraf", args.mergiraf.resolve(), "--inventory", raw, "--output", merge], check=True, cwd=repo)
        subprocess.run(["node", tools / "typescript-decisions.mjs", raw, ast], check=True, cwd=repo)
        ledger_paths = subprocess.check_output(["git", "-C", repo, "ls-tree", "--name-only",
                                                f"{candidate}:{manifest_path.parent}"], text=True).splitlines()
        ledgers = []
        for name in sorted(path for path in ledger_paths if path.endswith("-decisions.json")):
            ledger = Path(tmp) / name
            ledger.write_bytes(candidate_file(manifest_path.parent / name))
            ledgers.append(ledger)
        binding = subprocess.run([sys.executable, tools / "bind_decisions.py", "--repo", repo,
                                  "--inventory", raw, "--output", decisions, "--structural-proof", merge,
                                  "--structural-proof", ast, *ledgers], cwd=repo)
        # Always write the complete report, even for an unfinished candidate.
        final = subprocess.run([*base, "--decisions", decisions, "--output", args.output.resolve()], cwd=repo)
        return binding.returncode or final.returncode


if __name__ == "__main__":
    sys.exit(main())
