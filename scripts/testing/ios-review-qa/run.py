"""Exercise both build gates on a newly created, disposable SE simulator."""
from pathlib import Path
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid


def space():
    if shutil.disk_usage(folder).free < 3 * 2**30:
        raise SystemExit("Stopped for low disk space. Check the retained test artifacts.")


def run(name, gate, tests):
    space()
    args = [
        "xcodebuild", "test", "-project", "StartupBot.xcodeproj", "-scheme", "StartupBot",
        "-destination", "platform=iOS Simulator,id=" + device, "-derivedDataPath", str(folder / "dd"),
        "-resultBundlePath", str(folder / (name + ".xcresult")), "-parallel-testing-enabled", "NO",
        "-jobs", "3", "ONLY_ACTIVE_ARCH=YES", "COMPILER_INDEX_STORE_ENABLE=NO",
        "DEBUG_INFORMATION_FORMAT=dwarf", "STARTUPBOT_ACCOUNT_REVIEW=" + gate,
    ] + ["-only-testing:" + test for test in tests]
    with (folder / (name + ".log")).open("w") as log:
        process = subprocess.Popen(args, cwd=folder / "ios", stdout=log, stderr=subprocess.STDOUT,
                                   start_new_session=True)
        try:
            while process.poll() is None:
                space()
                time.sleep(1)
            if process.returncode:
                raise SystemExit("Check " + str(folder / (name + ".log")))
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGINT)
                try:
                    process.wait(timeout=20)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()


folder = Path(tempfile.mkdtemp(prefix="startup-review-se-"))
print(folder, flush=True)
space()
subprocess.run([sys.executable, str(Path(__file__).with_name("prepare.py")), str(folder)], check=True)
sim = ["xcrun", "simctl"]
device = str(uuid.UUID(subprocess.check_output(sim + [
    "create", "StartupBot isolated review QA", "com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation",
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
], text=True).strip())).upper()
try:
    run("off", "", [
        "StartupBotUITests/ReviewUITests/testBuildOff",
        "StartupBotAppTests/SessionRequestTests/testAccountReviewCannotFollowSameIDReplacement",
        "StartupBotAppTests/SessionRequestTests/testAccountReviewWarnsAboutContinuedWorkAndCharges",
    ])
    run("on", "review-v1", ["StartupBotUITests/ReviewUITests/" + name for name in
                            ["testServerOff", "testDismissAndReplaceSameConnection", "testEnglish", "testVietnamese"]])
finally:
    subprocess.run(sim + ["shutdown", device], check=False)
    subprocess.run(sim + ["delete", device], check=True)
