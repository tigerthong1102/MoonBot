"""Summarize independent CLI receipts against current product files, excluding stale reviews."""
from collections import Counter
import json
import argparse

from audit import PROFILES, MODEL
from chinese_names import review_versions
from resources import DATA, catalogs, ios_units, registry, digest, read
from pilot import STAGING, source as sign_in_source
from review import TASK
from work import CACHE


def status(code, source, current, profile):
    versions = review_versions(code, profile)
    units = {}
    by_signature = {}
    for surface, entries in source.items():
        for key, text in entries.items():
            candidate = current[surface].get(key)
            if candidate is not None:
                name = surface + "/" + key
                signatures = [digest([code, version, name, text, candidate]) for version in versions]
                units[name] = signatures[0]
                for signature in signatures:
                    by_signature[signature] = signatures[0]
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
        current_set = {by_signature[key] for key in receipt["units"] if key in by_signature}
        reviewed.update(current_set)
        usage.update(receipt.get("usage") or {})
        for name, level, *_ in receipt["issues"]:
            if units.get(name) in current_set:
                flags[level] += 1
        receipts.append(dict(id=path.stem, original=len(receipt["units"]), current=len(current_set),
                             findings=len(receipt["issues"])))
    return dict(available=len(units), inspectedVersions=len(touched), exactMatches=len(reviewed),
                pending=len(units) - len(reviewed), flagsToAdjudicate=dict(flags), receipts=receipts, usage=dict(usage))


def independent_mobile(proof, code, source, current, profile):
    def flatten(pack):
        return {surface + "/" + key: value for surface in ("ios", "android")
                for key, value in pack[surface].items()}

    record = proof["mobile"].get(code)
    if not record:
        return "pending"
    if (proof["modelRequested"] != MODEL or proof["reasoningEffort"] != "high"
            or proof["mobileSource"] != digest(flatten(source))
            or record["profile"] not in review_versions(code, profile) or record["result"] != digest(flatten(current))):
        return "changed"
    return "reviewed-awaiting-verification"


def desktop_sections(proof, code, english, current, profile):
    states = {}
    for namespace, section in proof["sections"].items():
        record = section["locales"].get(code)
        if record is None:
            states[namespace] = "pending"
            continue
        def values(pack):
            return {k: v for k, v in pack.items() if k.startswith(namespace)}
        source = values(english)
        target = values(current)
        valid = (
            proof["modelRequested"] == MODEL and proof["reasoningEffort"] == "high"
            and record["profile"] in review_versions(code, profile) and section["source"] == digest(source)
            and record["result"] == digest(target) and len(source) == section["units"]
            and source.keys() == target.keys() and bool(source)
        )
        states[namespace] = "reviewed-awaiting-verification" if valid else "changed"
    return states


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--locale", default="shipping")
    args = parser.parse_args()
    rows = registry()
    selected = [c for c in rows if rows[c]["shipping"]] if args.locale == "shipping" else args.locale.split(",")
    if args.locale == "all":
        selected = list(rows)
    if not set(selected) <= rows.keys():
        parser.error("Unknown locale")
    ios = ios_units()
    english = catalogs(rows["en"], ios)
    results = {}
    proof = read(DATA / "review-progress.json")
    sections = read(DATA / "desktop-reviews.json")
    sign_in = digest(sign_in_source())
    for code in selected:
        profile = (PROFILES / (code + ".md")).read_text(encoding="utf-8")
        current = catalogs(rows[code], ios)
        results[code] = status(code, english, current, profile)
        results[code]["mobilePass"] = independent_mobile(proof, code, english, current, profile)
        results[code]["desktopSections"] = desktop_sections(
            sections, code, english["desktop"], current["desktop"], profile)
        draft = STAGING / (code + ".json")
        if draft.is_file():
            reviewed = proof["stagedSignIn"].get(code)
            matches = (proof["stagedSignInSource"] == sign_in and digest(read(draft)) == reviewed
                       and proof["modelRequested"] == MODEL and proof["reasoningEffort"] == "high")
            results[code]["signInDraft"] = "reviewed-awaiting-verification" if matches else "changed"
    print(json.dumps({"source": digest(english), "modelRequested": MODEL, "effort": "high",
                      "rubric": digest(TASK), "locales": results}, indent=2))


if __name__ == "__main__":
    main()
