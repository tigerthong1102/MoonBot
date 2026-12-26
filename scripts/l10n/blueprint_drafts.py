"""Reuse only the report templates reviewed for the current source and language profile."""
from audit import MODEL
from resources import DATA, ROOT, digest, read

STAGED = ROOT / "shared/business-reports"
REVIEW = DATA / "blueprint-reviews.json"
ANDROID_REPORTS = ROOT / "android/app/src/main/assets/business-reports"


REPORT_CONTROLS = {
    "apps.section.suggested", "apps.suggested.picked", "notice.dismiss", "settings.profile.saveError",
    "common.saved", "automations.newBox.back", "routines.repeat.daily", "routines.repeat.weekdays",
    "widget.days.weekends", "routines.cron.timeZone", "routines.cron.pausedPreviewLabel",
    "routines.cron.pausedPreview", "routines.cron.clockChanges", "routines.results.label",
    "routines.results.previous", "routines.results.previousHelp", "routines.results.unavailable", "folder.none",
}


def blueprint_strings(catalog):
    return {key: value for key, value in catalog.items() if key.startswith("blueprint.") or key in REPORT_CONTROLS}


def reviewed_blueprint(code, english, sample, profile, proof):
    desktop = sample.get("desktop", {})
    if (proof.get("modelRequested") != MODEL or proof.get("reasoningEffort") != "high"
            or sample.get("source") != digest({"desktop": english})
            or proof.get("drafts", {}).get(code) != digest({"sample": sample, "profile": profile})
            or desktop.keys() != english.keys()):
        raise ValueError("Review report source, translation and profile for " + code)
    return desktop


def blueprint_candidates(code, english, profile):
    return reviewed_blueprint(code, english, read(STAGED / f"{code}.json"), profile, read(REVIEW))
