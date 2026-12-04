"""Create a simulator-only copy. Run only on a fresh disposable simulator."""
from pathlib import Path
import shutil, subprocess, sys

here = Path(__file__).resolve().parent
target = Path(sys.argv[1]).resolve() / "ios"
if target.exists():
    raise SystemExit("Use a fresh temporary directory")
for item in subprocess.check_output(["git", "ls-files", "-z", "ios"], cwd=here.parents[2]).split(b"\0"):
    if item:
        source = here.parents[2] / item.decode()
        dest = target.parent / item.decode()
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, dest)

def replace(name, old, new):
    path = target / name
    text = path.read_text()
    if text.count(old) != 1:
        raise ValueError(name)
    path.write_text(text.replace(old, new))

replace("project.yml", "StartupBotMobileOrigin: $(STARTUPBOT_MOBILE_ORIGIN)", "StartupBotMobileOrigin: https://fixture.invalid")
replace("App/CompanionApp.swift", "@main\nstruct CompanionApp", "struct CompanionApp")
replace("Sources/CompanionCore/AccountReview.swift", "config.urlCache = nil", "config.protocolClasses = [ReviewProtocol.self]\n        config.urlCache = nil")
for source, destination in [("Host", "App"), ("ReviewProtocol", "Sources/CompanionCore"), ("ReviewUITests", "UITests")]:
    shutil.copyfile(here / (source + ".swift.in"), target / destination / (source + ".swift"))
subprocess.run(["xcodegen", "generate"], cwd=target, check=True)
