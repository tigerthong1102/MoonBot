#!/usr/bin/env python3
"""Build a single-parent vendor commit from an audited tree in a separate Git store."""
import argparse
from contextlib import redirect_stdout
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import sys

from snapshot import label_for, metadata


def git(repo, *args, data=None, env=None):
    return subprocess.run(
        ["git", "-C", repo, *args], check=True, input=data,
        stdout=subprocess.PIPE, env=env,
    ).stdout


def lines(repo, *args):
    return git(repo, *args).decode().strip()


def entries(repo, tree):
    rows = {}
    for line in git(repo, "ls-tree", "-rz", "--full-tree", tree).split(b"\0"):
        if line:
            meta, path = line.split(b"\t", 1)
            mode, kind, oid = meta.decode().split()
            rows[path.decode()] = (mode, kind, oid)
    return rows


def require(value, message):
    if not value:
        raise ValueError(message)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--product", type=Path, required=True)
    parser.add_argument("--policy", type=Path, required=True)
    parser.add_argument("--parent", required=True, help="Initial common ancestor or previous vendor commit")
    parser.add_argument("--baseline", required=True, help="Frozen product commit")
    parser.add_argument("--release", required=True)
    parser.add_argument("--ref", default="refs/heads/vendor/openmausbot-oss")
    args = parser.parse_args()
    src, dst = args.source.resolve(), args.product.resolve()
    require(lines(src, "rev-parse", "--path-format=absolute", "--git-common-dir") !=
            lines(dst, "rev-parse", "--path-format=absolute", "--git-common-dir"),
            "Use a separate source Git object store")
    policy_bytes = args.policy.read_bytes()
    policy = json.loads(policy_bytes)
    pin, tree = policy["upstream_sha"], policy["upstream_tree"]
    for oid in (pin, tree, args.parent, args.baseline):
        require(re.fullmatch("[a-f0-9]{40}", oid), "Use full immutable Git IDs")
    label_for(policy, args.release)
    require(lines(src, "rev-parse", "--is-bare-repository") == "true", "Use a bare source store")
    require(lines(src, "cat-file", "-t", pin) == "commit", "Expected a source commit")
    require(args.ref.startswith("refs/heads/vendor/"), "Only a local vendor ref can be updated")
    git(dst, "check-ref-format", args.ref)
    git(dst, "merge-base", "--is-ancestor", args.parent, args.baseline)
    require(lines(src, "rev-parse", pin + "^{tree}") == tree, "Policy targets different source tree")
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "compliance"))
    from guard import Guard, enforce
    gate = Guard()
    require(args.parent == gate.policy["previousVendor"], "Unapproved vendor parent")
    manifest = f"scripts/upstream-sync/policy/{args.release}.json"
    require(git(dst, "cat-file", "blob", f"{args.baseline}:{manifest}") == policy_bytes,
            "Exclusion manifest differs from the frozen destination")
    with redirect_stdout(sys.stderr):
        enforce(gate.presync(src, policy))
    expected = gate.policy["imports"][pin]["vendor"]
    epoch = lines(src, "show", "-s", "--format=%ct", pin)
    before = entries(src, pin)
    allowed = dict(before)
    removed = set()
    for row in policy["exclusions"]:
        path = row["path"]
        require(row["reason"].strip(), "Missing exclusion reason for " + path)
        require(path in allowed and row["blob"] == allowed[path][2], "Stale/duplicate exclusion " + path)
        removed.add(path)
        del allowed[path]
    require(allowed and "LICENSE" in allowed and "NOTICE" in allowed, "Missing OSS notices")
    require(all(p.split("/")[0].casefold() != "enterprise" for p in allowed), "Enterprise path survived")
    enterprise_blobs = {value[2] for key, value in before.items() if key.startswith("enterprise/")}
    require(not any(v[2] in enterprise_blobs for v in allowed.values()), "Enterprise blob alias survived")
    require(all(item[1] == "blob" for item in allowed.values()), "Unreviewed submodule")
    with tempfile.TemporaryDirectory() as tmp:
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(tmp) / "index"), GIT_WORK_TREE=tmp,
                   GIT_DIR=lines(src, "rev-parse", "--absolute-git-dir"))
        git(src, "read-tree", pin, env=env)
        removals = b"".join(os.fsencode(p) + b"\0" for p in sorted(removed))
        git(src, "update-index", "--force-remove", "-z", "--stdin", data=removals, env=env)
        filtered = git(src, "write-tree", env=env).decode().strip()
        require(entries(src, filtered) == allowed, "Filtered tree differs from policy")
        predicted = metadata(policy_bytes, args.parent, args.release, filtered, epoch)
        require(predicted["vendor"] == expected, "Filtered commit differs from reviewed snapshot")
        # Pack only objects reachable from the filtered tree. Never fetch a raw commit into product.
        pack = Path(tmp) / "filtered.pack"
        with pack.open("wb") as out:
            subprocess.run(["git", "-C", src, "pack-objects", "--stdout", "--revs"],
                           input=(filtered + "\n").encode(), stdout=out, check=True)
        with pack.open("rb") as inp:
            subprocess.run(["git", "-C", dst, "index-pack", "--stdin", "--strict"],
                           stdin=inp, stdout=subprocess.DEVNULL, check=True)
    require(entries(dst, filtered) == allowed, "Transferred tree failed verification")
    timestamp = epoch + " +0000"
    identity = dict(os.environ)
    for role in ("AUTHOR", "COMMITTER"):
        identity["GIT_" + role + "_DATE"] = timestamp
        identity["GIT_" + role + "_NAME"] = "StartupBot OSS vendor import"
        identity["GIT_" + role + "_EMAIL"] = "vendor@startupbot.invalid"
    digest = hashlib.sha256(policy_bytes).hexdigest()
    message = (f"Vendor OpenMausBot OSS {args.release}\n\nUpstream: {pin}\n"
               f"Source-tree: {tree}\nExclusion-policy-sha256: {digest}\n").encode()
    commit = git(dst, "commit-tree", filtered, "-p", args.parent, data=message, env=identity).decode().strip()
    require(commit == expected, "Unexpected vendor identity or metadata")
    lookup = subprocess.run(["git", "-C", dst, "show-ref", "--verify", "--quiet", args.ref])
    require(lookup.returncode in (0, 1), "Cannot read local vendor ref")
    old = lines(dst, "rev-parse", args.ref) if lookup.returncode == 0 else "0" * 40
    require(old in (args.parent, commit, "0" * 40), "Ref points to a different snapshot")
    git(dst, "update-ref", args.ref, commit, old)
    print(json.dumps(dict(upstream_repository=gate.policy["repository"], previous_upstream_sha=gate.policy["previousOriginal"],
                          exclusion_manifest=manifest, upstream_sha=pin, upstream_tree=tree,
                          vendor_sha=commit, vendor_tree=filtered,
                          vendor_parent=args.parent, destination_baseline=args.baseline, release=args.release,
                          included_paths=len(allowed), excluded_paths=len(removed), policy_sha256=digest), indent=2))


if __name__ == "__main__":
    main()
