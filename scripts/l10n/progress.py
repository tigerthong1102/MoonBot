"""Summarize independent CLI receipts against current product files, excluding stale reviews."""
from collections import Counter
import json
import argparse

from audit import PROFILES, MODEL
from resources import catalogs, ios_units, registry, digest, read
from review import TASK
from work import CACHE


def status(code, source, current, profile):
    version = digest(profile)
    units = {}
    for surface, entries in source.items():
        for key, text in entries.items():
            candidate = current[surface].get(key)
            if candidate is not None:
                name = surface + "/" + key
                units[name] = digest([code, version, name, text, candidate])
    touched = set()
    reviewed = set()
    flags = Counter()
    usage = Counter()
    receipts = []
    for path in sorted((CACHE / "high" / code).glob("*.json")):
        receipt = read(path)
        if (receipt.get("locale") != code or receipt.get("requestedModel") != MODEL
                or receipt.get("requestedEffort") != "high" or receipt.get("rubric") != digest(TASK)):
            continue
        if path.stem != digest([MODEL, "high", TASK, receipt["units"]]):
            raise ValueError("Review fingerprint mismatch in " + path.name)
        touched.update(receipt["units"])
        current_set = set(receipt["units"]) & set(units.values())
        reviewed.update(current_set)
        usage.update(receipt.get("usage") or {})
        for name, level, *_ in receipt["issues"]:
            if units.get(name) in current_set:
                flags[level] += 1
        receipts.append(dict(id=path.stem, original=len(receipt["units"]), current=len(current_set),
                             findings=len(receipt["issues"])))
    return dict(available=len(units), inspectedVersions=len(touched), exactMatches=len(reviewed),
                pending=len(units) - len(reviewed), flagsToAdjudicate=dict(flags), receipts=receipts, usage=dict(usage))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--locale", default="shipping")
    args = parser.parse_args()
    rows = registry()
    selected = [c for c in rows if rows[c]["shipping"]] if args.locale == "shipping" else args.locale.split(",")
    if not set(selected) <= rows.keys():
        parser.error("Unknown locale")
    ios = ios_units()
    english = catalogs(rows["en"], ios)
    results = {}
    for code in selected:
        profile = (PROFILES / (code + ".md")).read_text(encoding="utf-8")
        results[code] = status(code, english, catalogs(rows[code], ios), profile)
    print(json.dumps({"source": digest(english), "modelRequested": MODEL, "effort": "high",
                      "rubric": digest(TASK), "locales": results}, indent=2))


if __name__ == "__main__":
    main()
