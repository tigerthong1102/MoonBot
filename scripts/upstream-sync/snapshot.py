"""Predict the exact vendor object IDs for independent policy review. Never write Git objects."""
import argparse
from hashlib import sha1, sha256
import json
from pathlib import Path
import re
import subprocess


def label_for(plan, release):
    pin = plan["upstream_sha"]
    if not re.fullmatch(r"[a-f0-9]{40}", pin):
        raise ValueError("A full immutable source commit is required")
    if "upstream_branch" in plan:
        if plan["upstream_branch"] != "main" or release != "main-" + pin:
            raise ValueError("Main snapshots require main- followed by the exact source commit")
    elif not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", release):
        raise ValueError("Unexpected release tag")
    return release


def object_id(kind, content):
    return sha1(kind + b" " + str(len(content)).encode() + b"\0" + content).hexdigest()


def tree_id(files):
    root = {}
    for path, (mode, oid) in files.items():
        node = root
        *dirs, name = path.encode().split(b"/")
        for part in dirs:
            node = node.setdefault(part + b"/", {})
        node[name] = (mode, oid)

    def encode(node):
        data = bytearray()
        for name, value in sorted(node.items()):
            mode, oid = ("40000", encode(value)) if isinstance(value, dict) else value
            data.extend(mode.encode() + b" " + name.rstrip(b"/") + b"\0" + bytes.fromhex(oid))
        return object_id(b"tree", bytes(data))

    return encode(root)


def metadata(raw, parent, release, filtered, epoch):
    plan = json.loads(raw)
    label_for(plan, release)
    if not re.fullmatch(r"[a-f0-9]{40}", parent):
        raise ValueError("Use the full parent ID")
    digest = sha256(raw).hexdigest()
    identity = f"StartupBot OSS vendor import <vendor@startupbot.invalid> {int(epoch)} +0000"
    message = (f"Vendor OpenMausBot OSS {release}\n\nUpstream: {plan['upstream_sha']}\n"
               f"Source-tree: {plan['upstream_tree']}\nExclusion-policy-sha256: {digest}\n")
    body = (f"tree {filtered}\nparent {parent}\nauthor {identity}\ncommitter {identity}\n\n" + message).encode()
    return dict(plan=sha256(json.dumps(plan, sort_keys=True).encode()).hexdigest(),
                policy_sha256=digest, vendor=object_id(b"commit", body), vendor_tree=filtered)


def predict(source, raw, parent, release):
    def git(*args):
        return subprocess.check_output(["git", "--no-replace-objects", "-C", source, *args])

    if git("rev-parse", "--is-bare-repository").strip() != b"true":
        raise ValueError("Inspect a separate bare source store")
    plan = json.loads(raw)
    label_for(plan, release)
    pin = plan["upstream_sha"]
    if git("cat-file", "-t", pin).strip() != b"commit":
        raise ValueError("Expected a source commit")
    files = {}
    for record in git("ls-tree", "-rz", "--full-tree", pin).split(b"\0"):
        if record:
            meta, path = record.split(b"\t", 1)
            mode, kind, oid = meta.decode().split()
            if kind != "blob":
                raise ValueError("Unexpected object type")
            files[path.decode()] = (mode, oid)
    tree = git("rev-parse", pin + "^{tree}").decode().strip()
    if tree != plan["upstream_tree"] or tree != tree_id(files):
        raise ValueError("Source tree mismatch")
    for row in plan["exclusions"]:
        entry = files.pop(row["path"], None)
        if not entry or entry[1] != row["blob"] or not row["reason"].strip():
            raise ValueError("Stale or duplicate exclusion " + row["path"])
    epoch = git("show", "-s", "--format=%ct", pin).strip()
    return metadata(raw, parent, release, tree_id(files), epoch)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--parent", required=True)
    parser.add_argument("--release", required=True)
    args = parser.parse_args()
    print(json.dumps(predict(args.source, args.plan.read_bytes(), args.parent, args.release), indent=2))
