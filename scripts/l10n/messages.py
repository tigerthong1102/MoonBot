"""Validate Messages translations and optionally build an isolated WebKit and iOS preview."""
import argparse
import json
from pathlib import Path

from resources import DESKTOP, ROOT, digest, findings, foreign_scripts, ios_units, read, registry

STAGING = ROOT / "localization/messages"
NAVIGATION = {
    "ThreadShortcuts": ("Home", "Recent chats", "Shortcuts"),
    "Localizable": ("Messages", "Bots", "Search"),
}
INBOX = ROOT / "cloudflare/control-plane/inbox"


def source_keys():
    en = read(DESKTOP / "en.json")
    keys = read(INBOX / "catalog-keys.json")
    excluded = {"personalInbox." + key for key in keys["mail"]}
    local = {key for key in en if key.startswith(("personalInbox.", "composer.dictation."))}
    return sorted((local - excluded) | set(keys["shared"]) | {"native.menu.personalInbox"})


def label_errors(surface, script, original, translated):
    errors = findings(surface, original, translated)
    if not isinstance(translated, str):
        return errors
    errors.extend(sorted(foreign_scripts(script, original, translated)))
    for token in ("@", "@username", "@alex", "@Twin", "@AITwin.username", "@AITwin.{handle}"):
        if original.count(token) != translated.count(token):
            errors.append(token)
    return errors


def validate():
    rows = registry()
    staged = {k for k, row in rows.items() if not row["shipping"]}
    if {p.stem for p in STAGING.glob("*.json")} != staged:
        raise ValueError("Messages staging must cover every unshipped language exactly once")
    keys = source_keys()
    privacy = read(INBOX / "privacy.json")
    ios = ios_units()
    packs = {}
    for code in ["en", *(k for k in rows if k != "en")]:
        if code in staged:
            draft = read(STAGING / (code + ".json"))
            if draft.pop("source", None) != digest(packs["en"]):
                raise ValueError(f"Review changed Messages source for {code}")
            packs[code] = draft
        else:
            catalog = read(DESKTOP / (code + ".json"))
            mobile = ios[rows[code]["ios"]]
            packs[code] = {
                "desktop": {**{k: catalog[k] for k in keys}, **privacy[code]},
                "ios": {k: mobile["App/" + table + "/" + k] for table, names in NAVIGATION.items() for k in names},
            }
        if code == "en":
            continue
        for surface, english in packs["en"].items():
            translations = packs[code][surface]
            if translations.keys() != english.keys():
                raise ValueError(f"Wrong Messages keys for {code} {surface}")
            for key, original in english.items():
                errors = label_errors(surface, rows[code]["script"], original, translations[key])
                if errors:
                    raise ValueError(f"{code} {surface}/{key} {errors}")
    return packs


def export(destination, packs):
    rows = registry()
    destination.mkdir(exist_ok=True, parents=True)
    if any(destination.iterdir()):
        raise ValueError("Choose an empty Messages preview directory")
    public = ROOT / "cloudflare/control-plane/inbox/public"
    js = (public / "inbox-messages.js").read_text(encoding="utf-8")
    # Do not combine fresh drafts with stale shipping labels from an older build.
    shipped = json.loads(js.splitlines()[0].removeprefix("export const messages = ").removesuffix(";"))
    tables = {name: {} for name in NAVIGATION}
    for code, pack in packs.items():
        row = rows[code]
        web = {k: v for k, v in pack["desktop"].items() if k != "native.menu.personalInbox"}
        if row["shipping"]:
            if shipped.get(code) != web:
                raise ValueError(f"Rebuild Messages assets before previewing {code}")
        else:
            js += f"messages[{json.dumps(code)}] = {json.dumps(web, ensure_ascii=False)};\n"
            js += f"languageNames[{json.dumps(code)}] = {json.dumps(row['native'], ensure_ascii=False)};\n"
        for table, names in NAVIGATION.items():
            for key in names:
                units = tables[table].setdefault(key, {"localizations": {}})["localizations"]
                units[row["ios"]] = {"stringUnit": {"state": "translated", "value": pack["ios"][key]}}
    (destination / "inbox-messages.js").write_text(js, encoding="utf-8")
    for table, strings in tables.items():
        data = {"sourceLanguage": "en", "strings": strings, "version": "1.0"}
        (destination / (table + ".xcstrings")).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--export", type=Path)
    args = parser.parse_args()
    validated = validate()
    if args.export:
        export(args.export, validated)
    print(f"Validated Messages strings in {len(validated)} languages")
