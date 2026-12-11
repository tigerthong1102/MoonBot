#!/usr/bin/env python3
"""Verify clean and upgraded D1 SQL schemas locally using disposable SQLite databases."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile

ROOTS = (
    "cloudflare/composio-broker/migrations",
    "cloudflare/control-plane/migrations",
    "cloudflare/control-plane/inbox/migrations",
)


def git(*args):
    return subprocess.check_output(["git", *args])


def migrations(ref, root):
    if ref:
        paths = git("ls-tree", "-rz", "--name-only", ref, "--", root).decode().split("\0")
        rows = [(Path(p).name, git("show", f"{ref}:{p}").decode()) for p in paths if p.endswith(".sql")]
    else:
        rows = [(p.name, p.read_text()) for p in Path(root).glob("*.sql")]
    ids = [p.split("_")[0] for p, _ in rows]
    if not rows or len(ids) != len(set(ids)) or not all(len(i) == 4 and i.isdigit() for i in ids):
        raise ValueError(f"{root} has missing migrations or ambiguous migration numbers: {ids}")
    return sorted(rows)


def apply(db, items):
    for name, sql in items:
        try:
            db.executescript(sql)
        except sqlite3.Error as exc:
            raise RuntimeError(f"{name}: {exc}") from exc
    if list(db.execute("PRAGMA foreign_key_check")):
        raise ValueError("Foreign key violations")


def schema(db):
    return list(db.execute("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"))


def data(db):
    rows = {}
    for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"):
        escaped = name.replace('"', '""')
        rows[name] = sorted(repr(row) for row in db.execute(f'SELECT * FROM "{escaped}"'))
    return rows


def seed_receiver(db):
    db.execute("""INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt)
                  VALUES ('owner','Fixture','owner@example.invalid',1,1,1)""")
    db.execute("""INSERT INTO session(id,expiresAt,token,createdAt,updatedAt,userId)
                  VALUES ('session',900,'fixture-only',1,1,'owner')""")
    db.execute("""INSERT INTO installations(id,owner_user_id,client_instance_id,display_name,platform,created_at,updated_at)
                  VALUES ('desktop','owner','client','Fixture','darwin',1,1)""")
    db.execute("""INSERT INTO mobile_draft_receivers
                  (installation,listener,public_key,credential,expires,account_session,grant_expires)
                  VALUES ('desktop','listener','test-key','fixture',900,'session',900)""")
    db.commit()


def check(root, baseline, candidate, tmp):
    old, new = migrations(baseline, root), migrations(candidate, root)
    if old != new[:len(old)]:
        raise ValueError(f"{root} modifies or reorders a deployed migration")
    def connect(name):
        db = sqlite3.connect(tmp / name)
        db.execute("PRAGMA foreign_keys=ON")
        return db
    with connect("upgrade") as upgrade, connect("clean") as clean, connect("backup") as backup:
        apply(upgrade, old)
        if root == "cloudflare/control-plane/migrations":
            seed_receiver(upgrade)
        original = data(upgrade)
        upgrade.backup(backup)
        if data(backup) != original or schema(backup) != schema(upgrade):
            raise ValueError("Baseline backup readback mismatch")
        apply(upgrade, new[len(old):])
        apply(clean, new)
        if schema(upgrade) != schema(clean):
            raise ValueError("Upgraded and clean schemas differ")
        after = data(upgrade)
        if any(after.get(name) != rows for name, rows in original.items()):
            raise ValueError("Existing table data changed during upgrade")
        if root == "cloudflare/control-plane/migrations":
            upgrade.execute("DELETE FROM session WHERE id='session'")
            if upgrade.execute("SELECT COUNT(*) FROM mobile_draft_receivers").fetchone() != (0,):
                raise ValueError("Revoked session retained desktop receiver")
        return dict(root=root, baseline_count=len(old), added=[name for name, _ in new[len(old):]],
                    schema_sha256=hashlib.sha256(json.dumps(schema(clean)).encode()).hexdigest())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", required=True)
    parser.add_argument("--candidate", help="Read candidate tree; default is this worktree")
    args = parser.parse_args()
    results = []
    for root in ROOTS:
        with tempfile.TemporaryDirectory() as tmp:
            results.append(check(root, args.baseline, args.candidate, Path(tmp)))
    print(json.dumps(dict(sqlite=sqlite3.sqlite_version, baseline=args.baseline, candidate=args.candidate,
                          fixture="local SQLite", databases=results), indent=2))


if __name__ == "__main__":
    main()
