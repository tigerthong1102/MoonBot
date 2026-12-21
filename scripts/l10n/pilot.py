"""Validate staged account and sharing resources and optionally export for native compiler tests."""
import argparse
import json
import unicodedata
from pathlib import Path
from xml.sax.saxutils import escape

from audit import MODEL, PROFILES
from resources import ROOT, DATA, DESKTOP, read, registry, android_units, digest, findings, ios_units

STAGING = ROOT / "localization/staging"
DESKTOP_KEYS = (
    "brand.slogan", "native.accountChat.deviceLogin", "native.accountChat.browserOpen",
    "native.accountChat.deviceMatch", "native.accountChat.deviceExpired", "native.accountChat.devicePending",
    "native.accountChat.legacyCode", "native.accountChat.accountSecurity", "personalInbox.signIn",
    "native.accountChat.saving", "native.accountChat.codeLabel", "cloudBuy.signIn.codeLabel",
    "cloudBuy.signIn.invalidEmail", "onboarding.meet.sendCode", "native.accountChat.terms",
    "native.accountChat.change", "native.accountChat.sign", "native.accountChat.emailLabel",
    "native.accountChat.heading", "native.accountChat.intro",
    "native.accountChat.loginButton", "native.accountChat.phoneOnly",
    "native.accountChat.historyFull", "native.accountChat.create",
    "native.accountChat.budget", "native.accountChat.quota",
    "native.accountChat.full", "native.accountChat.refresh",
    "native.accountChat.logout", "native.accountChat.older",
    "native.accountChat.send", "native.accountChat.prompt",
    "native.accountChat.threads", "native.accountChat.loading",
    "native.accountChat.sending", "native.accountChat.waiting",
    "native.accountChat.invalid", "native.accountChat.tooLong",
    "native.accountChat.code", "native.accountChat.denied",
    "native.accountChat.expired", "native.accountChat.balance",
    "native.accountChat.limit", "native.accountChat.unavailable",
    "native.accountChat.uncertain", "native.accountChat.conflict",
    "native.accountChat.removed", "native.accountChat.offline",
    "native.accountChat.confirm", "native.accountChat.opening",
    "native.accountChat.empty", "native.menu.accountChat",
    "native.accountChat.reportTokens", "native.accountChat.reportInput",
    "native.accountChat.reportOutput", "native.accountChat.reportModels",
    "native.accountChat.reportPeriod", "native.accountChat.reportLifetime",
    "native.accountChat.reportToday", "native.accountChat.closeReport",
    "native.accountChat.reportTitle", "native.accountChat.reportAvailable",
    "native.accountChat.reportExpires", "native.accountChat.reportSettled",
    "native.accountChat.reportPending", "native.accountChat.reportOwn",
    "native.accountChat.reportPrior", "native.accountChat.reportMissing",
)
# This share_ label belongs to a consent dialog on both platforms.
ANALYTICS_KEYS = ("share_google_analytics", "google_analytics_details")
MOBILE_KEYS = (
    "mobile_native_factor", "mobile_native_credentials",
    "mobile_native_password", "mobile_native_retry",
    *ANALYTICS_KEYS,
    "mobile_email", "mobile_change_email", "mobile_invalid_email", "mobile_send_code",
    "mobile_legacy_code", "mobile_code_help", "ui_onboardingcopy_welcome_subtitle", "mobile_device_login",
    "mobile_device_open", "mobile_device_match", "mobile_device_expired", "mobile_device_pending",
    "mobile_account_security", "mobile_sign_in", "mobile_save_history", "mobile_otp",
    "mobile_computer_options", "mobile_copy_link", "mobile_computer_needed",
    "mobile_standalone_chat", "mobile_browser_unavailable",
    "mobile_code_uncertain", "mobile_sign_in_again",
    "mobile_allow_drafts", "mobile_sign_out",
    "mobile_logout_confirmation", "mobile_logout_unconfirmed",
    "mobile_logout_local_failed", "mobile_logout_previous_unconfirmed",
    "mobile_logout_replacement_retained", "mobile_erase_history",
    "mobile_erase_history_confirm", "mobile_wait_for_turn",
    "mobile_auth_rate_limited", "mobile_auth_unavailable",
    "mobile_auth_unverified_code", "mobile_auth_failed",
    "mobile_use_existing_code", "mobile_routines_unavailable",
    "mobile_routines_connect_host", "mobile_routines_notifications_unavailable",
    "mobile_routines_background_limits", "mobile_import_text",
    "mobile_import_text_description", "mobile_import_text_format",
    "mobile_import_text_limit", "mobile_import_text_failed",
)


