"""Validate Messages translations and optionally build an isolated WebKit and iOS preview."""
import argparse
import json
from pathlib import Path

from resources import DESKTOP, ROOT, digest, findings, ios_units, read, registry

STAGING = ROOT / "localization/messages"
NAVIGATION = {
    "ThreadShortcuts": ("Home", "Recent chats", "Shortcuts"),
    "Localizable": ("Messages", "Bots", "Search"),
}
INBOX = """
taxiTitle taxiNote taxiBase taxiDistance taxiCurrency taxiInvalid twinModel twinApproved
twinExactOnly myTwin taskPermission taskFree taskAsk taskOff taskGoal taskExample taskReview
taskRecipient taskFirst taskFollow taskFare taskRules taskBlocked taskSend taskPrivate taskWaiting
taskReviewNeeded taskDone taskStop taskEscalated taskReply taskUnavailable taskToday taskWhen
taskTransport taskTicket taskIncomplete taskSettings twinInbox twinEnabled twinMode twinSaved
twinDesktop twinApproval twinPairFirst twinLimit twinUsed twinFallback twinQuestion twinAnswer
twinAdd twinSaveError twinChat twinPairedChat twinSpent twinUnset twinOff twinMail twinSent
twinMailFailed openWithPreview caption twinVoiceHint useDraft messages newConversation search send requestWork
plugin sendAs sharePlugin savedSkills deleteOne deleteMany deleteBoth deleteAll deleteMine
clearMine exportHistory autoDelete media links createBot voiceMessage recordVoice stopRecording
discardVoice recordingVoice startingVoice dictatingVoice microphoneUnavailable recordingFailed
pageTitle settingsTitle direct group contactTarget openChat saved chooseRoom roomSettings
memberCount inviteGroup messageOptions attach attachLimit messagePlaceholder emoji notSent
sending you sendingFile staged stickers
""".split()
SHARED = """
native.menu.personalInbox sidebar.search chat.reply common.cancel common.delete attach.download
attach.copyImage common.copy common.save trace.action.forward common.close
settings.chatTextSize.title settings.chatWidth.title
chat.find chat.retry chat.day.today chat.day.yesterday chat.jumpToLatestAria
""".split()


def source_keys():
    en = read(DESKTOP / "en.json")
    return [*("personalInbox." + key for key in INBOX), *SHARED,
            *(k for k in en if k.startswith("composer.dictation."))]


def validate():
    rows = registry()
    staged = {k for k, row in rows.items() if not row["shipping"]}
    if {p.stem for p in STAGING.glob("*.json")} != staged:
        raise ValueError("Messages staging must cover every unshipped language exactly once")
    keys = source_keys()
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
                "desktop": {k: catalog[k] for k in keys},
                "ios": {k: mobile["App/" + table + "/" + k] for table, names in NAVIGATION.items() for k in names},
            }
        if code == "en":
            continue
        for surface, english in packs["en"].items():
            translations = packs[code][surface]
            if translations.keys() != english.keys():
                raise ValueError(f"Wrong Messages keys for {code} {surface}")
            for key, original in english.items():
                errors = findings(surface, original, translations[key])
                for token in ("@username", "@alex"):
                    if token in original and token not in translations[key]:
                        errors.append(token)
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
    tables = {name: {} for name in NAVIGATION}
    for code, pack in packs.items():
        row = rows[code]
        if not row["shipping"]:
            js += f"messages[{json.dumps(code)}] = {json.dumps(pack['desktop'], ensure_ascii=False)};\n"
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
