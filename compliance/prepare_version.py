"""Prepare a single routine version PR on a clean branch cut from origin/main."""
import argparse
import json
from guard import (BUILD, FORMAT_RECORD, IOS_BUILD, IOS_PROJECT, IOS_VERSION, ROOT, VERSION,
                   VERSION_FILES, Guard, field, git, require, tree, version_plan)


PUBLISHED_102 = 'ad92bfaddae2f7cb7e1d94ad40b3d65be821fa81'


def prepare(version, build, published, write):
    require(git(ROOT, 'rev-parse', 'HEAD') == git(ROOT, 'rev-parse', 'origin/main'), 'Start at current origin/main')
    require(git(ROOT, 'branch', '--show-current').strip() not in (b'', b'main'), 'Use a dedicated release branch')
    require(not git(ROOT, 'status', '--porcelain'), 'Use a clean worktree')
    entries = tree(ROOT, 'HEAD', *VERSION_FILES)
    require(all(entries[p][0] == '100644' and not (ROOT / p).is_symlink() for p in VERSION_FILES), 'Unsafe input mode')
    before = {p: (ROOT / p).read_bytes() for p in VERSION_FILES}
    require(all(data == git(ROOT, 'cat-file', 'blob', entries[p][1]) for p, data in before.items()), 'Checkout bytes differ')
    ref = git(ROOT, 'rev-parse', '--verify', '--end-of-options', published + '^{commit}').decode().strip()
    prior = json.loads(git(ROOT, 'show', ref + ':' + FORMAT_RECORD))
    prior_project = git(ROOT, 'show', ref + ':' + IOS_PROJECT)
    require(field(prior_project, IOS_VERSION, VERSION) == prior['version'].encode(),
            'Previous release versions differ')
    prior_build = field(prior_project, IOS_BUILD, BUILD)
    require(BUILD.fullmatch(build.encode()) and int(build) > int(prior_build),
            'Increase iOS build beyond verified previous release')
    current = json.loads(before[FORMAT_RECORD])
    if current['version'] == '1.0.3':
        require(ref == PUBLISHED_102 and prior_build == b'26', 'Expected the published 1.0.2 source and build')
    require(all(current[k] == prior[k] for k in ('reads', 'writes')), 'Review the data format transition separately')
    plan = version_plan(before, version.encode(), build.encode(), prior['version'].encode(), Guard().policy,
                        committed_base=(ROOT, entries))
    print('Previous release', prior['version'], ref)
    for name, data in plan.items():
        print('Write' if write else 'Would write', name)
        if write:
            (ROOT / name).write_bytes(data)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('version')
    cli.add_argument('build')
    cli.add_argument('--published', required=True, help='Verified previous release tag or commit')
    cli.add_argument('--write', action='store_true')
    args = cli.parse_args()
    prepare(args.version, args.build, args.published, args.write)