def source():
    desktop = read(DESKTOP / "en.json")
    missing = [k for k in desktop if k.startswith("native.accountChat.") and k not in DESKTOP_KEYS]
    if missing:
        raise ValueError(f"New account messages require staged translations {missing}")
    mobile = android_units("values")
    added = [k for k in mobile if k.startswith("main/mobile_") and k[5:] not in MOBILE_KEYS]
    if added:
        raise ValueError(f"New mobile messages require staged translations {added}")
    selected = {k: mobile["main/" + k] for k in MOBILE_KEYS}
    selected.update({k[5:]: v for k, v in mobile.items() if k.startswith("main/share_") and k[5:] not in ANALYTICS_KEYS})
    return {"desktop": {k: desktop[k] for k in DESKTOP_KEYS}, "mobile": selected}


def check_instruction_limit(text):
    digits = "".join(str(unicodedata.decimal(c)) for c in text if c.isdecimal())
    if digits != "20000":
        raise ValueError("share_instruction_limit must match the 20,000 character limit")


def check(data, english):
    if data.get("source") != digest(english):
        raise ValueError("Stale source. Re-review changed entries before refreshing.")
    for surface in english:
        if data[surface].keys() != english[surface].keys():
            raise ValueError("Missing or unexpected " + surface + " keys")
        for k, original in english[surface].items():
            errors = findings(surface, original, data[surface][k])
            if not errors and k.startswith("share_"):
                for literal in ("HTTPS", "Word", "Excel", "PowerPoint", "PDF", "MB"):
                    if literal in original and literal not in data[surface][k]:
                        errors.append(literal)
            if errors:
                raise ValueError(f"{k} {errors}")
    mobile, desktop = data["mobile"], data["desktop"]
    check_instruction_limit(mobile["share_instruction_limit"])
    # The switch names StartupBot. Its visible description identifies the recipient.
    if "Google Analytics" not in mobile["google_analytics_details"]:
        raise ValueError("The analytics consent description must name Google Analytics")
    if desktop["native.menu.accountChat"] not in desktop["native.accountChat.expired"]:
        raise ValueError("Session recovery references the wrong menu")
    if mobile["mobile_device_pending"] != desktop["native.accountChat.devicePending"]:
        raise ValueError("Device approval retry instructions differ")
    if any(desktop[k] != mobile["mobile_sign_in"] for k in ("personalInbox.signIn", "native.accountChat.sign")):
        raise ValueError("Device approval references the wrong action")
    if mobile["mobile_sign_in"] not in mobile["mobile_device_pending"]:
        raise ValueError("Device approval references the wrong action")
    if data["desktop"]["brand.slogan"] != mobile["ui_onboardingcopy_welcome_subtitle"]:
        raise ValueError("Slogan mismatch")
    for key in ["mobile_change_email", "mobile_send_code"]:
        if mobile[key] not in mobile["mobile_code_help"]:
            raise ValueError("Resend instructions reference the wrong action " + key)


