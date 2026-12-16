"""Compare compiler-extracted Swift UI strings to the catalogs in each product bundle."""
import argparse
import json
from collections import defaultdict
from pathlib import Path

from resources import IOS, read

TARGETS = {
    "StartupBot": ("App", "AppShared", "Shared"),
    "StartupBotShareExtension": ("ShareExtension", "AppShared"),
    "StartupBotWidgets": ("Widgets", "Shared"),
}


def extracted(directory, ios=IOS):
    rows = {}
    for target, groups in TARGETS.items():
        catalog = defaultdict(set)
        for group in groups:
            for path in (ios / group).glob("*.xcstrings"):
                catalog[path.stem].update(read(path)["strings"])
        references = defaultdict(set)
        sources = set()
        for path in sorted((directory / (target + ".build") / "Objects-normal").glob("*/*.stringsdata")):
            data = read(path)
            source = Path(data.get("source", ""))
            if source.suffix != ".swift":
                continue
            try:
                name = str(source.relative_to(ios))
            except ValueError:
                continue
            if not source.is_file():
                raise ValueError(f"Stale compiler output for {name}. Use clean DerivedData.")
            sources.add(name)
            for table, items in data.get("tables", {}).items():
                for item in items:
                    line = item.get("location", {}).get("startingLine", 0)
                    references[(table, item["key"])].add(f"{name}:{line}")
        if not sources:
            raise ValueError(f"No Swift extraction for {target}. Build with SWIFT_EMIT_LOC_STRINGS=YES.")
        missing = [{"table": table, "key": key, "references": sorted(sites),
                    "alsoIn": sorted(t for t in catalog if t != table and key in catalog[t])}
                   for (table, key), sites in sorted(references.items()) if key not in catalog.get(table, set())]
        rows[target] = dict(swiftFiles=len(sources), keys=len(references), missing=missing)
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("intermediates", type=Path, help="StartupBot.build/Debug-iphonesimulator directory")
    args = parser.parse_args()
    print(json.dumps(extracted(args.intermediates), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
