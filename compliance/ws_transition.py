"""Apply the owner's one-time ws decision to the legacy source check for PR #732."""
from pathlib import Path
import sys


BASE = '21e08f23ac11a5e71470b9db5a05aeae31a740e2'
PUBLISHED = '5130b57193cfdb40dfb4075391ae0ad8040c9bc6'
PREVIOUS = {
    'package.json': '87239c8ba6b8991d304d361e5bd5f67a643e4e6f43aaecf1295eb88c801cc42e',
    'pnpm-lock.yaml': '222806bfdff625cfbc46d68f0e49f892161a65ef7f29b660bca4e9e02eae2140',
    'relay/package.json': 'dc385ca74fae22be8dfe4e585a93ca10ae5a185c5ba2f0dfa7c117a278399184',
    'relay/pnpm-lock.yaml': 'a162ad34c2ccfa91d1e0bd889043f5f5ea0f8547fec8d62668e6bca8c5a8c05e',
}
INPUTS = {
    'package.json': '01ac0f25b6a4a1a910b2f5226c608cd30d868e196008901304a6973c300c49c0',
    'pnpm-lock.yaml': '17890de0c757f94694facbc66ca5e3cae3e529185eae99d2ad288d9a8e77a847',
    'relay/package.json': '1e8e3a948c48a30166f4c65eee7f66c4a8bf02a724d1a95db4f20b1b939c8f5f',
    'relay/pnpm-lock.yaml': '6f8faa305c55e2da4a88245dfa51429f90c531f913e119a1101f099ab40b86e0',
}


def check(legacy, repo, base, head):
    legacy.require(base == BASE, 'Unexpected transition base')
    guard = legacy.Guard()
    entries = legacy.tree(repo, head, *INPUTS)
    original = legacy.tree(repo, base, *INPUTS)
    previous = published = None
    for commit in legacy.git(repo, 'rev-list', head, '^' + base).decode().splitlines():
        snapshot = legacy.tree(repo, commit, *INPUTS)
        if snapshot == original or snapshot == entries:
            continue
        if previous is None:
            published = set(legacy.git(repo, 'rev-list', PUBLISHED, '^' + base).decode().splitlines())
            legacy.require(snapshot.keys() == PREVIOUS.keys(), 'Incomplete ws history at ' + commit)
            for path, digest in PREVIOUS.items():
                mode, oid = snapshot[path]
                legacy.require(mode == '100644' and legacy.sha(legacy.git(repo, 'cat-file', 'blob', oid)) == digest,
                               'Unexpected ws history at ' + commit)
            previous = snapshot
        legacy.require(snapshot == previous and commit in published, 'Unexpected ws history at ' + commit)
        history = guard.policy.setdefault('historicalReviews', {}).setdefault(commit, {})
        for path, digest in PREVIOUS.items():
            history.setdefault(path, {
                'category': 'C', 'sha256': digest,
                'evidence': 'Verified ws 8.23.2 npm archive and MIT license at the original update.',
            })
    legacy.require(entries.keys() == INPUTS.keys(), 'Incomplete ws transition')
    for path, digest in INPUTS.items():
        mode, oid = entries[path]
        legacy.require(mode == '100644' and legacy.sha(legacy.git(repo, 'cat-file', 'blob', oid)) == digest,
                       'Unexpected ws transition input ' + path)
        guard.policy['reviews'][path] = {
            'category': 'C', 'sha256': digest,
            'evidence': 'Verified ws 8.23.0 through 8.23.4, npm SHA-512, unchanged MIT '
                        'license, same 19 archive paths and no new install hooks or runtime dependencies.',
        }
    legacy.enforce(guard.post(repo, base, head))


if __name__ == '__main__':
    trusted, base, head = sys.argv[1:]
    sys.path.insert(0, str(Path(trusted).resolve() / 'compliance'))
    import guard

    check(guard, '.', base, head)
    print('Source checks passed with the four audited ws 8.23.4 inputs.')
