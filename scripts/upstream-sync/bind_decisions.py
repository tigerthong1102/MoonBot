#!/usr/bin/env python3
"""Bind content-reviewed decisions to immutable candidate entries, including relocated targets."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import subprocess

from inventory import fingerprint, read_json, tree


def bind(repo, inventory, documents, structural=()):
    refs = inventory["refs"]
    candidate = refs["candidate"]
    final = tree(repo, candidate)
    rows = {row["path"]: row for row in inventory["rows"] if row["category"] == "requires_review"}
    choices = defaultdict(list)
    issues = []
    proofs = defaultdict(list)
    for doc in [*documents, *structural]:
        destination = proofs if doc in structural else choices
        for name, decision in read_json(doc).items():
            if name not in rows:
                continue
            row = rows[name]
            entry = final.get(name)
            oid = entry.split(":", 1)[1] if entry else None
            if decision.get("fingerprint") == row["fingerprint"] and not decision.get("target"):
                destination[name].append(decision)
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
                if decision.get("target_entry") != final[target]:
                    issues.append(f"{doc.name}: missing or stale relocation entry for {name} at {target}")
                    continue
                identity["relocation_evidence"] = {**identity.get("relocation_evidence", {}), target: final[target]}
            destination[name].append({**decision, "fingerprint": fingerprint(identity)})
    output = {}
    for name in choices.keys() | proofs.keys():
        semantic = choices[name]
        structural_proofs = proofs[name]
        decisions = semantic + structural_proofs
        # A byte-level proof establishes how a file merged. A reviewed contract
        # can also establish why that result preserves a stronger local policy.
        classifications = {d["category"] for d in semantic or structural_proofs}
        same_target = len({(d.get("target"), d["fingerprint"]) for d in decisions}) == 1
        unsupported = any(d["category"] not in {"imported_with_adaptation", "already_equivalent"} for d in structural_proofs)
        supported = {"imported_with_adaptation", "stronger_startupbot", "already_equivalent"}
        if rows[name]["vendor"] == rows[name]["candidate"] and rows[name]["original_upstream_delta"]:
            supported.add("imported_unchanged")
        incompatible = structural_proofs and not classifications <= supported
        if len(classifications) != 1 or not same_target or unsupported or incompatible:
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
    p.add_argument("--structural-proof", action="append", default=[], type=Path,
                   help="generated source merge evidence; repeat for each independent verifier")
    p.add_argument("decisions", nargs="+", type=Path)
    a = p.parse_args()
    decisions, issues = bind(a.repo, read_json(a.inventory), a.decisions, a.structural_proof)
    a.output.write_text(json.dumps(decisions, indent=2, sort_keys=True) + "\n")
    for issue in issues:
        print(issue)
    print(f"Bound {len(decisions)} decisions. {len(issues)} input issues.")
    return bool(issues)


if __name__ == "__main__":
    raise SystemExit(main())
