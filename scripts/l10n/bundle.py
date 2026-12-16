"""Check Vite's actual output for eager translated catalog imports."""
import argparse
from pathlib import Path
import json

from resources import read, registry


def measure(directory):
    manifest = read(directory / ".vite/manifest.json")
    expected = {f"src/locales/{row['id']}.json" for row in registry().values() if row["shipping"] and row["id"] != "en"}
    actual = {k for k in manifest if k.startswith("src/locales/") and k.endswith(".json")}
    if expected != actual:
        raise ValueError(f"Unexpected or missing locale chunks {sorted(expected ^ actual)}")
    def size(keys):
        return sum((directory / file).stat().st_size for file in {manifest[key]["file"] for key in keys})
    results = {}
    for key, row in manifest.items():
        if not row.get("isEntry"):
            continue
        seen = set()
        pending = [key]
        while pending:
            name = pending.pop()
            if name not in seen:
                seen.add(name)
                pending.extend(manifest[name].get("imports", []))
        if seen & expected:
            raise ValueError(f"{key} eagerly loads {sorted(seen & expected)}")
        results[key] = size(seen)
    if "index.html" not in results or not all(manifest[k].get("isDynamicEntry") for k in expected):
        raise ValueError("Missing index or dynamically loaded catalog")
    return dict(staticEntryBytes=results, lazyPacks=len(expected), lazyPackBytes=size(expected),
                totalBytes=sum(p.stat().st_size for p in directory.rglob("*") if p.is_file()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path, nargs="+")
    print(json.dumps([measure(path) for path in parser.parse_args().build], indent=2))
