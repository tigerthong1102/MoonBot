#!/usr/bin/env python3
"""Compare immutable Git trees across separate original and product repositories."""

import argparse
from collections import Counter, defaultdict
from difflib import SequenceMatcher
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile

UNCHANGED = "imported_unchanged"
ADAPTED = "imported_with_adaptation"
EQUIVALENT = "already_equivalent"
STRONGER = "stronger_startupbot"
LICENSE = "excluded_license"
SERVICE = "excluded_infrastructure"
BLOCKED = "confirmed_blocker"
REVIEW = "requires_review"
LICENSE_SUBTYPES = {
    "enterprise", "upstream-visual-evidence", "product-artwork", "sponsor-mark",
    "mascot-geometry", "unverified-provenance", "supplier-mark",
}
MANUAL = {UNCHANGED, ADAPTED, EQUIVALENT, STRONGER, SERVICE, BLOCKED}


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args])


def commit(repo, ref):
    return git(repo, "rev-parse", "--verify", "--end-of-options", ref + "^{commit}").decode().strip()


def tree(repo, sha):
    nodes = {}
    for record in git(repo, "ls-tree", "-r", "-z", sha).split(b"\0"):
        if record:
            info, path = record.split(b"\t", 1)
            mode, _, oid = info.decode("ascii").split()
            nodes[os.fsdecode(path)] = mode + ":" + oid
    return nodes


def renames(repo, old, new):
    parts = iter(git(repo, "--attr-source=" + new, "diff-tree", "-r", "--no-commit-id", "--name-status", "-z",
                     "--find-renames=50%", "--diff-filter=R", "-l0", old, new).split(b"\0"))
    return [{"score": int(status[1:]), "from": os.fsdecode(next(parts)), "to": os.fsdecode(next(parts))}
            for status in parts if status]


def matches_clean_merge(repo, common, baseline, vendor, candidate):
    """Reproduce Git's text merge independently. Leave renames and mode changes for review."""
    values = [common, baseline, vendor, candidate]
    if not all(values):
        return False
    entries = [value.split(":", 1) for value in values]
    modes = {mode for mode, _ in entries}
    if len(modes) != 1 or modes.pop() not in {"100644", "100755"}:
        return False
    base, ours, theirs, final = [oid for _, oid in entries]
    process = subprocess.run(["git", "-C", str(repo), "merge-file", "--object-id", "-p",
                              ours, base, theirs], capture_output=True)
    if process.returncode == 0 and git_hash_blob(process.stdout, len(final)) == final:
        return "git_merge_file"
    # Edits on different words of the same line conflict in a line merge. Retain
    # every byte, including layout and comments, and accept only independent edits.
    inputs = [git(repo, "cat-file", "blob", oid) for oid in (base, ours, theirs)]
    if any(len(data) > 100_000 or b"\0" in data for data in inputs):
        return False
    tokens = [re.findall(rb"\s+|[A-Za-z0-9_$]+|[^\sA-Za-z0-9_$]", data) for data in inputs]
    original = tokens[0]
    edits = set()
    for side in tokens[1:]:
        matcher = SequenceMatcher(None, original, side)
        for tag, start, end, replacement_start, replacement_end in matcher.get_opcodes():
            if tag != "equal":
                edits.add((start, end, b"".join(side[replacement_start:replacement_end])))
    combined = []
    previous_end = 0
    previous_start = -1
    for start, end, replacement in sorted(edits):
        if start < previous_end or start == previous_start:
            return False
        combined.extend(original[previous_end:start])
        combined.append(replacement)
        previous_start, previous_end = start, end
    combined.extend(original[previous_end:])
    if git_hash_blob(b"".join(combined), len(final)) == final:
        return "disjoint_token_edits"
    return False


def git_hash_blob(content, oid_length):
    digest = hashlib.sha256() if oid_length == 64 else hashlib.sha1()
    digest.update(f"blob {len(content)}\0".encode("ascii"))
    digest.update(content)
    return digest.hexdigest()


def unmerged(repo):
    stages = defaultdict(dict)
    for record in git(repo, "ls-files", "--unmerged", "-z").split(b"\0"):
        if record:
            entry, path = record.split(b"\t", 1)
            mode, oid, stage = entry.decode("ascii").split()
            stages[os.fsdecode(path)][stage] = mode + ":" + oid
    return dict(stages)


def keyed(rows):
    if not isinstance(rows, list):
        if not isinstance(rows, dict):
            raise ValueError("expected an object keyed by path or array of path records")
        return rows
    result = {}
    for row in rows:
        if row["path"] in result:
            raise ValueError("duplicate path " + row["path"])
        result[row["path"]] = row
    return result


def read_json(path):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("duplicate JSON key " + key)
            result[key] = value
        return result
    return json.loads(Path(path).read_text(), object_pairs_hook=unique)