def ios_identities(english, ios):
    shared = {
        **{key: "App/Localizable/" + english[key] for key in ANALYTICS_KEYS},
        "mobile_code_uncertain": "App/StartupBotMobile/We could not confirm that the code was sent. Check your email, or request another code.",
        "mobile_allow_drafts": "App/StartupBotMobile/Send desktop tasks to my receiving computer",
        "mobile_erase_history_confirm": "App/StartupBotMobile/Permanently erase all standalone chats for this account from the active chat database? Inbox, wallet records and backups are outside this action.",
        "ui_onboardingcopy_welcome_subtitle": "App/Localizable/Build Your AI Team",
        "mobile_wait_for_turn": "App/Localizable/Wait for this turn to finish",
        "mobile_import_text": "App/Localizable/Import text",
        "mobile_import_text_limit": "App/Localizable/The file and draft together must fit within 8 KiB.",
    }
    android_only = {
        "mobile_native_retry",
        "mobile_browser_unavailable", "mobile_sign_out", "mobile_logout_confirmation",
        "mobile_logout_unconfirmed", "mobile_logout_local_failed", "mobile_logout_previous_unconfirmed",
        "mobile_logout_replacement_retained", "mobile_routines_background_limits",
        "mobile_import_text_description", "mobile_import_text_format", "mobile_import_text_failed",
    }
    result = {}
    for key, original in english.items():
        if key in android_only or (key.startswith("share_") and key not in ANALYTICS_KEYS):
            continue
        message = shared.get(key, "App/StartupBotMobile/" + original)
        if ios.get(message) != original:
            raise ValueError("Different iOS context or source for " + key)
        if message in result.values():
            raise ValueError("Duplicate iOS context " + message)
        result[key] = message
    return result


def export(directory, rows, batches):
    directory.mkdir(parents=True, exist_ok=True)
    english = batches["en"]["mobile"]
    tables = {"StartupBotMobile": {}, "Localizable": {}}
    identities = ios_identities(english, ios_units()["en"])
    for code, batch in batches.items():
        row = rows[code]
        folder = directory / "res" / row["folder"]
        folder.mkdir(parents=True, exist_ok=True)
        xml = ["<resources>"]
        for key, value in batch["mobile"].items():
            escaped = escape(value).replace("'", "\\'").replace('"', '\\"')
            xml.append(f'    <string name="{key}">{escaped}</string>')
            if key not in identities:
                continue
            _, table, identity = identities[key].split("/", 2)
            entry = tables[table].setdefault(identity, {"localizations": {}})
            entry["localizations"][row["ios"]] = {"stringUnit": {"state": "translated", "value": value}}
        (folder / "strings.xml").write_text("\n".join(xml + ["</resources>"]) + "\n", encoding="utf-8")
    for name, table in tables.items():
        data = {"sourceLanguage": "en", "strings": table, "version": "1.0"}
        (directory / (name + ".xcstrings")).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def reviewed_draft(proof, code, english, sample, profile):
    return (
        proof.get("modelRequested") == MODEL and proof.get("reasoningEffort") == "high"
        and proof.get("stagedSignInSource") == sample.get("source") == digest(english)
        and proof.get("stagedSignIn", {}).get(code) == digest(sample)
        and proof.get("stagedProfiles", {}).get(code) == digest(profile)
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--export", type=Path)
    args = parser.parse_args()
    rows = registry()
    english = source()
    batches = {"en": english}
    for row in rows.values():
        if row["shipping"]:
            check_instruction_limit(android_units(row["folder"])["main/share_instruction_limit"])
    proof = read(DATA / "review-progress.json")
    expected = {code for code, row in rows.items() if not row["shipping"]}
    if {p.stem for p in STAGING.glob("*.json")} != expected:
        raise ValueError("Draft files must match the staged languages")
    for path in sorted(STAGING.glob("*.json")):
        code = path.stem
        batches[code] = read(path)
        check(batches[code], english)
        profile = (PROFILES / (code + ".md")).read_text(encoding="utf-8")
        if not reviewed_draft(proof, code, english, batches[code], profile):
            raise ValueError("Review changed resources or profile before refreshing " + code)
    if args.export:
        if args.export.exists() and any(args.export.iterdir()):
            parser.error("Use an empty output directory for compiler fixtures")
        export(args.export, rows, batches)
    print("Account and sharing drafts validated", ", ".join(list(batches)[1:]))


if __name__ == "__main__":
    main()
