"""Read only checked-in product resources. Keys include platform, table and variant."""
import hashlib
import json
import re
import unicodedata
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
DESKTOP = ROOT / "src/locales"
IOS = ROOT / "ios"
ANDROID = ROOT / "android/app/src"
DATA = ROOT / "shared/localization"


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate key {key!r}")
        result[key] = value
    return result


def read(path):
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique)


def digest(value):
    if not isinstance(value, str):
        value = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(value.encode()).hexdigest()


def registry():
    return unique((row["id"], row) for row in read(DATA / "registry.json"))


def ios_units():
    tables = {}
    for group in ("App", "AppShared", "ShareExtension", "Shared", "Widgets"):
        for path in sorted((IOS / group).glob("*.xcstrings")):
            for key, entry in read(path)["strings"].items():
                if entry.get("shouldTranslate") is False:
                    continue
                name = f"{group}/{path.stem}/{key}"
                variants = entry.get("localizations", {})
                if not variants.get("en"):
                    variants["en"] = {"stringUnit": {"state": "translated", "value": key}}
                for tag, variant in variants.items():
                    table = tables.setdefault(tag, {})
                    plurals = variant.get("variations", {}).get("plural")
                    if plurals is not None:
                        if "other" not in plurals:
                            raise ValueError(f"{tag} {name} missing other")
                        variant = plurals["other"]
                    unit = variant.get("stringUnit", {})
                    if unit.get("state") == "translated":
                        table[name] = unit["value"]
    config = (IOS / "project.yml").read_text(encoding="utf-8")
    for key, value in re.findall(r"^        (NS\w+UsageDescription): (.+(?:\n          [^\n]+)*)", config, re.M):
        tables["en"]["Info/" + key] = " ".join(value.removeprefix(">-").split())
    for file in sorted((IOS / "App").glob("*.lproj/InfoPlist.strings")):
        claims = re.findall(r'^"([^"]+)"\s*=\s*("(?:[^"\\]|\\.)*");', file.read_text(encoding="utf-8"), re.M)
        tables.setdefault(file.parent.stem, {}).update(unique(("Info/" + k, json.loads(v)) for k, v in claims))
    return tables


def android_units(folder):
    def entries():
        for group in ("main", "preview"):
            for path in sorted((ANDROID / group / "res" / folder).glob("*.xml")):
                for child in ET.parse(path).getroot():
                    if child.get("translatable") == "false" or child.tag not in ("string", "string-array", "plurals"):
                        continue
                    key = f"{group}/{child.attrib['name']}"
                    if child.tag == "string":
                        yield key, "".join(child.itertext())
                    else:
                        for i, item in enumerate(child):
                            yield f"{key}/{item.get('quantity', i)}", "".join(item.itertext())
    return unique(entries())


def catalogs(row, ios):
    path = DESKTOP / (row["id"] + ".json")
    return {"desktop": read(path) if path.exists() else {},
            "ios": ios.get(row["ios"], {}),
            "android": android_units(row["folder"])}


RISK = re.compile(
    r"access|allow|deny|reject|permission|camera|microp|record|screen|file|contact|location|"
    r"person|privac|private|document|auth|account|login|sign.?in|password|email|code|"
    r"cloud|sync|remote|pair|shar|twin|brain|memory|knowledge|reply|replies|messages?|"
    r"send|publish|upload|payment|plan\b|subscription|subscrib|purchas|renew|refund|"
    r"bill|charge|credit|balance|money|spend|transaction|cost|pay|price|limit|usage|budget|"
    r"cancel|erase|delete|deletion|remove|destroy|export|import|irrevers|permanent|"
    r"restore|backup|overwrite|replace|grant|revoke|approv|confirm|control|\$|\bUSD\b", re.I)
VARS = re.compile(r"\{\w+\}")
FORMAT = re.compile(r"%(?:\d+\$)?[-#+0 ]?\d*(?:\.\d+)?(?:lld|ld|@|[sdfiu])")
URL = re.compile(r"https?://(?:[^\s<>\]\)\u3002,]|,(?!\s))+")
MARKUP = re.compile(r"</?[a-zA-Z][\w-]*\s*/?>|\]\(|```")
BAD = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd\u202a-\u202e]|<unk>|ZX[A-Z]QZ")
BRAND = re.compile(r"(?<![A-Za-z0-9_])(?:StartupBot|OpenRouter|ElevenLabs|SKILL\.md|Tailscale|ChatGPT)(?![A-Za-z0-9_])")


def sensitive(key, source):
    return bool(RISK.search(key + " " + source))


def findings(surface, source, text):
    if not isinstance(text, str) or not text.strip():
        return ["empty"]
    errors = []
    if BAD.search(text) or re.search(r"^(?:Here is the translation|As an AI language model)\b", text, re.I):
        errors.append("corrupt")
    if sorted(VARS.findall(source)) != sorted(VARS.findall(text)):
        errors.append("variables")
    if surface != "desktop" and sorted(FORMAT.findall(source.replace("%%", ""))) != sorted(FORMAT.findall(text.replace("%%", ""))):
        errors.append("format")
    if source.count("\n") != text.count("\n"):
        errors.append("newlines")
    for name, pattern in [("urls", URL), ("brand", BRAND), ("markup", MARKUP)]:
        if sorted(pattern.findall(source)) != sorted(pattern.findall(text)):
            errors.append(name)
    if text == source and len(re.findall(r"[a-zA-Z]{2,}", source)) >= 4:
        errors.append("unchanged")
    if re.search(r"(?:OpenMausBot|MausBot)", text, re.I) and not re.search("MausBot", source, re.I):
        errors.append("upstream")
    return errors

# Look for imported fragments in other writing systems. Latin product terms,
# numerals, punctuation and symbols are shared with the surrounding text.
SCRIPT_NAMES = {
    "CYRILLIC": {"Cyrl"}, "THAI": {"Thai"}, "ARABIC": {"Arab"}, "HEBREW": {"Hebr"},
    "DEVANAGARI": {"Deva"}, "HANGUL": {"Kore"}, "HIRAGANA": {"Jpan"}, "KATAKANA": {"Jpan"},
    "CJK": {"Hans", "Hant", "Jpan", "Kore"}, "BENGALI": {"Beng"}, "MYANMAR": {"Mymr"},
    "KHMER": {"Khmr"}, "GEORGIAN": {"Geor"}, "ARMENIAN": {"Armn"}, "GUJARATI": {"Gujr"},
    "TAMIL": {"Taml"}, "TELUGU": {"Telu"}, "MALAYALAM": {"Mlym"}, "KANNADA": {"Knda"},
    "SINHALA": {"Sinh"}, "ETHIOPIC": {"Ethi"}, "LAO": {"Laoo"}, "GURMUKHI": {"Guru"},
}


def foreign_scripts(script, source, text):
    if text.isascii():
        return set()
    letters = {c for c in text if not c.isascii() and c.isalpha() and c not in source}
    names = {unicodedata.name(c, "").split(" ", 1)[0] for c in letters}
    return {name for name in names if name in SCRIPT_NAMES and script not in SCRIPT_NAMES[name]}
