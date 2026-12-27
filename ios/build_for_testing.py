"""Build the simulator tests, recovering once from a SwiftPM binary download timeout."""
from collections import deque
import re
import subprocess
import sys
import time

RESOLUTION_ERROR = "xcodebuild: error: Could not resolve package dependencies:"
TIMEOUT = re.compile(
    r"failed downloading 'https://dl[.]google[.]com/firebase/ios/[^' ]+[.]zip' "
    r"which is required by binary target '[^']+': "
    r'downloadError\("The request timed out[.]"\)'
)


def retryable(status, tail):
    if status != 74 or RESOLUTION_ERROR not in tail:
        return False
    errors = tail[tail.index(RESOLUTION_ERROR) + 1:]
    if errors and errors[-1] == "fatalError":
        errors.pop()
    return bool(errors) and all(TIMEOUT.fullmatch(line) for line in errors)


def build(settings):
    defaults = [] if "-jobs" in settings else ["-jobs", "2"]
    command = ["xcodebuild", "build-for-testing", *defaults, *settings]
    started = time.monotonic()
    resolved = False
    tail = deque(maxlen=24)
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as child:
        for line in child.stdout:
            sys.stdout.buffer.write(line)
            if line.strip():
                tail.append(line.decode("utf-8", errors="replace").strip())
                if not resolved and tail[-1] == "Resolved source packages:":
                    resolved = True
                    print(f"::notice::Xcode startup and package resolution: {time.monotonic() - started:.1f} seconds", flush=True)
    if not retryable(child.returncode, list(tail)):
        return child.returncode
    print("::notice::SwiftPM binary transfer timed out. Retrying build-for-testing once with the same pins.", flush=True)
    time.sleep(5)
    return subprocess.call(command)


if __name__ == "__main__":
    sys.exit(build(sys.argv[1:]))
