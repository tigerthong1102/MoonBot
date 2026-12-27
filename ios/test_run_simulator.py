import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from run_simulator import APP, UI, execute, partition, verify


def catalog(ui_count):
    names = [f"{APP}/Billing/testTotal()", f"{UI}/Layout/testWelcomeAndEmailAtLargeType()"]
    names.extend(f"{UI}/NewSuite/testNew{i}()" for i in range(ui_count - 1))
    return {"errors": [], "values": [{"enabledTests": [{"identifier": name} for name in names],
                                       "disabledTests": []}]}


def report(cases, outcome="Passed"):
    bundles = []
    for case in cases:
        bundle, identifier = case.split("/", 1)
        row = {"name": identifier, "nodeType": "Test Case", "result": outcome, "nodeIdentifier": identifier}
        bundles.append({"name": bundle, "children": [{"children": [row]}]})
    return {"testNodes": [{"children": bundles}]}


class SimulatorTest(unittest.TestCase):
    def test_longest_first_with_new_cases_and_at_most_five_runners(self):
        for size, count in [(12, 3), (29, 4), (46, 5), (200, 5)]:
            data = catalog(size)
            groups = partition(data)
            self.assertEqual(len(groups), count)
            self.assertTrue(all(groups))
            rows = data["values"][0]["enabledTests"]
            self.assertCountEqual(sum(groups, []), [row["identifier"] for row in rows])
            rows.reverse()
            self.assertEqual(groups, partition(data))
        groups = partition(catalog(40))
        self.assertIn("testWelcomeAndEmailAtLargeType", groups[0][0])
        self.assertLess(len(groups[0]), min(map(len, groups[1:])))

    def test_incomplete_discovery_is_rejected(self):
        for change in ("errors", "disabled", "missing", "duplicate", "multiple"):
            data = catalog(3)
            plan = data["values"][0]
            if change == "errors":
                data["errors"].append("discovery failed")
            elif change == "disabled":
                plan["disabledTests"].append(plan["enabledTests"].pop())
            elif change == "missing":
                plan["enabledTests"].pop(0)
            elif change == "duplicate":
                plan["enabledTests"].append(plan["enabledTests"][0])
            else:
                data["values"].append(plan)
            with self.assertRaises(ValueError, msg=change):
                partition(data)

    def test_actual_names_must_match_once_and_pass(self):
        a, b = [v["identifier"] for v in catalog(1)["values"][0]["enabledTests"]]
        verify([a, b], report([b, a]))
        for actual in [report([]), report([a]), report([a, a]), report([a, b, b]),
                       report([a, b], "Skipped"), report([a, b], "Failed")]:
            with self.assertRaises(ValueError):
                verify([a, b], actual)

    @patch("run_simulator.subprocess.check_output")
    @patch("run_simulator.subprocess.run")
    def test_one_portable_build_and_one_attempt_per_group(self, run, read):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            products = root / "Products"
            products.mkdir()
            spec = products / "app.xctestrun"
            spec.touch()
            (root / "catalog.json").write_text(json.dumps(catalog(46)))
            output = root / "output"
            with patch.dict(os.environ, GITHUB_OUTPUT=str(output)):
                execute("plan", root, "first")
            self.assertEqual(output.read_text(), "shards=[1, 2, 3, 4, 5]\n")
            self.assertIn("-enumerate-tests", run.call_args.args[0])
            groups = json.loads((root / "plan.json").read_text())
            for i, group in enumerate(groups, 1):
                read.return_value = json.dumps(report(group))
                run.reset_mock()
                execute("test", root, "other", str(i))
                run.assert_called_once_with([
                    "xcodebuild", "test-without-building", "-xctestrun", str(spec),
                    "-destination", "platform=iOS Simulator,id=other", "-parallel-testing-enabled", "NO",
                    "-resultBundlePath", str(root / "StartupBot.xcresult"),
                    *["-only-testing:" + case.removesuffix("()") for case in group],
                ], check=True)
            run.reset_mock()
            for shard in ["0", "6"]:
                with self.assertRaises(ValueError):
                    execute("test", root, "other", shard)
            run.assert_not_called()
            run.side_effect = subprocess.CalledProcessError(65, "xcodebuild")
            with self.assertRaises(subprocess.CalledProcessError):
                execute("test", root, "other", "1")
            run.assert_called_once()
