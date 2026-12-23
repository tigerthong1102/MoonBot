import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

from snapshot import label_for, metadata, predict, tree_id

ROOT = Path(__file__).resolve().parents[2]


class SnapshotReview(unittest.TestCase):
    def test_last_integrated_snapshot_is_reproducible(self):
        policy = ROOT / "scripts/upstream-sync/policy/v0.1.201.json"
        ids = metadata(policy.read_bytes(), "676c29f63c400f79184ca131b00aad666eccf9cd", "v0.1.201",
                       "f986294f0a52477de24147bfe1fb4998c40658dc", 1796903195)
        self.assertEqual(ids["vendor"], "52116a9baf08ea860f2a21fe0293842a27e608f8")

    def test_main_label_cannot_float_or_masquerade_as_a_release(self):
        pin = "7" * 40
        plan = dict(upstream_sha=pin, upstream_branch="main")
        label = "main-" + pin
        self.assertEqual(label_for(plan, label), label)
        for bad in ["main", label[:13], "main-" + "6" * 40, "v0.1.215", label + "\n"]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                label_for(plan, bad)
        for bad in [{"upstream_sha": pin}, dict(plan, upstream_branch="feature")]:
            with self.assertRaises(ValueError):
                label_for(bad, label)

    def test_read_only_prediction_matches_git_and_binds_exact_plan_bytes(self):
        with TemporaryDirectory() as tmp:
            def git(*args, data=None):
                return subprocess.check_output(["git", "-C", tmp, *args], input=data).strip().decode()

            git("init", "--quiet", "--bare")
            oid = git("hash-object", "-w", "--stdin", data=b"fixture")
            sub = git("mktree", data=f"100755 blob {oid}\tchild\n".encode())
            tree = git("mktree", data=(f"040000 tree {sub}\titem\n100644 blob {oid}\titem.c\n"
                                      f"100644 blob {oid}\titem2\n").encode())
            files = {"item/child": ("100755", oid), "item.c": ("100644", oid), "item2": ("100644", oid)}
            self.assertEqual(tree_id(files), tree)
            pin = git("-c", "user.name=Review", "-c", "user.email=review@example.invalid",
                      "commit-tree", tree, "-m", "fixture")
            omitted = dict(path="item/child", blob=oid, reason="fixture")
            plan = dict(upstream_sha=pin, upstream_tree=tree, upstream_branch="main", exclusions=[omitted])
            label = "main-" + pin
            filtered = git("mktree", data=f"100644 blob {oid}\titem.c\n100644 blob {oid}\titem2\n".encode())
            before = git("count-objects", "-v")
            raw = json.dumps(plan).encode()
            result = predict(tmp, raw, pin, label)
            self.assertEqual(git("count-objects", "-v"), before)
            self.assertEqual(result["vendor_tree"], filtered)
            for other in [predict(tmp, raw + b"\n", pin, label), predict(tmp, raw, "9" * 40, label)]:
                self.assertEqual(result["plan"], other["plan"])
                self.assertNotEqual(result["vendor"], other["vendor"])
            for rows in [[omitted, omitted], [dict(omitted, blob="0" * 40)], [dict(omitted, reason=" ")]]:
                with self.assertRaises(ValueError):
                    predict(tmp, json.dumps(dict(plan, exclusions=rows)).encode(), pin, label)
            with self.assertRaises(ValueError):
                predict(tmp, json.dumps(dict(plan, upstream_tree=filtered)).encode(), pin, label)

    def test_review_artifacts_are_bound_to_the_proposed_import(self):
        from hashlib import sha256
        policy = json.loads((ROOT / "compliance/policy.json").read_bytes())
        for pin, record in policy["imports"].items():
            folder = ROOT / "docs/upstream-sync" / ("main-" + pin)
            plan = ROOT / "scripts/upstream-sync/policy" / ("main-" + pin + ".json")
            if record.get("branch") != "main":
                continue
            with self.subTest(pin=pin):
                ids = json.loads((folder / "selection.json").read_bytes())
                content = plan.read_bytes()
                doc = json.loads(content)
                self.assertEqual(pin, ids["upstream"])
                self.assertEqual(pin, doc["upstream_sha"])
                self.assertEqual("main", doc["upstream_branch"])
                self.assertEqual(ids["tree"], doc["upstream_tree"])
                self.assertEqual(len(doc["exclusions"]), ids["proposed"]["excluded"])
                self.assertEqual(ids["proposed"]["vendor"], record["vendor"])
                self.assertEqual(ids["proposed"]["plan"], record["plan"])
                self.assertEqual(sha256(json.dumps(doc, sort_keys=True).encode()).hexdigest(), record["plan"])
                self.assertEqual(sha256(content).hexdigest(), ids["proposed"]["policy_sha256"])
                self.assertEqual(sha256((folder / "inventory.tsv").read_bytes()).hexdigest(), ids["inventorySha256"])
                self.assertEqual(sha256((folder / "archives.json").read_bytes()).hexdigest(), ids["archiveReviewSha256"])
                self.assertTrue((ROOT / record["evidence"]).is_file())
