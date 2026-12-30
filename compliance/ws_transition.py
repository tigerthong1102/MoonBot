"""Apply the owner's one-time ws decision to the legacy source check for PR #732."""
from pathlib import Path
import sys


BASE = '21e08f23ac11a5e71470b9db5a05aeae31a740e2'
INPUTS = {
    'package.json': '87239c8ba6b8991d304d361e5bd5f67a643e4e6f43aaecf1295eb88c801cc42e',
    'pnpm-lock.yaml': '222806bfdff625cfbc46d68f0e49f892161a65ef7f29b660bca4e9e02eae2140',
    'relay/package.json': 'dc385ca74fae22be8dfe4e585a93ca10ae5a185c5ba2f0dfa7c117a278399184',
    'relay/pnpm-lock.yaml': 'a162ad34c2ccfa91d1e0bd889043f5f5ea0f8547fec8d62668e6bca8c5a8c05e',
}


def check(legacy, repo, base, head):
    legacy.require(base == BASE, 'Unexpected transition base')
    guard = legacy.Guard()
    entries = legacy.tree(repo, head, *INPUTS)
    original = legacy.tree(repo, base, *INPUTS)
    for commit in legacy.git(repo, 'rev-list', head, '^' + base).decode().splitlines():
        snapshot = legacy.tree(repo, commit, *INPUTS)
        legacy.require(snapshot == original or snapshot == entries, 'Unexpected ws history at ' + commit)
    for path, digest in INPUTS.items():
        mode, oid = entries[path]
        legacy.require(mode == '100644' and legacy.sha(legacy.git(repo, 'cat-file', 'blob', oid)) == digest,
                       'Unexpected ws transition input ' + path)
        guard.policy['reviews'][path] = {
            'category': 'C', 'sha256': digest,
            'evidence': 'PR #732. Independently checked ws 8.23.0 to 8.23.2, npm SHA-512, unchanged MIT '
                        'license, same 19 archive paths and no new install hooks or runtime dependencies.',
        }
    legacy.enforce(guard.post(repo, base, head))


if __name__ == '__main__':
    trusted, base, head = sys.argv[1:]
    sys.path.insert(0, str(Path(trusted).resolve() / 'compliance'))
    import guard

    check(guard, '.', base, head)
    print('Source checks passed with the four audited ws 8.23.2 inputs.')
