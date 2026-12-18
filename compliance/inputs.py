"""Bind the reviewed exception cohort to the locked archives and local crates."""
import csv
import json
import re
from pathlib import Path

from guard import ROOT, require, sha


def reviewed():
    with (ROOT/'compliance/reviewed-inputs.tsv').open(encoding='utf-8') as source:
        return list(csv.DictReader(source, delimiter='\t'))


def exclusions():
    names = {row['name'] for row in reviewed() if row['category'] == 'F'}
    # These two have a reviewed grant and notice only in the pinned Cloud Home tool.
    names.update({'err-code', 'truncate-utf8-bytes'})
    # Source-confirmed build tools still have no product packaging review.
    names.update({'keyv', 'read-binary-file-arch'})
    # The npm entry bundles both @posthog/core and @posthog/browser-common before Vite runs.
    names.add('posthog-js')
    files = json.loads((ROOT/'compliance/excluded-inputs.json').read_text())
    require(names and names == {key.rsplit('@',1)[0] for key in files.values()}, 'Incomplete exclusion inventory')
    return names, files


REMOVED = {'@posthog/browser-common@0.5.0', '@posthog/core@1.47.0'}


def check_removed(pnpm):
    for name in ('posthog-js', '@posthog/core', '@posthog/browser-common'):
        require(not re.search(r"^  ['\"]?" + re.escape(name) + '@', pnpm, re.M),
                'Reintroduced dependency '+name)


def verify():
    import tomllib
    rows = reviewed()
    keys = {(r['scope'],r['name'],r['version']) for r in rows}
    require(len(rows) == len(keys) == 234, 'Incomplete baseline review')
    pnpm = (ROOT/'pnpm-lock.yaml').read_text()
    check_removed(pnpm)
    require(REMOVED <= {r['name']+'@'+r['version'] for r in rows
                        if r['scope'] == 'pnpm-lock.yaml' and r['category'] == 'F'},
            'Missing retired dependency evidence')
    crates = {}
    for scope in ('relay/rust/Cargo.lock', 'connector/rust/Cargo.lock'):
        lock = tomllib.loads((ROOT/scope).read_text())
        crates[scope] = {(p['name'],p['version']):p.get('checksum') for p in lock['package']}
    for row in rows:
        name, version, scope = row['name'], row['version'], row['scope']
        key = name+'@'+version
        require(row['license'] and row['basis'] and row['category'] in {'A','B','C','F','H'}
                and all(re.fullmatch('[0-9a-f]{64}',row[field]) for field in ('sha256','evidence')), key)
        if scope == 'pnpm-lock.yaml' and key in REMOVED:
            continue
        if scope == 'pnpm-lock.yaml':
            pattern = r"^  '?" + re.escape(key) + r"'?:\n    resolution: \{integrity: ([^,}]+)"
            match = re.search(pattern, pnpm, re.M)
            require(match and row['integrity'] == match[1], 'Recheck archive '+key)
        elif row['integrity'] == 'local':
            data = (ROOT/Path(scope).with_suffix('.toml')).read_bytes()
            pkg = tomllib.loads(data.decode())['package']
            require(sha(data) == row['sha256'] and (pkg['name'],pkg['version'],pkg['license']) ==
                    (name,version,row['license']) and crates[scope][name,version] is None, key)
        else:
            require(crates[scope][name,version] == row['integrity'] == row['sha256'], key)
    exclusions()
