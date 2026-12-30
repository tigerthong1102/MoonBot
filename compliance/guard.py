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
PROJECT_INPUT = re.compile(
    r'package(?:-lock)?\.json|pnpm-(?:lock|workspace)\.yaml|yarn\.lock|Cargo\.(?:toml|lock)|'
    r'go\.(?:mod|sum)|requirements(?:[-.][\w-]+)?\.txt|pyproject\.toml|Package\.(?:swift|resolved)|'
    r'(?:Podfile|Gemfile)(?:\.lock)?|pom\.xml|(?:build|settings)\.gradle(?:\.kts)?|'
    r'gradle(?:-wrapper)?\.properties|libs\.versions\.toml|Dockerfile(?:\.[\w-]+)?|'
    r'electron-builder(?:\.[\w-]+)?\.(?:ya?ml|json|cjs|mjs|js|ts)')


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


PRODUCT_MANIFESTS = {
    'package.json': b'  "version": "%s",',
    'android/app/build.gradle.kts': b'private val appVersionName = "%s"',
}
IOS_PROJECT = 'ios/project.yml'
FORMAT_RECORD = 'server/data-format-released.json'
VERSION_FILES = {*PRODUCT_MANIFESTS, IOS_PROJECT, FORMAT_RECORD}
VERSION = re.compile(rb'[1-9][0-9]?(?:\.(?:0|[1-9][0-9]?)){2}')
BUILD = re.compile(rb'[1-9][0-9]{0,8}')
IOS_VERSION = b'    MARKETING_VERSION: "%s"'
IOS_BUILD = b'    CURRENT_PROJECT_VERSION: "%s"'


def field(data, template, pattern):
    start, end = template.split(b'%s')
    matches = [line[len(start):] for line in data.split(b'\n') if line.startswith(start)]
    require(len(matches) == 1 and matches[0].endswith(end), 'Missing or duplicate version field')
    value = matches[0].removesuffix(end)
    require(pattern.fullmatch(value) and data.count(template % value) == 1, 'Invalid version field')
    return value


def manifest_terms(name, text):
    if name in ('Cargo.toml', 'pyproject.toml'):
        import tomllib

        def terms(value, path=()):
            if isinstance(value, list):
                for i, child in enumerate(value):
                    yield from terms(child, (*path, i))
            elif isinstance(value, dict):
                for key, child in value.items():
                    if re.search(r'licen[sc]e|copyright|publish', key, re.I):
                        yield (*path, key), child
                    else:
                        yield from terms(child, (*path, key))

        return dict(terms(tomllib.loads(text)))
    return [line for line in text.splitlines() if re.search(
        r'licen[sc]e|copyright|signing|keystore|versionName|versionCode|keyAlias|keyPassword|storePassword', line, re.I)]


def project_input(repo, path, data, mode, baseline):
    if baseline is None or mode != '100644' or '\\' in path:
        return False
    directory, _, name = path.rpartition('/')
    if not PROJECT_INPUT.fullmatch(name) or SENSITIVE.search(directory + '/_'):
        return False
    if any(segment.casefold().rstrip(' .') in {'vendor', 'third_party', 'third-party', 'licenses', 'jnilibs'}
           for segment in directory.split('/')):
        return False
    if b'\0' in data or RESTRICTED.search(data):
        return False
    prior = baseline.get(path)
    if prior and prior[0] != '100644':
        return False
    try:
        text = data.decode('utf-8')
        before = git(repo, 'cat-file', 'blob', prior[1]) if prior else b''
        if b'\0' in before:
            return False
        if name == 'package.json' or path in PRODUCT_MANIFESTS:
            if name == 'package.json':
                old, new = json.loads(before if prior else b'{}'), json.loads(text)
                if not isinstance(new, dict) or not isinstance(old, dict):
                    return False
                if any(old.get(k) != new.get(k) for k in ('license', 'licenses', 'copyright')):
                    return False
                if old.get('private') is True and new.get('private') is not True:
                    return False
            if path in PRODUCT_MANIFESTS:
                template = PRODUCT_MANIFESTS[path]
                version = field(before, template, VERSION)
                if field(data, template, VERSION) != version:
                    return False
                if name == 'package.json' and new.get('version') != version.decode():
                    return False
        return name == 'package.json' or manifest_terms(name, before.decode('utf-8')) == manifest_terms(name, text)
    except (ImportError, ValueError, RecursionError):
        return False