def exclusions(path):
    if not path:
        return {}
    source = read_json(path)
    if isinstance(source, dict):
        for key in ("exclusions", "excluded", "excluded_files"):
            if key in source:
                source = source[key]
                break
    rows = {}
    for name, item in keyed(source).items():
        item = {"reason": item} if isinstance(item, str) else item
        category = item.get("category", LICENSE)
        subtype = category if category in LICENSE_SUBTYPES else item.get("subtype")
        if category in LICENSE_SUBTYPES:
            category = LICENSE
        if category not in {LICENSE, SERVICE} or not item.get("reason", "").strip():
            raise ValueError("invalid exclusion for " + name)
        rows[name] = {"category": category, "reason": item["reason"]}
        if subtype:
            rows[name]["subtype"] = subtype
    return rows


def delta_kind(common, source, dest):
    if common == source:
        return "startupbot_only" if common != dest else "unchanged"
    if common == dest:
        return "upstream_only"
    return "equivalent_on_both" if source == dest else "overlapping"


def fingerprint(row):
    text = json.dumps(row, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(text.encode("ascii")).hexdigest()


def evidence_files(reviewed, final):
    evidence = reviewed.get("evidence")
    if not isinstance(evidence, list) or not evidence:
        return False
    return all(isinstance(item, str) and final.get(item.split("#", 1)[0], "").startswith("100")
               for item in evidence)


def restricted_objects(product, exclusions, raw, eligible, startup, final, dest, vendor, candidate):
    approved = {entry.split(":", 1)[1] for entry in eligible.values()}
    excluded_ids = {raw[path].split(":", 1)[1] for path in exclusions if path in raw}
    restricted = excluded_ids - approved
    result = []
    for path, entry in final.items():
        if entry.split(":", 1)[1] in restricted and entry != startup.get(path):
            result.append("new candidate path contains excluded content: " + path)
    history = git(product, "rev-list", "--objects", "--no-object-names", candidate,
                  "^" + dest, "^" + vendor).decode("ascii").splitlines()
    for oid in sorted(restricted.intersection(history)):
        result.append("excluded object introduced in candidate history: " + oid)
    return result


def inventory(args):
    product = args.repo
    original = args.upstream_repo
    base = commit(product, args.common)
    origin_base = commit(original, args.upstream_base or base)
    upstream = commit(original, args.upstream)
    dest = commit(product, args.baseline)
    vendor = commit(product, args.vendor) if args.vendor else None
    candidate = commit(product, args.candidate) if args.candidate else None
    if candidate and not vendor:
        raise ValueError("--candidate requires --vendor")

    common, raw, startup = tree(product, base), tree(original, upstream), tree(product, dest)
    raw_base = common if base == origin_base else tree(original, origin_base)
    eligible = tree(product, vendor) if vendor else {}
    final = tree(product, candidate) if candidate else {}
    excluded = exclusions(args.exclusions)
    decisions = keyed(read_json(args.decisions)) if args.decisions else {}
    problems = []
    rows = []
    moves = {"original": renames(original, origin_base, upstream),
             "destination": renames(product, base, dest)}
    if vendor:
        moves["eligible"] = renames(product, base, vendor)
    if candidate:
        moves["vendor_to_candidate"] = renames(product, vendor, candidate)
        moves["startupbot_to_candidate"] = renames(product, dest, candidate)
        problems.extend(restricted_objects(product, excluded, raw, eligible, startup, final,
                                           dest, vendor, candidate))
        for parent in (vendor, dest):
            if subprocess.run(["git", "-C", str(product), "merge-base", "--is-ancestor",
                               parent, candidate], check=False).returncode:
                problems.append("candidate is not a descendant of " + parent)

    origins = defaultdict(list)
    for change in moves.get("vendor_to_candidate", []):
        origins[change["from"]].append(change["to"])

    paths = set(raw) | set(raw_base) | set(startup) | set(common) | set(eligible) | set(final) | set(excluded) | set(decisions)
    for name in sorted(paths):
        c, u, b, v, f = (t.get(name) for t in (common, raw, startup, eligible, final))
        orig_delta = raw_base.get(name) != u
        kind = delta_kind(c, v if vendor else u, b)
        upstream_delta = orig_delta or (vendor and c != v)
        reviewed = decisions.get(name)
        exempt = excluded.get(name)
        if vendor and u != v and not exempt:
            problems.append("vendor/raw mismatch missing exclusion: " + name)
        if exempt and (u is None or (vendor and v is not None)):
            problems.append("declared exclusion must be present in original and absent in vendor: " + name)
        if not upstream_delta and not exempt and kind == "unchanged" and (not candidate or f == b):
            if reviewed:
                problems.append("unused decision: " + name)
            continue

        row = {"path": name, "kind": kind, "original_upstream_delta": orig_delta,
               "common": c, "original": u, "baseline": b}
        if raw_base is not common:
            row["original_base"] = raw_base.get(name)
        if vendor:
            row["vendor"] = v
        if candidate:
            row["candidate"] = f
            targets = set(origins[name])
            if reviewed and reviewed.get("target"):
                targets.add(reviewed["target"])
            if targets:
                row["relocation_evidence"] = {p: final.get(p) for p in sorted(targets)}
        signature = fingerprint(row)
        row["fingerprint"] = signature
        if exempt:
            row["exclusion"] = exempt
        if not candidate:
            row["category"] = exempt["category"] if exempt else "pending_candidate"
            rows.append(row)
            continue

        if exempt and (f is None or (f == b and f != u)):
            category = exempt["category"]
        elif exempt:
            category = REVIEW
            if f == u:
                problems.append("excluded original blob present in candidate at " + name)
        elif c is None and u is None and b is None and f is not None:
            category = "candidate_addition"
        elif not upstream_delta:
            category = "startupbot_preserved" if f == b else REVIEW
        elif kind == "equivalent_on_both" and f == v:
            category = EQUIVALENT
        elif kind == "upstream_only" and f == v:
            category = UNCHANGED
        elif kind == "overlapping" and not exempt and not origins[name] and (proof := matches_clean_merge(product, c, b, v, f)):
            category = UNCHANGED if f == v else ADAPTED
            row["source_evidence"] = {"method": proof, "result": "Exact blob and mode reproduced from the recorded common, baseline and vendor entries."}
        else:
            category = REVIEW
        if reviewed is not None:
            # An owned replacement at the original path still excludes the upstream work.
            # Require both the reviewed replacement and the immutable exclusion policy.
            allowed_exclusion = exempt and reviewed.get("category") == exempt["category"] and f != u and v is None
            preserved_local = (reviewed.get("category") == "startupbot_preserved" and kind == "startupbot_only"
                               and not upstream_delta and f is not None)
            if (reviewed.get("category") not in MANUAL and not (allowed_exclusion or preserved_local)) or reviewed.get("fingerprint") != signature:
                problems.append("invalid or stale decision: " + name)
            elif reviewed["category"] == UNCHANGED and (v != f or not upstream_delta):
                problems.append("unchanged decision has no matching eligible delta: " + name)
            elif not reviewed.get("reason", "").strip() or not evidence_files(reviewed, final):
                problems.append("missing decision rationale or evidence: " + name)
            elif reviewed.get("target") and not final.get(reviewed["target"]):
                problems.append("decision refers to missing candidate path: " + name)
            else:
                category = reviewed["category"]
                row["decision"] = reviewed
        row["category"] = category
        rows.append(row)
    counts = Counter(row["category"] for row in rows)
    if counts[REVIEW] or counts[BLOCKED]:
        problems.append("candidate has unresolved or confirmed blocked changes")
    stages = unmerged(product) if args.index else None
    if stages and candidate:
        problems.append("working index has unresolved stages")
    return {"schema_version": 1, "phase": "candidate" if candidate else "pre_merge",
            "refs": {"original_base": origin_base, "common": base, "upstream": upstream,
                     "destination": dest, "vendor": vendor, "candidate": candidate},
            "nodes_format": "git mode:object ID; null means absent",
            "counts": dict(sorted(counts.items())),
            "kind_counts": dict(sorted(Counter(row["kind"] for row in rows).items())),
            "upstream_delta_counts": dict(sorted(Counter(row["category"] for row in rows
                                                         if row["original_upstream_delta"]).items())),
            "issues": problems, "renames": moves, "rows": rows,
            **({"index_stages": stages} if args.index else {})}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("repo", "upstream-repo", "common", "upstream", "baseline", "output"):
        parser.add_argument("--" + option, required=True)
    parser.add_argument("--upstream-base", help="prior original revision for a later vendor update")
    parser.add_argument("--vendor", help="sanitized snapshot in product object database")
    parser.add_argument("--candidate", help="immutable integration revision in product repository")
    parser.add_argument("--exclusions", help="exact original paths omitted from vendor with reasons")
    parser.add_argument("--decisions", help="per-path category, fingerprint, reason and candidate evidence file list")
    parser.add_argument("--index", action="store_true", help="capture unmerged stages from this worktree")
    args = parser.parse_args()
    output = Path(args.output)
    result = inventory(args)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=output.parent, delete=False) as temp:
        json.dump(result, temp, ensure_ascii=True, separators=(",", ":"))
        temp.write("\n")
    os.replace(temp.name, output)
    print(json.dumps({key: result[key] for key in ("phase", "counts", "kind_counts")}))
    if result["issues"]:
        for issue in result["issues"][:15]:
            print(issue, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
