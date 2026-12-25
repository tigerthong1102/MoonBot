from audit import MODEL
from resources import DATA, ROOT, digest, read

REVIEW = DATA / "cua-reviews.json"
STAGED = ROOT / "localization/staging/cua"
CONTROL_PREFIXES = (
    "vm.dest.", "vm.setup.", "vm.main.", "vm.safety.", "vm.state.",
    "computer.linux.", "computer.mac.", "computer.windows.", "computer.problem.",
    "native.screen.", "lend.screen.", "native.lend.computer", "computerSharing.control",
    "serverError.computer.", "chat.notice.computer",
)
CONTROL_KEYS = {
    "computer.linuxReady", "computer.needsScreenPerm", "computer.capturingLocal",
    "computer.openSettings", "computer.unavailableLocal", "computer.phase.localUnavailable",
    "computer.phase.vmUnavailable", "computer.createVm", "computer.replaceVm", "computer.openVmSetup",
    "computer.confirm.deleteVm", "computer.confirm.replaceVm", "computer.deleteVmBlocked",
    "computer.deleteVmTitle", "computer.deleteVm", "computer.err.localEngine",
    "computer.err.vmEngine", "computer.err.vmNotReady", "computer.err.vmOpenSettings",
    "vm.confirm.deleteBotVm", "vm.confirm.deleteShared", "vm.confirm.recreate",
    "vm.perBot.deleteBlocked", "vm.perBot.deleteTitle", "vm.perBot.deleteHint",
    "vm.deleteError", "vm.unmanagedError", "vm.stopped.idle", "vm.stopped.detail", "vm.inspectFailed",
    "vm.announce.deleted", "vm.announce.stopped", "vm.announce.updated", "vm.announce.deletedBot",
    "vm.err.status", "vm.err.inventory", "vm.err.runtimeUnavailable", "vm.err.prepare",
    "vm.err.create", "vm.err.start", "vm.err.stop", "computer.phase.vmStopped",
    "computer.badge.local", "computer.capturingVm", "computer.twoDesktopsTitle",
    "computer.dest.vmDesc", "computer.dest.localDesc", "computer.routines.runsOnVm",
    "settings.desktops.private", "settings.desktops.privateLine", "settings.desktops.needsSetup",
    "settings.desktops.setupTitle", "settings.desktops.step1", "settings.desktops.step2",
    "settings.desktops.step3", "settings.desktops.stepsLine", "settings.desktops.checkAgain",
    "settings.desktops.details", "settings.desktops.hideDetails",
    "settings.desktops.detailsTitle", "settings.desktops.detailsLine",
}


def cua_strings(source):
    return {key: text for key, text in source.items() if key.startswith(CONTROL_PREFIXES) or key in CONTROL_KEYS}


def reviewed_control(code, english, sample, profile, proof):
    if (proof.get("modelRequested") != MODEL or proof.get("reasoningEffort") != "high"
            or sample.get("source") != digest({"desktop": english})
            or proof.get("drafts", {}).get(code) != digest({"sample": sample, "profile": profile})
            or sample.get("desktop", {}).keys() != english.keys()):
        raise ValueError("Review computer control source, translation and profile for " + code)
    return sample["desktop"]


def control_candidates(code, english, profile):
    return reviewed_control(code, english, read(STAGED / f"{code}.json"), profile, read(REVIEW))