def version_plan(before, new, build, published, policy, *, committed_base=None):
    def number(value):
        require(VERSION.fullmatch(value), 'Expected canonical product version')
        return tuple(map(int, value.split(b'.')))

    old = field(before['package.json'], PRODUCT_MANIFESTS['package.json'], VERSION)
    expected_published = b'1.0.2' if old in (b'1.0.1', b'1.0.3') else old
    require(published == expected_published, 'Unexpected previous version')
    require(max(number(old), number(published)) < number(new), 'Expected a newer release')
    result = {}
    for path, template in PRODUCT_MANIFESTS.items():
        original = before[path]
        require(field(original, template, VERSION) == old, 'Manifest versions differ')
        if committed_base is not None:
            repo, entries = committed_base
            mode, oid = entries[path]
            require(mode == '100644' and original == git(repo, 'cat-file', 'blob', oid),
                    'Manifest differs from committed base')
        else:
            review = policy['reviews'].get(path, {})
            require(review.get('evidence') and review.get('category') in policy['allowedAfterReview'],
                    'Missing input review')
            anchor = review.get('versionAnchor', '').encode('ascii')
            require(VERSION.fullmatch(anchor) and sha(original.replace(template % old, template % anchor)) == review.get('sha256'),
                    'Manifest differs from reviewed bytes')
        result[path] = original.replace(template % old, template % new)

    project = before[IOS_PROJECT]
    require(field(project, IOS_VERSION, VERSION) == old, 'iOS version differs')
    prior_build = field(project, IOS_BUILD, BUILD)
    minimum_build = max(int(prior_build), 26 if old == b'1.0.1' else 0)
    require(BUILD.fullmatch(build) and int(build) > minimum_build, 'Increase iOS build')
    result[IOS_PROJECT] = project.replace(IOS_VERSION % old, IOS_VERSION % new).replace(
        IOS_BUILD % prior_build, IOS_BUILD % build)

    record = json.loads(before[FORMAT_RECORD])
    require(set(record) in ({'version', 'writes', 'reads'}, {'version', 'writes', 'reads', 'published'}),
            'Review new data format fields separately')
    if 'published' in record:
        require(set(record['published']) == {'version', 'writes', 'reads'}, 'Unexpected publication fields')
    require(record['version'] == old.decode(), 'Data format version differs')
    current = {key: record[key] for key in ('version', 'writes', 'reads')}
    if old == b'1.0.3':
        levels = {'writes': 1, 'reads': 2}
        require(prior_build == b'27' and record.get('published') == dict(levels, version='1.0.2')
                and all(type(row[key]) is int and row[key] == value
                        for row in (current, record['published']) for key, value in levels.items()),
                'Review the unpublished 1.0.3 baseline separately')
    expected = dict(current, version=new.decode(), published=dict(current, version=published.decode()))
    result[FORMAT_RECORD] = (json.dumps(expected, indent=2) + '\n').encode()
    return result


def version_inputs(repo, previous, current, policy):
    changed = {path for path in previous.keys() | current.keys() if previous.get(path) != current.get(path)}
    if changed != VERSION_FILES:
        return ()
    for entries in (previous, current):
        if any(entries.get(path, (None,))[0] != '100644' for path in changed):
            return ()

    def read(entries):
        return {path: git(repo, 'cat-file', 'blob', entries[path][1]) for path in changed}

    try:
        after = read(current)
        new = field(after['package.json'], PRODUCT_MANIFESTS['package.json'], VERSION)
        build = field(after[IOS_PROJECT], IOS_BUILD, BUILD)
        published = json.loads(after[FORMAT_RECORD])['published']['version'].encode('ascii')
        if version_plan(read(previous), new, build, published, policy, committed_base=(repo, previous)) == after:
            return tuple(PRODUCT_MANIFESTS)
    except (ValueError, KeyError, TypeError, AttributeError):
        pass
    return ()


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

    def violations(self, path, oid, data, changed, mode='100644', *, historical_commit=None, source_reviews=None,
                   version_only=(), project_file=False):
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
        if changed and not project_file and (SENSITIVE.search(path) or b'\0' in data[:8192] or RESTRICTED.search(data)):
            # The earlier legal document pin remains authoritative until a separate review.
            reviews = self.policy['reviews'] if source_reviews is None else source_reviews
            review = reviews.get(path, {})
            # An older reviewed input may occur in a PR's history. Never accept it at the tip or on import.
            if historical_commit and source_reviews is None and review.get('sha256') != sha(data):
                review = self.policy.get('historicalReviews', {}).get(historical_commit, {}).get(path, {})
            if path not in version_only and self.policy['notices'].get(path) != sha(data) and not (review.get('sha256') == sha(data) and review.get('evidence')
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

    def scan(self, repo, entries, previous, pre=False, *, historical_commit=None, source_reviews=None, project_base=None):
        require(pre or source_reviews is None, 'Import reviews cannot authorize a product tree')
        version_only = () if pre or historical_commit else version_inputs(repo, previous, entries, self.policy)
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
                routine = (changed and source_reviews is None and path not in self.policy['notices']
                           and project_input(repo, path, data, entries[path][0], project_base))
                for issue in self.violations(path, oid, data, changed, entries[path][0],
                                             historical_commit=historical_commit, source_reviews=source_reviews,
                                             version_only=version_only, project_file=routine):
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
                if project_base is not None and path not in PRODUCT_MANIFESTS and path not in self.policy['notices']:
                    mode, oid = previous[path]
                    if mode == '100644' and project_input(repo, path, git(repo, 'cat-file', 'blob', oid), mode, project_base):
                        continue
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
        # A merge followed by deletion still redistributes the new ancestors.
        commits = git(repo, 'rev-list', '--parents', head, '^'+base).decode().splitlines()
        vendors = {r['vendor']: r for r in self.policy['imports'].values()
                   if r.get('vendor') and r.get('plan') and r.get('evidence')}
        incoming = {line.split()[0] for line in commits}
        importing = incoming.intersection(vendors) or incoming.intersection(self.policy['imports'])
        project_base = None if importing or version_inputs(repo, previous, current, self.policy) else previous
        issues = self.scan(repo, current, previous, project_base=project_base)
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
                    repo, extra, {}, True, historical_commit=commit, source_reviews=vendors.get(commit, {}).get('reviews'),
                    project_base=project_base))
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
