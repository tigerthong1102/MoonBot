import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

import inventory as audit
from bind_decisions import bind


class Fixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.repo = self.root / "product"
        self.raw = self.root / "original"
        self.repo.mkdir()
        self.run_git(self.repo, "init", "-q")
        self.write(self.repo, {
            "shared": "old\n", "old-name": "rename\n", "obsolete": "delete\n",
            "remove-on-both": "both\n", "executable": "executable\n",
        })
        self.common = self.save(self.repo, "common")
        self.run_git(self.root, "clone", "-q", str(self.repo), str(self.raw))
        self.write(self.raw, {"shared": "upstream\n", "new-tool": "tool\n", "old-name": None,
                              "new-name": "rename\n", "obsolete": None, "remove-on-both": None,
                              "enterprise/ee": "restricted payload\n"})
        (self.raw / "executable").chmod(0o755)
        self.upstream = self.save(self.raw, "upstream")
        self.write(self.repo, {"startup": "unique\n", "remove-on-both": None, "shared": "startup\n"})
        self.dest = self.save(self.repo, "destination")
        self.run_git(self.repo, "checkout", "-q", "--detach", self.common)
        self.write(self.repo, {"shared": "upstream\n", "new-tool": "tool\n",
                               "old-name": None, "new-name": "rename\n",
                               "obsolete": None, "remove-on-both": None})
        (self.repo / "executable").chmod(0o755)
        self.vendor = self.save(self.repo, "vendor")
        self.write(self.repo, {"startup": "unique\n", "shared": "combined\n", "acceptance.txt": "both dispatched\n"})
        self.candidate = self.merge_tree()
        self.policy = self.root / "exclusions.json"
        self.policy.write_text(json.dumps({"exclusions": [{"path": "enterprise/ee", "reason": "Restricted by its license"}]}))

    def run_git(self, repo, *args):
        return subprocess.check_output(["git", "-C", str(repo), "-c", "user.name=Fixture",
                                        "-c", "user.email=fixture@example.invalid", *args]).decode().strip()

    def write(self, repo, changes):
        for name, content in changes.items():
            path = repo / name
            if content is None:
                path.unlink()
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content)

    def save(self, repo, message):
        self.run_git(repo, "add", "-A")
        self.run_git(repo, "commit", "-qm", message)
        return self.run_git(repo, "rev-parse", "HEAD")

    def merge_tree(self, *other_parents):
        self.run_git(self.repo, "add", "-A")
        tree = self.run_git(self.repo, "write-tree")
        parents = ["-p", self.dest, "-p", self.vendor]
        for parent in other_parents:
            parents.extend(["-p", parent])
        return self.run_git(self.repo, "commit-tree", tree, *parents, "-m", "candidate")

    def report(self, **options):
        args = dict(repo=self.repo, upstream_repo=self.raw, upstream_base=None, common=self.common,
                    vendor=self.vendor, candidate=self.candidate, upstream=self.upstream,
                    baseline=self.dest, exclusions=self.policy, decisions=None, index=False)
        args.update(options)
        return audit.inventory(argparse.Namespace(**args))

    def rows(self, report):
        return {row["path"]: row for row in report["rows"]}

    def test_tracks_modes_renames_deletions_and_reviews_overlap(self):
        report = self.report()
        rows = self.rows(report)
        self.assertEqual(rows["obsolete"]["category"], audit.UNCHANGED)
        self.assertEqual(rows["old-name"]["category"], audit.UNCHANGED)
        self.assertEqual(rows["new-name"]["category"], audit.UNCHANGED)
        self.assertEqual(rows["remove-on-both"]["category"], audit.EQUIVALENT)
        self.assertEqual(rows["shared"]["category"], audit.REVIEW)
        self.assertEqual(rows["executable"]["category"], audit.UNCHANGED)
        self.assertNotEqual(rows["executable"]["vendor"], rows["executable"]["baseline"])
        self.assertEqual(rows["enterprise/ee"]["category"], audit.LICENSE)
        self.assertEqual(rows["startup"]["category"], "startupbot_preserved")
        self.assertIn({"from": "old-name", "to": "new-name", "score": 100}, report["renames"]["original"])
        self.assertTrue(report["issues"])

        decision = self.root / "decisions.json"
        decision.write_text(json.dumps({"shared": {
            "category": audit.ADAPTED, "fingerprint": rows["shared"]["fingerprint"],
            "reason": "Combine independent commands in the shared dispatcher",
            "evidence": ["acceptance.txt"]}}))
        self.assertEqual(self.report(decisions=decision)["issues"], [])
        self.write(self.repo, {"shared": "changed again\n"})
        self.assertIn("invalid or stale decision: shared",
                      self.report(decisions=decision, candidate=self.merge_tree())["issues"])

    def test_preserved_product_contract_is_scoped_to_product_only_changes(self):
        self.write(self.repo, {"startup": "adapted local dispatcher registration\n"})
        candidate = self.merge_tree()
        rows = self.rows(self.report(candidate=candidate))
        decision = self.root / "preserved.json"
        decision.write_text(json.dumps({name: {
            "category": "startupbot_preserved", "fingerprint": rows[name]["fingerprint"],
            "reason": "Preserve the local dispatcher contract", "evidence": ["acceptance.txt"],
        } for name in ["startup", "shared"]}))
        result = self.report(candidate=candidate, decisions=decision)
        self.assertEqual(self.rows(result)["startup"]["category"], "startupbot_preserved")
        self.assertIn("invalid or stale decision: shared", result["issues"])

    def test_relocated_target_requires_its_reviewed_bytes_and_mode(self):
        row = {
            "category": audit.ADAPTED,
            "reason": "Retain verified behavior at the new location",
            "evidence": ["acceptance.txt"],
            "candidate_sha256": hashlib.sha256((self.repo / "shared").read_bytes()).hexdigest(),
            "target": "new-name",
            "target_entry": audit.tree(self.repo, self.candidate)["new-name"],
        }
        document = self.root / "move.json"
        document.write_text(json.dumps({"shared": row}))
        self.assertFalse(bind(self.repo, self.report(), [document])[1])
        (self.repo / "new-name").chmod(0o755)
        changed = self.report(candidate=self.merge_tree())
        decisions, issues = bind(self.repo, changed, [document])
        self.assertNotIn("shared", decisions)
        self.assertTrue(any("stale relocation" in issue for issue in issues))

    def test_structural_proof_corroborates_but_cannot_override_semantic_reviews(self):
        report = self.report()
        row = self.rows(report)["shared"]
        evidence = dict(fingerprint=row["fingerprint"], evidence=["acceptance.txt"])
        def decisions(name, category):
            document = self.root / name
            document.write_text(json.dumps({"shared": dict(evidence, category=category, reason=name)}))
            return document
        stronger = decisions("review.json", audit.STRONGER)
        structural = decisions("structure.json", audit.ADAPTED)
        result, issues = bind(self.repo, report, [stronger], [structural])
        self.assertEqual(issues, [])
        self.assertEqual(result["shared"]["category"], audit.STRONGER)
        self.assertIn("structure.json", result["shared"]["reason"])
        conflict = decisions("disagree.json", audit.EQUIVALENT)
        self.assertTrue(bind(self.repo, report, [stronger, conflict], [structural])[1])
        blocked = decisions("blocked.json", audit.BLOCKED)
        self.assertTrue(bind(self.repo, report, [blocked], [structural])[1])

    def test_reproduces_a_clean_merge_and_rejects_dropped_changes(self):
        def blob(content):
            oid = subprocess.check_output(["git", "-C", str(self.repo), "hash-object", "-w", "--stdin"],
                                          input=content.encode()).decode().strip()
            return "100644:" + oid
        common = "first\nkeep\nmiddle\nkeep\nlast\n"
        base = blob(common)
        startup = blob(common.replace("first", "StartupBot"))
        vendor = blob(common.replace("last", "OSS feature"))
        combined = blob("StartupBot\nkeep\nmiddle\nkeep\nOSS feature\n")
        self.assertTrue(audit.matches_clean_merge(self.repo, base, startup, vendor, combined))
        self.assertFalse(audit.matches_clean_merge(self.repo, base, startup, vendor, startup))
        original = blob("allow(user, account, budget);\n")
        owner = blob("allow(owner, account, budget);\n")
        limits = blob("allow(user, account, reservedBudget);\n")
        both = blob("allow(owner, account, reservedBudget);\n")
        self.assertEqual(audit.matches_clean_merge(self.repo, original, owner, limits, both), "disjoint_token_edits")
        self.assertFalse(audit.matches_clean_merge(self.repo, original, owner, limits, limits))
        self.assertFalse(audit.matches_clean_merge(self.repo, base, startup, vendor, combined.replace("644", "755", 1)))

    def test_detects_dropped_customization_and_mode_loss(self):
        self.write(self.repo, {"startup": None, "new-tool": None})
        (self.repo / "executable").chmod(0o644)
        rows = self.rows(self.report(candidate=self.merge_tree()))
        for path in ("startup", "new-tool", "executable"):
            self.assertEqual(rows[path]["category"], audit.REVIEW)

    def test_excluded_content_under_other_name_and_in_removed_commit(self):
        self.write(self.repo, {"unexpected": (self.raw / "enterprise/ee").read_text()})
        bad = self.merge_tree()
        report = self.report(candidate=bad)
        self.assertIn("new candidate path contains excluded content: unexpected", report["issues"])
        self.write(self.repo, {"unexpected": None})
        report = self.report(candidate=self.merge_tree(bad))
        self.assertTrue(any(issue.startswith("excluded object introduced") for issue in report["issues"]))

    def test_unexplained_filter_or_wrong_ancestry_fails(self):
        self.assertIn("vendor/raw mismatch missing exclusion: enterprise/ee",
                      self.report(exclusions=None)["issues"])
        self.assertIn("candidate is not a descendant of " + self.vendor,
                      self.report(candidate=self.dest)["issues"])

    def test_premerge_is_an_inventory_only(self):
        report = self.report(candidate=None, vendor=None, exclusions=None)
        self.assertEqual(report["phase"], "pre_merge")
        self.assertEqual(set(report["counts"]), {"pending_candidate"})
        self.assertEqual(self.rows(report)["obsolete"]["original"], None)


if __name__ == "__main__":
    unittest.main()
