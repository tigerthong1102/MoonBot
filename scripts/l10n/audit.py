"""Offline inventory, incremental extraction and independent acceptance checks."""
import argparse
import collections
import json
import re
import subprocess
import sys

from chinese_names import check as check_chinese_names
from resources import (DATA, DESKTOP, ROOT, ANDROID, IOS, ET, catalogs, digest, findings,
                       ios_units, read, registry, sensitive, VARS, foreign_scripts)

MODEL = "gpt-6.3-astra"
PROFILES = ROOT / "docs/localization/profiles"
STAGES = ("research", "glossary", "independent", "sensitive", "semantic", "adjudication",
          "rendered", "final", "desktop", "ios", "android", "offline", "performance", "direction")
HARD = {"empty", "variables", "format", "corrupt", "upstream", "mixedScript"}


def gate(rows):
    check_chinese_names()
    enabled = [r for r in rows.values() if r["shipping"]]
    identifiers = [name for row in rows.values() for name in [row["id"], *row["aliases"]]]
    if len(rows) != 69 or len(identifiers) != len(set(identifiers)):
        raise ValueError("Incomplete registry or conflicting identifiers")
    for field in ("tag", "ios", "android", "folder"):
        if len(set(row[field] for row in rows.values())) != len(rows):
            raise ValueError("Duplicate " + field)
    for code, row in rows.items():
        if (not re.fullmatch(r"[a-z]{2,3}(?:-[a-z0-9]+)*", code) or not row["native"].strip()
                or row["dir"] not in ("ltr", "rtl") or not re.fullmatch(r"values[-+a-zA-Z0-9]*", row["folder"])):
            raise ValueError("Invalid locale " + code)
        if not (PROFILES / (code + ".md")).is_file():
            raise ValueError("Missing locale profile " + code)
    names = read(ROOT / "shared/app-language-names.json")
    if list(names.items()) != [(r["id"], r["native"]) for r in enabled]:
        raise ValueError("Language names differ from the shipping registry")
    files = {p.stem for p in DESKTOP.glob("*.json") if p.stem != "source-hashes"}
    if set(names) != files:
        raise ValueError("Pack registration differs " + str(files ^ set(names)))
    android = [x.attrib["{http://schemas.android.com/apk/res/android}name"]
               for x in ET.parse(ANDROID / "main/res/xml/locales_config.xml").getroot()]
    if android != [r["android"] for r in enabled]:
        raise ValueError("Android locale registration differs")
    swift = (IOS / "App/AppLanguage.swift").read_text(encoding="utf-8")
    swift_codes = re.findall(r'^    case \w+ = "([^"]+)"', swift, re.M)
    if swift_codes != [r["ios"] for r in enabled]:
        raise ValueError("iOS language registration differs")


def source_delta(old, source):
    added, removed = source.keys() - old.keys(), old.keys() - source.keys()
    changed = {k for k in old.keys() & source.keys() if source[k] != old[k]}
    arguments = {k for k in changed if sorted(VARS.findall(old[k])) != sorted(VARS.findall(source[k]))}
    return dict(added=sorted(added), removed=sorted(removed), changed=sorted(changed), arguments=sorted(arguments))


def candidate_units(source, current, hashes, lang, surface, issues, script):
    for key, value in source.items():
        target = current.get(key)
        flags = []
        if target is None:
            flags.append("missing")
        else:
            flags = findings(surface, value, target)
            if flags != ["empty"] and foreign_scripts(script, value, target):
                flags.append("mixedScript")
            if lang == "en":
                flags = [f for f in flags if f != "unchanged"]
            if surface == "desktop" and lang != "en":
                if key not in hashes:
                    flags.append("untracked")
                elif digest(value) != hashes[key]:
                    flags.append("stale")
        if flags:
            issues.update(flags)
        yield key, target, flags


