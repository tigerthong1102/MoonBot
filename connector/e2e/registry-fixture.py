"""Use the loopback-only OCI registry in the disposable connector build.

The production checks for the owner, two repository names and sha256 digest
are unchanged. Refuse to generate a fixture if the production patterns move.
"""
from pathlib import Path
import sys


def replace(path, old, new, count):
    text = path.read_text()
    if text.count(old) != count:
        raise ValueError(f"{path}: inspect the production registry policy before changing the fixture")
    path.write_text(text.replace(old, new))


def configure(folder):
    origin = r"ghcr\.io"
    local = r"127\.0\.0\.1:15851"
    replace(folder / "install.sh", origin + "/tigerthong1102/mausbot-connector@sha256:",
            local + "/tigerthong1102/mausbot-connector@sha256:", 1)
    for image in ("mausbot-connector", "moonbot-cloud-home"):
        repo = rf"\/tigerthong1102\/{image}@sha256:"
        replace(folder / "src/protocol.ts", origin + repo, local + repo, 1)


if __name__ == "__main__":
    configure(Path(sys.argv[1]))
