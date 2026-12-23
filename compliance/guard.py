"""Read immutable Git objects. Never execute files from the proposed upstream."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
POLICY = ROOT / 'compliance/policy.json'
SENSITIVE = re.compile(
    r'(^|/)(?:(?:licen[sc](?:e|ing)(?:$|[. _-](?:txt|md|rst|html|apache|mit|bsd|mpl|gpl))|copying|notice(?:$|\.md)|patents|copyright|third.party|cla\.|contributing\.|dockerfile|'
    r'package(?:-lock)?\.json|pnpm-|yarn\.lock|cargo\.|go\.(?:mod|sum)|requirements|pyproject|'
    r'package\.(?:swift|resolved)|podfile|gemfile|pom\.xml|gradle|build\.gradle|settings\.gradle|'
    r'libs\.versions|\.gitmodules|electron-builder)[^/]*|(?:vendor|third.party|licenses|jniLibs)/.*)$|'
    r'(^|/)(?:LICEN[CS]E|NOTICE|COPYING|LICENSING)(?:[. _-].*)?$|'
    r'\.(?:dll|so|exe|dylib|node|jar|aar|wasm|zip|tgz|gz|woff2?|otf|ttf|apk|aab|ipa|onnx|gguf)$', re.I)
RESTRICTED = re.compile(
    rb'(?:^[ \t/*#-]*SPDX-License-Identifier[:]\s*(?!Apache-2\.0\s*$|MIT\s*$|BSD-[23]-Clause\s*$|ISC\s*$)\S+|'
    rb'non[- ]?commercial (?:use|only)|commercial use (?:is )?(?:forbidden|prohibited)|'
    rb'under (?:the )?OpenMausBot Enterprise Licen[cs]e|business source licen[cs]e|'
    rb'license\s*["\x27]?\s*:\s*["\x27](?:UNLICENSED|proprietary|unknown)|'
    rb'(?:import|require|from|entryPoints?|copyFileSync|\bCOPY\b)[^\n]{0,120}[/\\"]enterprise[/\\])', re.I | re.M)
SOURCE = re.compile(r'\.(?:[cm]?[jt]sx?|swift|py|kt|rs|java|cs|cpp|go|html)$', re.I)


def require(ok, why):
    if not ok:
        raise ValueError(why)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def git(repo, *args):
    return subprocess.check_output(['git', '-C', repo, *args])


def tree(repo, ref, *paths):
    records = {}
    for entry in git(repo, '--literal-pathspecs', 'ls-tree', '-rz', '--full-tree', ref, '--', *paths).split(b'\0'):
        if entry:
            meta, path = entry.split(b'\t', 1)
            mode, _, oid = meta.decode().split()
            records[path.decode()] = (mode, oid)
    return records


def blobs(repo, ids):
    with subprocess.Popen(['git', '-C', repo, 'cat-file', '--batch'], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE) as proc:
        for oid in ids:
            proc.stdin.write((oid + '\n').encode())
            proc.stdin.flush()
            header = proc.stdout.readline().split()
            require(len(header) == 3 and header[1] == b'blob', 'Missing blob ' + oid)
            data = proc.stdout.read(int(header[2]))
            require(proc.stdout.read(1) == b'\n', 'Truncated blob')
            yield oid, data
        proc.stdin.close()
        require(proc.wait() == 0, 'Object read failed')


def windows(data, step=1):
    words = re.findall(rb'[A-Za-z_$0-9]{2,}', data.lower())
    for i in range(0, len(words)-15, step):
        yield sha(b' '.join(words[i:i+16]))[:24]


def denied_path(path, policy):
    normalized = path.replace('\\', '/').casefold()
    return (any(p.rstrip(' .') in policy['denySegments'] for p in normalized.split('/'))
            or normalized in policy['denyPaths'])


class Guard:
    def __init__(self, root=ROOT):
        self.policy = p = json.loads((root / 'compliance/policy.json').read_text())
        old = (root / p['exclusions']).read_bytes()
        fp = (root / 'compliance/enterprise-fingerprints.json').read_bytes()
        require(sha(old) == p['exclusionsSha256'] and sha(fp) == p['fingerprintsSha256'], 'Evidence changed')
        self.forbidden = {item['blob'] for item in json.loads(old)['exclusions']}
        self.forbidden.update(h for values in p['enterpriseHistory'].values() for h in values)
        artwork = (root / 'compliance/upstream-artwork.json').read_bytes()
        require(sha(artwork) == p['artworkSha256'], 'Artwork evidence changed')
        marks = json.loads(artwork)
        self.forbidden.update(marks)
        self.shapes = {h for meta in marks.values() for h in meta.get('shapeSha256', {}).values()}
        self.fingerprints = {h for values in json.loads(fp).values() for h in values}

    def violations(self, path, oid, data, changed, mode='100644', *, historical_commit=None, source_reviews=None):
        if denied_path(path, self.policy) or oid in self.forbidden:
            yield 'excluded path or blob'
        # Bundlers inline SVG paths in renamed chunks. Scan the geometry independently of its wrapper.
        if b'M' in data and b'C' in data:
            for path_data in re.finditer(rb'M[0-9.-][0-9 .,MCZ\t\r\n-]{70,}', data):
                if sha(re.sub(rb'[\s,]', b'', path_data.group())) in self.shapes:
                    yield 'excluded upstream avatar geometry'
                    break
        if mode not in ('100644', '100755'):
            yield 'unreviewed link or submodule'
        if data.startswith(b'version https://git-lfs.github.com/spec/v1'):
            yield 'unresolved LFS pointer'
        if SOURCE.search(path) and re.search(rb'(?:from|import|require)\s*[(]?\s*["\x27][^"\x27]*[/\\]enterprise[/\\]', data):
            yield 'restricted import'
        if changed and (SENSITIVE.search(path) or b'\0' in data[:8192] or RESTRICTED.search(data)):
            # The earlier legal document pin remains authoritative until a separate review.
            reviews = self.policy['reviews'] if source_reviews is None else source_reviews
            review = reviews.get(path, {})
            # An older reviewed input may occur in a PR's history. Never accept it at the tip or on import.
            if historical_commit and source_reviews is None and review.get('sha256') != sha(data):
                review = self.policy.get('historicalReviews', {}).get(historical_commit, {}).get(path, {})
            if self.policy['notices'].get(path) != sha(data) and not (review.get('sha256') == sha(data) and review.get('evidence')
                    and review.get('category') in self.policy['allowedAfterReview']):
                yield 'license, binary, third-party or dependency review required'
        if b'\0' not in data[:8192] and (SOURCE.search(path) or changed or len(data) < 200000):
            hits = set()
            for h in windows(data):
                if h in self.fingerprints:
                    hits.add(h)
                    if len(hits) >= 4:
                        yield 'possible restricted derivative'
                        break

    def scan(self, repo, entries, previous, pre=False, *, historical_commit=None, source_reviews=None):
        require(pre or source_reviews is None, 'Import reviews cannot authorize a product tree')
        findings = []
        by_oid = {}
        for path, (mode, oid) in entries.items():
            if mode == '160000':
                findings.append(path + ': unreviewed submodule')
            else:
                by_oid.setdefault(oid, []).append(path)
        for oid, data in blobs(repo, by_oid):
            for path in by_oid[oid]:
                changed = previous.get(path) != entries[path]
                for issue in self.violations(path, oid, data, changed, entries[path][0],
                                             historical_commit=historical_commit, source_reviews=source_reviews):
                    findings.append(path + ': ' + issue)
        if not pre:
            for path, digest in self.policy['notices'].items():
                actual = sha(git(repo, 'cat-file', 'blob', entries[path][1])) if path in entries else None
                review = self.policy['reviews'].get(path, {})
                if actual != digest and not (actual and review.get('action') == 'replace-notice'
                        and review.get('sha256') == actual and review.get('evidence')
                        and review.get('category') in self.policy['allowedAfterReview']):
                    findings.append(path + ': required notice missing or stale')
        for path in previous.keys() - entries.keys():
            if SENSITIVE.search(path) and self.policy['reviews'].get(path, {}).get('action') != 'reviewed-deletion':
                findings.append(path + ': deletion requires review')
        return findings

    def presync(self, repo, plan):
        p = self.policy
        pin = plan['upstream_sha']
        require(re.fullmatch('[0-9a-f]{40}', pin), 'Expected an immutable upstream commit')
        original = tree(repo, pin)
        require(git(repo, 'rev-parse', pin+'^{tree}').decode().strip() == plan['upstream_tree'], 'Tree mismatch')
        previous = tree(repo, p['previousOriginal'])
        kept = original.copy()
        for row in plan['exclusions']:
            require(row['reason'].strip() and kept.pop(row['path'])[1] == row['blob'], 'Invalid exclusion')
        for path, (_, oid) in original.items():
            if denied_path(path, p):
                self.forbidden.add(oid)
                if SOURCE.search(path):
                    self.fingerprints.update(windows(git(repo, 'cat-file', 'blob', oid), 8))
        changes = git(repo, 'diff', '-l20000', '-M', '-C', '--find-copies-harder', '--name-status',
                      p['previousOriginal'], pin)
        digest = sha(json.dumps(plan, sort_keys=True).encode())
        review = p['imports'].get(pin, {})
        approved = pin == p['audited'] and review.get('plan') == digest and review.get('evidence')
        source_reviews = review.get('reviews') if approved else None
        issues = self.scan(repo, kept, {k:v for k,v in previous.items() if k in kept or k not in original},
                           True, source_reviews=source_reviews)
        if pin != p['audited']:
            issues.append('Unaudited upstream SHA ' + pin)
        for path, oid in p['upstreamDocuments'].items():
            if original.get(path, (None, None))[1] != oid:
                issues.append('Changed upstream terms or notices: ' + path)
        for path in ['LICENSE','NOTICE','LICENSING.md']:
            if path not in kept:
                issues.append('Missing upstream document: ' + path)
        if review.get('plan') != digest or not review.get('evidence'):
            issues.append('No reviewed import for ' + pin + ', plan ' + digest)
        print(json.dumps({'pin':pin,'changed':len(changes.splitlines()),'diffSha256':sha(changes),
                          'excluded':len(original)-len(kept),'kept':len(kept)}))
        return issues

    def post(self, repo, base, head):
        # Compare commit IDs even when CI checked out a synthetic merge as HEAD.
        base, head = (git(repo, 'rev-parse', '--verify', '--end-of-options', ref+'^{commit}').decode().strip()
                      for ref in (base, head))
        previous = tree(repo, base)
        current = tree(repo, head)
        issues = self.scan(repo, current, previous)
        # A merge followed by deletion still redistributes the new ancestors.
        commits = git(repo, 'rev-list', '--parents', head, '^'+base).decode().splitlines()
        vendors = {r['vendor']: r for r in self.policy['imports'].values()
                   if r.get('vendor') and r.get('plan') and r.get('evidence')}
        source_paths = sorted({path for r in vendors.values() for path in r.get('reviews', {})})
        for line in commits:
            commit, *parents = line.split()
            author = git(repo, 'show', '-s', '--format=%an', commit).decode().strip()
            if len(parents) == 1 and author not in self.policy['projectAuthors']:
                reviewed = any(r.get('vendor') == commit and r.get('evidence') for r in self.policy['imports'].values())
                if not reviewed and not self.policy.get('contributions', {}).get(commit):
                    issues.append('Document contribution or import provenance ' + commit)
            if not parents:
                issues.append('Unrelated history ' + commit)
                continue
            if len(parents) > 1 and not (commit == head and parents[0] == base and len(parents) == 2):
                for parent in parents[1:]:
                    if subprocess.run(['git','-C',repo,'merge-base','--is-ancestor',parent,base]).returncode:
                        if not any(r.get('vendor') == parent for r in self.policy['imports'].values()):
                            issues.append('Unreviewed merge parent ' + parent)
            if commit == head:
                continue
            delta = git(repo,'diff-tree','-r','--no-commit-id','--no-abbrev','--no-renames','--raw','-z',parents[0],commit).split(b'\0')
            extra = {}
            for meta, path in zip(delta[0::2],delta[1::2]):
                _, mode, _, oid, action = meta.decode().split()
                path = path.decode()
                if action != 'D' and current.get(path) != (mode,oid):
                    extra[path] = (mode,oid)
            # An inherited dependency still requires product approval outside the exact vendor commit.
            if source_paths and commit not in vendors:
                for path, entry in tree(repo, commit, *source_paths).items():
                    if entry != previous.get(path) and entry != current.get(path):
                        extra[path] = entry
            if extra:
                issues.extend(commit + ' ' + issue for issue in self.scan(
                    repo, extra, {}, True, historical_commit=commit, source_reviews=vendors.get(commit, {}).get('reviews')))
        return issues


def enforce(issues):
    for issue in issues:
        print(json.dumps(issue), file=sys.stderr)
    require(not issues, f'{len(issues)} unresolved items. Import or release blocked.')


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('mode', choices=['pre','post','watch'])
    cli.add_argument('--repo', default='.')
    cli.add_argument('--base')
    cli.add_argument('--head', default='HEAD')
    cli.add_argument('--plan', type=Path)
    args = cli.parse_args()
    guard = Guard()
    if args.mode == 'watch':
        pin = git(args.repo, 'rev-parse', args.head).decode().strip()
        plan = dict(upstream_sha=pin, upstream_tree=git(args.repo, 'rev-parse', pin+'^{tree}').decode().strip(),
                    exclusions=json.loads((ROOT/guard.policy['exclusions']).read_text())['exclusions'])
        current = tree(args.repo, pin)
        plan['exclusions'] = [r for r in plan['exclusions'] if current.get(r['path'],('',None))[1] == r['blob']]
        enforce(guard.presync(args.repo, plan))
    elif args.mode == 'pre':
        enforce(guard.presync(args.repo, json.loads(args.plan.read_text())))
    else:
        enforce(guard.post(args.repo, args.base or guard.policy['sourceBaseline'], args.head))
    print('Source checks passed. Commercial eligibility is checked separately.')
