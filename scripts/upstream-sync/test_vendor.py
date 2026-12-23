import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from snapshot import predict


ROOT = Path(__file__).resolve().parents[2]


class VendorReceipt(unittest.TestCase):
    def test_cli_emits_one_reusable_manifest_and_no_receipt_on_rejection(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            product, source = root / "product", root / "source.git"

            def git(repo, *args):
                return subprocess.check_output([
                    "git", "-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                    "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", *args,
                ]).decode().strip()

            git(root, "init", "-q", str(product))
            for name in ("LICENSE", "NOTICE", "LICENSING.md"):
                (product / name).write_bytes(b"fixture")
            git(product, "add", ".")
            git(product, "commit", "-qm", "prior original")
            previous = git(product, "rev-parse", "HEAD")
            git(root, "clone", "-q", "--bare", str(product), str(source))
            tree = git(source, "rev-parse", "HEAD^{tree}")
            pin = git(source, "commit-tree", tree, "-p", previous, "-m", "next original")
            parent = git(product, "commit-tree", tree, "-p", previous, "-m", "prior vendor")
            git(product, "checkout", "--detach", "-q", parent)
            label = "main-" + pin
            relative = "scripts/upstream-sync/policy/" + label + ".json"
            plan = product / relative
            plan.parent.mkdir(parents=True)
            plan.write_bytes(json.dumps(dict(upstream_sha=pin, upstream_tree=tree,
                                             upstream_branch="main", exclusions=[])).encode())
            ids = predict(source, plan.read_bytes(), parent, label)
            shutil.copytree(ROOT / "compliance", product / "compliance")
            policy = product / "compliance/policy.json"
            settings = json.loads(policy.read_bytes())
            shutil.copy(ROOT / settings["exclusions"], product / settings["exclusions"])
            settings.update(audited=pin, previousOriginal=previous, previousVendor=parent,
                            upstreamDocuments={}, imports={pin: dict(**ids, evidence="fixture", reviews={})})
            policy.write_text(json.dumps(settings))
            for name in ("vendor.py", "snapshot.py"):
                shutil.copy(Path(__file__).with_name(name), plan.parent.parent / name)
            git(product, "add", ".")
            git(product, "commit", "-qm", "reviewed fixture")
            baseline = git(product, "rev-parse", "HEAD")
            command = [sys.executable, "-B", str(plan.parent.parent / "vendor.py"), "--source", str(source),
                       "--product", str(product), "--parent", parent, "--baseline", baseline,
                       "--release", label, "--policy", str(plan)]
            result = subprocess.run(command, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            receipt = json.loads(result.stdout)
            self.assertEqual(receipt["previous_upstream_sha"], previous)
            self.assertEqual(receipt["vendor_parent"], parent)
            self.assertEqual(receipt["vendor_sha"], ids["vendor"])
            self.assertEqual(receipt["exclusion_manifest"], relative)
            self.assertEqual(receipt["upstream_repository"], settings["repository"])
            self.assertEqual(json.loads(git(product, "show", baseline + ":" + receipt["exclusion_manifest"])),
                             json.loads(plan.read_bytes()))
            plan.write_bytes(plan.read_bytes() + b"\n")
            rejected = subprocess.run(command, capture_output=True)
            self.assertNotEqual(rejected.returncode, 0)
            self.assertEqual(rejected.stdout, b"")
            self.assertEqual(git(product, "rev-parse", "vendor/openmausbot-oss"), ids["vendor"])
