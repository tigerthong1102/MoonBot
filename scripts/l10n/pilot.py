"""Validate staged sign-in resources and optionally export for native compiler tests."""
import argparse
import json
from pathlib import Path
from xml.sax.saxutils import escape

from resources import ROOT, DESKTOP, read, registry, android_units, digest, findings

STAGING = ROOT / "localization/staging"
DESKTOP_KEYS = (
    "brand.slogan", "native.accountChat.deviceLogin", "native.accountChat.browserOpen",
    "native.accountChat.deviceMatch", "native.accountChat.deviceExpired", "native.accountChat.devicePending",
    "native.accountChat.legacyCode", "native.accountChat.accountSecurity", "personalInbox.signIn",
    "native.accountChat.saving", "native.accountChat.codeLabel", "cloudBuy.signIn.codeLabel",
    "cloudBuy.signIn.invalidEmail", "onboarding.meet.sendCode", "native.accountChat.terms",
    "native.accountChat.change", "native.accountChat.sign", "native.accountChat.emailLabel",
)
MOBILE_KEYS = (
    "mobile_email", "mobile_change_email", "mobile_invalid_email", "mobile_send_code",
    "mobile_legacy_code", "mobile_code_help", "ui_onboardingcopy_welcome_subtitle", "mobile_device_login",
    "mobile_device_open", "mobile_device_match", "mobile_device_expired", "mobile_device_pending",
    "mobile_account_security", "mobile_sign_in", "mobile_save_history", "mobile_otp",
)


def source():
    desktop = read(DESKTOP / "en.json")
    mobile = android_units("values")
    return {"desktop": {k: desktop[k] for k in DESKTOP_KEYS},
            "mobile": {k: mobile["main/" + k] for k in MOBILE_KEYS}}


def check(data, english):
    if data.get("source") != digest(english):
        raise ValueError("Stale source. Re-review changed entries before refreshing.")
    for surface in english:
        if data[surface].keys() != english[surface].keys():
            raise ValueError("Missing or unexpected " + surface + " keys")
        for k, original in english[surface].items():
            errors = findings(surface, original, data[surface][k])
            if errors:
                raise ValueError(f"{k} {errors}")
    mobile = data["mobile"]
    if data["desktop"]["brand.slogan"] != mobile["ui_onboardingcopy_welcome_subtitle"]:
        raise ValueError("Slogan mismatch")
    for key in ["mobile_change_email", "mobile_send_code"]:
        if mobile[key] not in mobile["mobile_code_help"]:
            raise ValueError("Resend instructions reference the wrong action " + key)


def export(directory, rows, batches):
    directory.mkdir(parents=True, exist_ok=True)
    english = batches["en"]["mobile"]
    tables = {"StartupBotMobile": {}, "Localizable": {}}
    for code, batch in batches.items():
        row = rows[code]
        folder = directory / "res" / row["folder"]
        folder.mkdir(parents=True, exist_ok=True)
        xml = ["<resources>"]
        for key, value in batch["mobile"].items():
            escaped = escape(value).replace("'", "\\'").replace('"', '\\"')
            xml.append(f'    <string name="{key}">{escaped}</string>')
            table = tables["Localizable" if key == "ui_onboardingcopy_welcome_subtitle" else "StartupBotMobile"]
            entry = table.setdefault(english[key], {"localizations": {}})
            entry["localizations"][row["ios"]] = {"stringUnit": {"state": "translated", "value": value}}
        (folder / "strings.xml").write_text("\n".join(xml + ["</resources>"]) + "\n", encoding="utf-8")
    for name, table in tables.items():
        data = {"sourceLanguage": "en", "strings": table, "version": "1.0"}
        (directory / (name + ".xcstrings")).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--export", type=Path)
    args = parser.parse_args()
    rows = registry()
    english = source()
    batches = {"en": english}
    for path in sorted(STAGING.glob("*.json")):
        code = path.stem
        if rows[code]["shipping"]:
            raise ValueError("Already shipped " + code)
        batches[code] = read(path)
        check(batches[code], english)
    if args.export:
        if args.export.exists() and any(args.export.iterdir()):
            parser.error("Use an empty output directory for compiler fixtures")
        export(args.export, rows, batches)
    print("Sign-in drafts validated", ", ".join(list(batches)[1:]))


if __name__ == "__main__":
    main()
