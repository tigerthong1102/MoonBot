#!/usr/bin/env python3
"""Bind content-reviewed decisions to immutable candidate entries, including relocated targets."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import subprocess

from inventory import fingerprint, read_json, tree


def bind(repo, inventory, documents):
    refs = inventory["refs"]
    candidate = refs["candidate"]
    final = tree(repo, candidate)
    rows = {row["path"]: row for row in inventory["rows"] if row["category"] == "requires_review"}
    choices = defaultdict(list)
    issues = []
    for doc in documents:
        for name, decision in read_json(doc).items():
            if name not in rows:
                continue
            row = rows[name]
            entry = final.get(name)
            oid = entry.split(":", 1)[1] if entry else None
            if decision.get("fingerprint") == row["fingerprint"] and not decision.get("target"):
                choices[name].append(decision)
                continue
            if "candidate_blob" in decision and decision["candidate_blob"] != oid:
                issues.append(f"{doc.name}: stale blob for {name}")
                continue
            digest_key = "source_sha256" if "source_sha256" in decision else "candidate_sha256"
            digest = hashlib.sha256(subprocess.check_output(["git", "-C", repo, "cat-file", "blob", oid])).hexdigest() if oid else None
            if digest_key not in decision or decision[digest_key] != digest:
                issues.append(f"{doc.name}: missing or stale content digest for {name}")
                continue
            identity = {k: v for k, v in row.items() if k not in {"fingerprint", "category", "exclusion", "source_evidence"}}
            if target := decision.get("target"):
                if target not in final:
                    issues.append(f"{doc.name}: missing relocation {target} for {name}")
                    continue
                identity["relocation_evidence"] = {**identity.get("relocation_evidence", {}), target: final[target]}
            choices[name].append({**decision, "fingerprint": fingerprint(identity)})
    output = {}
    for name, decisions in choices.items():
        if len({(d["category"], d.get("target"), d["fingerprint"]) for d in decisions}) != 1:
            issues.append(f"conflicting decisions for {name}")
            continue
        preferred = decisions[0]
        output[name] = {**preferred, "reason": " ".join(dict.fromkeys(d["reason"] for d in decisions)),
                        "evidence": sorted({path for d in decisions for path in d["evidence"]})}
    return output, issues


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--repo", type=Path, required=True)
    p.add_argument("--inventory", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("decisions", nargs="+", type=Path)
    a = p.parse_args()
    decisions, issues = bind(a.repo, read_json(a.inventory), a.decisions)
    a.output.write_text(json.dumps(decisions, indent=2, sort_keys=True) + "\n")
    for issue in issues:
        print(issue)
    print(f"Bound {len(decisions)} decisions. {len(issues)} input issues.")
    return bool(issues)


if __name__ == "__main__":
    raise SystemExit(main())
