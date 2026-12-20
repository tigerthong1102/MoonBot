"""Give Caddy a loopback HTTPS port on runners whose proxy owns port 443."""
from pathlib import Path
import shutil
import sys


def stage(target):
    root = Path(__file__).resolve().parents[2]
    shutil.copytree(root / 'deploy', target / 'deploy')
    shutil.copytree(root / 'connector/profiles', target / 'connector/profiles')
    for script, probes in [('install.sh', 1), ('update.sh', 0), ('e2e/run.sh', 3)]:
        path = target / 'deploy' / script
        data = path.read_text()
        changes = [
            ('"443:443"', '"127.0.0.1:18443:443"', 1),
            ('--resolve "$DOMAIN:443:127.0.0.1"', '--connect-to "$DOMAIN:443:127.0.0.1:18443"', probes),
        ]
        if script == 'install.sh':
            # Docker's publish filter matches the container port.
            changes.extend([
                ('for port in 80 443', 'for port in 80 18443', 1),
                ('"publish=$port"', '"publish=${port#18}"', 1),
            ])
        if probes:
            changes.append(('ports 80 and 443:', 'ports 80 and 18443:', 2 if script == 'install.sh' else 1))
        for old, new, count in changes:
            if data.count(old) != count:
                raise ValueError(f'Unexpected HTTPS fixture in {script} for {old}')
            data = data.replace(old, new)
        path.write_text(data)


if __name__ == '__main__':
    stage(Path(sys.argv[1]))
