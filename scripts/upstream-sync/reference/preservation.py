#!/usr/bin/env python3
"""Run StartupBot's preservation matrix on a committed tree and isolated homes."""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    repo = Path(__file__).resolve().parents[3]
    sha = subprocess.check_output([
        "git", "-C", repo, "rev-parse", "--verify", "--end-of-options", args.candidate + "^{commit}",
    ], text=True).strip()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        parser.error("use an empty output directory for this run")
    report = {"candidate": sha, "groups": {}}
    with tempfile.TemporaryDirectory(prefix="startupbot-preservation-") as tmp:
        root = Path(tmp) / "src"
        root.mkdir()
        archive = Path(tmp) / "product.tar"
        subprocess.run(["git", "-C", repo, "archive", "-o", archive, sha], check=True)
        subprocess.run(["tar", "-xf", archive, "-C", root], check=True)
        archive.unlink()
        spec = root / "docs/upstream-sync/v0.1.201/reference/feature-preservation.json"
        groups = json.loads(spec.read_text())["groups"]
        groups["bilingual-http"] = {
            "cwd": ".",
            "command": "node_modules/.bin/vitest run --maxWorkers=1 scripts/upstream-sync/reference/tests/twin-lessons.test.mjs",
        }
        for cwd in {group["cwd"] for group in groups.values()}:
            deps = repo / cwd / "node_modules"
            if not deps.is_dir():
                parser.error(f"install frozen dependencies first: {deps}")
            (root / cwd / "node_modules").symlink_to(deps, target_is_directory=True)
        for name, group in groups.items():
            home = Path(tmp) / name
            home.mkdir()
            env = {k: os.environ[k] for k in ("PATH", "TMPDIR", "LANG", "LC_ALL", "SystemRoot") if k in os.environ}
            env.update(HOME=str(home), USERPROFILE=str(home), OMB_DATA_DIR=str(home / "data"),
                       CI="1", CLOUDFLARE_SEND_METRICS="false")
            command = shlex.split(group["command"])
            vitest = Path(command[0]).name == "vitest"
            result_file = output / (name + ".json")
            if vitest:
                command.extend(["--reporter=json", "--outputFile", str(result_file)])
            log = output / (name + ".log")
            with log.open("w") as stream:
                result = subprocess.run(command, cwd=root / group["cwd"], env=env, stdout=stream, stderr=subprocess.STDOUT)
            counts = {"exit": result.returncode}
            if vitest and result_file.exists():
                suite = json.loads(result_file.read_text())
                counts.update({k: v for k, v in suite.items() if k.startswith("num") and k.endswith("Tests")})
            elif not vitest:
                for metric, value in re.findall(r"^[ℹ#] (tests|pass|fail|skipped) (\d+)$", log.read_text(), re.M):
                    counts[metric] = int(value)
            report["groups"][name] = counts
            (output / "summary.json").write_text(json.dumps(report, indent=2) + "\n")
            print(name, counts, flush=True)
    return any(row["exit"] for row in report["groups"].values())


if __name__ == "__main__":
    raise SystemExit(main())