def evidence(code, source, current):
    path = DATA / "acceptance" / (code + ".json")
    status = read(path) if path.is_file() else {}
    profile = PROFILES / (code + ".md")
    result = {stage: False for stage in STAGES}
    if (status and profile.exists() and status.get("source") == source
            and status.get("translation") == current and status.get("model") == MODEL
            and status.get("profile") == digest(profile.read_text(encoding="utf-8"))):
        for stage in STAGES:
            proof = status.get(stage, "")
            result[stage] = isinstance(proof, str) and bool(proof.strip()) and proof != "pending"
        if status.get("openBlockingFindings") != 0:
            result["final"] = False
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["status", "check", "release", "extract", "diff", "report"])
    parser.add_argument("--locale", default="all")
    parser.add_argument("--namespace", default="")
    parser.add_argument("--surface", choices=["desktop", "android", "ios"])
    parser.add_argument("--base", default="origin/main")
    parser.add_argument("--sensitive", action="store_true")
    parser.add_argument("--review", action="store_true")
    parser.add_argument("--limit", type=int)
    parser.add_argument("--offset", type=int, default=0)
    args = parser.parse_args()
    rows = registry()
    gate(rows)
    selected = list(rows) if args.locale == "all" else args.locale.split(",")
    if not set(selected) <= rows.keys():
        parser.error("Unknown locale")
    if args.action == "release" and args.locale != "all":
        parser.error("Release requires all locales")
    source = read(DESKTOP / "en.json")
    if args.action == "diff":
        if args.base.startswith("-"):
            parser.error("Invalid base")
        old = json.loads(subprocess.check_output(["git", "show", args.base + ":src/locales/en.json"], cwd=ROOT))
        print(json.dumps(source_delta(old, source), indent=2))
        return
    ios = ios_units()
    english = catalogs(rows["en"], ios)
    hashes = read(DESKTOP / "source-hashes.json")["locales"]
    revision = digest(english)
    report = {"source": revision, "surfaces": {k: len(v) for k, v in english.items()},
              "desktopWords": sum(len(v.split()) for v in source.values()),
              "desktopUnique": len(set(source.values())), "locales": {}}
    floors = read(DATA / "desktop-minimum.json")
    blocked = False
    extracted = 0
    for code in selected:
        row = rows[code]
        current = catalogs(row, ios)
        counts = collections.Counter()
        translation = digest(current)
        coverage = {}
        for surface, units in english.items():
            present = current[surface]
            coverage[surface] = len(present.keys() & units.keys())
            counts["unexpected"] += len(present.keys() - units.keys())
            if not present and args.action != "extract":
                counts["missing"] += len(units)
                continue
            for key, text, flags in candidate_units(units, present, hashes.get(code, {}), code, surface, counts, row["script"]):
                if args.action != "extract" or args.surface and args.surface != surface:
                    continue
                if not key.startswith(args.namespace):
                    continue
                risk = sensitive(key, units[key])
                if args.sensitive and not risk:
                    continue
                if not args.review and not (set(flags) & (HARD | {"missing", "stale"})):
                    continue
                extracted += 1
                if extracted <= args.offset:
                    continue
                if args.limit is not None and extracted > args.offset + args.limit:
                    return
                print(json.dumps({"locale": code, "surface": surface, "key": key, "source": units[key],
                                  "current": text, "sensitive": risk, "flags": flags}, ensure_ascii=False))
        proof = evidence(code, revision, translation)
        valid = not any(counts[k] for k in HARD | {"unexpected", "stale"})
        if row["shipping"] and (not valid or coverage["desktop"] < floors.get(code, len(source))
                                or coverage["ios"] < len(english["ios"])
                                or coverage["android"] < len(english["android"])):
            print(f"{code} failed structural checks {dict(counts)}", file=sys.stderr)
            blocked = True
        ready = (row["shipping"] and valid and not counts["missing"] and not counts["untracked"]
                 and all(proof.values()))
        if args.action == "release" and not ready:
            blocked = True
        report["locales"][code] = dict(coverage=coverage, revision=translation, flags=dict(counts),
                                         profile=(PROFILES / (code + ".md")).is_file(),
                                         verified=proof, shipping=row["shipping"], ready=ready)
        if args.action in ("release", "status"):
            print(f"{code:5} {row['english']:28} " +
                  " ".join(f"{k} {v}/{len(english[k])}" for k, v in coverage.items()) +
                  f" stale {counts['stale']} untracked {counts['untracked']} " +
                  ("GO" if ready else "NO-GO"))
    if args.action == "report":
        print(json.dumps(report, ensure_ascii=False, indent=2))
    if blocked and args.action in ("check", "release"):
        sys.exit(1)


if __name__ == "__main__":
    main()
