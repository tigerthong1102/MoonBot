"""Check Chinese language labels or restore them after a vendor merge."""
import argparse
import json
import re

from resources import ROOT, digest, unique

LABELS = {
    "zh": ("简体中文", "Simplified Chinese", "simplifiedChinese"),
    "zh-tw": ("繁體中文", "Traditional Chinese", "traditionalChinese"),
}


# Only these complete profile hashes differ by the display names in the two heading lines.
HEADING_EQUIVALENTS = {
    ("zh", "c6194b50fdf734142e6711f5e03831fec4a9f3a3aff4997336b0b5522738c4e7"):
        "5a43374f8f9015d468020e3f01a721bf8207a88d68e56c0e10276f7e8d2a7c65",
    ("zh-tw", "42e0bc44ef4cef243455f84339feae88f0a075bf764ddd3e036f68c67ee0ca2a"):
        "6795bdf6adda02a24955b0ccc82f5194f2986fa7c2de956438a4c030a192887a",
}


def review_versions(code, profile):
    current = digest(profile)
    prior = HEADING_EQUIVALENTS.get((code, current))
    return (current, prior) if prior else (current,)


def replace_one(text, pattern, value, path):
    def update(match):
        return match[1] + value
    result, count = re.subn(pattern, update, text, flags=re.M)
    if count != 1:
        raise ValueError(f"Expected exactly one matching label in {path}, found {count}")
    return result


def restore_prompt(text, path):
    # Only the known upstream expressions are safe to change without inspecting the caller.
    first_hour = path.name == "first-hour.ts"
    display = 'new Intl.DisplayNames(["en"], { type: "language" }).of'
    code = "language" if first_hour else "place.languageCode"
    prefix = "return " if first_hour else "language = "
    lookup = ("(language && " if first_hour else "") + display + f"({code})"
    guard = f"chineseScript({code})?.english " + ("|| " if first_hour else "?? ")
    raw = prefix + lookup
    compact = re.sub(r"\s+", "", text).replace("'", '"')
    # Match a language formatter even when upstream changes its arguments or wraps the expression.
    formatters = re.findall(r'newIntl\.DisplayNames\([^;{}]*\{[^{};]*?type:"language"', compact)
    protected = re.sub(r"\s+", "", guard + lookup)
    if len(formatters) - compact.count(protected) != text.count(raw):
        raise ValueError(f"Inspect the language prompt in {path}")
    if raw not in text:
        return text
    module = ("../../" if first_hour else "../") + "shared/localization/languages.ts"
    statement = 'import { chineseScript } from "' + module + '";'
    fallback = r'\)\s*\|\|\s*"[^"\r\n]*";' if first_hour else r'\s*\?\?\s*"English";'
    if text.count(raw) != 1 or not re.search(r"^[ \t]*(?:try \{ )?" + re.escape(raw) + fallback, text, re.M):
        raise ValueError(f"Inspect the language prompt in {path}")
    if statement not in text:
        if "chineseScript" in text or module in text or not re.search("^import ", text, re.M):
            raise ValueError(f"Inspect language imports in {path}")
        newline = "\r\n" if "\r\n" in text else "\n"
        text = re.sub("^import ", statement + newline + "import ", text, count=1, flags=re.M)
    return text.replace(raw, prefix + guard + lookup)


def corrections(root):
    registry = root / "shared/localization/registry.json"
    names = root / "shared/app-language-names.json"
    swift = root / "ios/App/AppLanguage.swift"
    profiles = {code: root / f"docs/localization/profiles/{code}.md" for code in LABELS}
    originals = {path: path.read_bytes().decode("utf-8") for path in (registry, names, swift, *profiles.values())}
    updated = originals.copy()
    before, marker, tail = originals[swift].partition("var label: LocalizedStringKey {")
    block, end, after = tail.partition("\n    }")
    if not marker or not end or marker in tail:
        raise ValueError("Inspect the Swift language label switch")
    records = json.loads(originals[registry], object_pairs_hook=unique)
    labels = json.loads(originals[names], object_pairs_hook=unique)
    for code, (native, english, case) in LABELS.items():
        row, = [entry for entry in records if entry["id"] == code]
        row.update(native=native, english=english)
        labels[code] = native
        for field in ("native", "english"):
            prefix = rf'(^[ \t]*\{{[ \t]*"id"\s*:\s*"{code}",[^\r\n{{}}]*?"{field}"\s*:\s*)'
            updated[registry] = replace_one(updated[registry], prefix + r'"[^"\r\n]*"', '"' + row[field] + '"', registry)
        updated[names] = replace_one(updated[names], rf'(^[ \t]*"{code}"\s*:\s*)"[^"\r\n]*"', '"' + native + '"', names)
        block = replace_one(block, rf'(^[ \t]*case \.{case}:[ \t]*)"[^"\r\n]*"', '"' + native + '"', swift)
        profile = profiles[code]
        updated[profile] = replace_one(originals[profile], rf'^(# )[^\r\n]+(?= \({code}\)\r?$)', native, profile)
        updated[profile] = replace_one(updated[profile], r'^()[^\r\n·]+(?= · LTR · )', english, profile)
    updated[swift] = before + marker + block + end + after
    if (records != json.loads(updated[registry], object_pairs_hook=unique)
            or labels != json.loads(updated[names], object_pairs_hook=unique)):
        raise ValueError("Unexpected registry format. Inspect the changed fields before continuing.")
    for path in (root / "src/locales/index.ts", root / "src/lib/language-preference.ts"):
        if not path.is_file():
            continue
        text = originals[path] = path.read_bytes().decode("utf-8")
        for code, (native, _, _) in LABELS.items():
            pattern = rf'(\bcode:\s*"{code}",\s*label:\s*)"[^"\r\n]*"'
            text = re.sub(pattern, lambda m: m[1] + '"' + native + '"', text)
        for code, script in (("zh", "简体"), ("zh-tw", "繁體")):
            pattern = rf"^([ \t]*\* entry offering ){script}中文[（(][^）)\r\n]+[）)](?=\. \*/)"
            text = re.sub(pattern, lambda m: m[1] + LABELS[code][0], text, flags=re.M)
        updated[path] = text
    for prompt in ("server/host/first-hour.ts", "server/setup-suggestions.ts", "server/quick-actions.ts"):
        path = root / prompt
        if path.is_file():
            originals[path] = path.read_bytes().decode("utf-8")
            updated[path] = restore_prompt(originals[path], path)
    return {path: text for path, text in updated.items() if originals[path] != text}


def check(root=ROOT, write=False):
    pending = corrections(root)
    if pending and not write:
        raise ValueError("Check Chinese script names in " + ", ".join(str(p.relative_to(root)) for p in pending)
                         + ". Run python3 -B scripts/l10n/chinese_names.py --write")
    for path, text in pending.items():
        path.write_bytes(text.encode("utf-8"))
        print("Updated", path.relative_to(root))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="Restore display names, keeping locale identifiers intact")
    check(write=parser.parse_args().write)
