"""Fill missing desktop source hashes from exact reviewed sections. Dry run by default."""
import argparse
import json
from pathlib import Path
from tempfile import NamedTemporaryFile

from audit import PROFILES
from progress import desktop_sections
from resources import DATA, DESKTOP, digest, read, registry


def missing_records(proof, code, english, translated, profile, existing):
    """Never replace an existing hash, including a stale one."""
    states = desktop_sections(proof, code, english, translated, profile)
    covered = []
    for namespace, state in states.items():
        section = proof["sections"][namespace]
        reviewed = section["locales"].get(code, {}).get("reviewed")
        if (namespace.endswith(".") and state == "reviewed-awaiting-verification"
                and reviewed == section["units"]):
            covered.append(namespace)
    prefixes = tuple(covered)
    return {key: digest(source) for key, source in english.items()
            if key not in existing and key.startswith(prefixes)
            and isinstance(translated[key], str) and translated[key].strip()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    path = DESKTOP / "source-hashes.json"
    raw = path.read_bytes()
    ledger = read(path)
    if ledger["version"] != 1:
        raise ValueError("Unexpected source hash version")
    proof = read(DATA / "desktop-reviews.json")
    english = read(DESKTOP / "en.json")
    report = {}
    for code, row in registry().items():
        if not row["shipping"] or code == "en":
            continue
        existing = ledger["locales"].get(code, {})
        updates = missing_records(proof, code, english, read(DESKTOP / (code + ".json")),
                                  (PROFILES / (code + ".md")).read_text(), existing)
        if updates:
            ledger["locales"].setdefault(code, {}).update(updates)
            report[code] = len(updates)
    if args.apply and report:
        tmp = NamedTemporaryFile(dir=path.parent, delete=False)
        pending = Path(tmp.name)
        try:
            with tmp:
                tmp.write((json.dumps(ledger, ensure_ascii=False, indent=2) + "\n").encode())
            if read(pending) != ledger or path.read_bytes() != raw:
                raise ValueError("Unexpected source hash change. Re-run the check.")
            pending.chmod(path.stat().st_mode & 0o777)
            pending.replace(path)
        finally:
            pending.unlink(missing_ok=True)
    print(json.dumps({"apply": args.apply, "counts": report, "total": sum(report.values())}))


if __name__ == "__main__":
    main()
