"""Inventory unpacked products or ZIP / npm output. Release requires an exact reviewed bill."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import struct
import tarfile
import zipfile
from inputs import exclusions
from guard import ROOT, Guard, enforce, git, require, sha

MOBILE = ('OpenMausBot-LICENSE.txt', 'OpenMausBot-NOTICE.txt','THIRD_PARTY_NOTICES.txt')
SERVER = ('licenses/THIRD_PARTY_NOTICES.txt','THIRD-PARTY-NOTICES.json')
WEB = ('licenses/THIRD_PARTY_NOTICES.txt','licenses/renderer-components.json','novnc-NOTICE.txt','licenses/elkjs.txt')
REQUIRED = {
    'ios': MOBILE + ('ZIPFoundation-LICENSE.txt','PdfSandbox/LICENSE','PdfSandbox/pdfium.wasm'),
    'android': tuple('assets/licenses/'+f for f in MOBILE) + ('assets/third_party/pdfium-8193/LICENSE',),
    'web': WEB, 'site': ('web/notices.txt','THIRD_PARTY_NOTICES.txt'), 'server': SERVER,
    'npm': ('LICENSE','NOTICE','THIRD_PARTY_NOTICES')+SERVER+WEB,
    'desktop': ('app.asar','licenses/Electron-LICENSE','licenses/Electron-LICENSES.chromium.html',
                'licenses/StartupBot-NOTICE.txt','licenses/OpenMausBot-LICENSE.txt',
                'licenses/THIRD_PARTY_NOTICES.txt','server/THIRD-PARTY-NOTICES.json',
                'server/licenses/THIRD_PARTY_NOTICES.txt','ui/licenses/renderer-components.json',
                'ui/licenses/THIRD_PARTY_NOTICES.txt') + WEB,
    'container': ('LICENSE','NOTICE','THIRD_PARTY_NOTICES')+SERVER+WEB,
    'native': ('LICENSE',), 'cloud': ('THIRD_PARTY_NOTICES.txt',)
}


def entries(target):
    if target.is_dir():
        for p in sorted(target.rglob('*')):
            if p.is_symlink():
                require(p.resolve().is_relative_to(target.resolve()), 'External symlink '+str(p))
                yield p.relative_to(target).as_posix(), str(p.readlink()).encode()
            elif p.is_file():
                yield p.relative_to(target).as_posix(), p.read_bytes()
    elif target.suffix.lower() in ('.ipa','.aab','.apk','.zip'):
        with zipfile.ZipFile(target) as archive:
            for item in archive.infolist():
                if not item.is_dir():
                    yield item.filename, archive.read(item)
    elif target.suffix == '.tgz':
        with tarfile.open(target, 'r:gz') as archive:
            for item in archive:
                if not item.isdir():
                    require(item.isfile(), 'Unsupported tar member '+item.name)
                    yield item.name, archive.extractfile(item).read()
    else:
        raise ValueError('Supply a verified extracted payload, ZIP, APK, AAB, IPA or npm tarball')


def asar_files(data):
    # Electron ASAR has two pickle headers followed by the JSON index and packed data.
    header = struct.unpack_from('<I', data, 4)[0]
    size = struct.unpack_from('<I', data, 12)[0]
    require(size <= header-8, 'Invalid ASAR index')
    def visit(index, prefix):
        for name, entry in index.items():
            require(name not in ('.','..') and '/' not in name, 'Invalid ASAR path')
            path = prefix + name
            if 'files' in entry:
                yield from visit(entry['files'],path+'/')
            else:
                require('offset' in entry, 'Unresolved ASAR member ' + path)
                start = 8 + header + int(entry['offset'])
                end = start + entry['size']
                require(8 + header <= start <= end <= len(data), 'Truncated ASAR')
                yield path, data[start:end]
    yield from visit(json.loads(data[16:16+size])['files'],'')


def unpacked(target):
    for name, data in entries(target):
        yield name,data
        if name.lower().endswith('.asar'):
            for sub, contents in asar_files(data):
                yield name+'!/'+sub,contents


def component_report(data):
    report = json.loads(data)
    require(report['schema'] == 1 and report['components'], 'Missing bundle inputs')
    for c in report['components']:
        require(c['name'] and c['version'] and c['files'], 'Incomplete component identity')
        for digest in c['files'].values():
            text = report['texts'][digest]
            require(text.strip() and sha(text.encode()) == digest, 'Missing or corrupted license '+c['name'])
        yield c


def desktop_notices(files, policy):
    roots = [name[:-len('app.asar')] for name in ('Contents/Resources/app.asar', 'resources/app.asar') if name in files]
    require(len(roots) == 1, 'Expected one desktop resources tree')
    root = roots[0]
    mac = root.startswith('Contents/')
    windows = 'StartupBot.exe' in files
    expected = {
        'Electron-LICENSE': '5154e165bd6c2cc0cfbcd8916498c7abab0497923bafcd5cb07673fe8480087d',
        'Electron-LICENSES.chromium.html': ('c971fa90cb787337e9df73773f3b43cd5621f035e53cded439bd927b3b759e0c' if windows
                                            else '7ae82e97b8a60b9d97871e0e11a05285aea2d42bef665f93f6a4f415235839ed'),
        '1password-sdk-LICENSE.txt': policy['notices']['third_party/onepassword-sdk/LICENSE'],
        'native-sources.md': policy['notices']['third_party/native-runtime/README.md'],
        'cua-driver-LICENSE.txt': policy['notices']['third_party/cua-driver/LICENSE.md'],
    }
    if mac or windows or root+'cua-sdk/cua-sdk.mjs' in files:
        for path, digest in policy['notices'].items():
            if path.startswith('third_party/cua-driver/sdk/'):
                expected['cua-sdk/'+Path(path).name] = digest
    if mac:
        expected['cua-sdk/macos-saved-steps.patch'] = policy['notices']['third_party/cua-driver/macos-saved-steps.patch']
    for name, digest in expected.items():
        require(files.get(root+'licenses/'+name) == digest, 'Missing or stale desktop attribution '+name)


def gallery_inputs(policy, product):
    if product not in ('web', 'npm', 'desktop', 'container', 'ios', 'android'):
        return {}
    folder = 'assets/' if product == 'android' else 'animals/'
    files = {folder+'UNICODE-LICENSE.txt': policy['notices']['public/animals/UNICODE-LICENSE.txt'],
             folder+'catalog.json': sha((ROOT/'public/animals/catalog.json').read_bytes())}
    for path, review in policy['reviews'].items():
        if path.startswith('public/animals/') and path.endswith('.png'):
            files[folder+Path(path).name] = review['sha256']
    if product in ('ios', 'android'):
        location = 'animal-library/' if product == 'ios' else folder
        files[location+'words.json'] = policy['reviews']['shared/animal-library/words.json']['sha256']
    return files


def check_gallery(files, policy, product):
    expected = gallery_inputs(policy, product)
    if not expected:
        return
    marker = 'assets/catalog.json' if product == 'android' else 'animals/catalog.json'
    roots = {name[:-len(marker)] for name in files if name == marker or name.endswith('/'+marker)}
    require(roots, 'Missing gallery catalog')
    for prefix in roots:
        for path, digest in expected.items():
            require(files.get(prefix+path) == digest, 'Missing or stale gallery input '+prefix+path)
    # A widget or another bundle must not supply the notice on behalf of the app.
    if product == 'ios':
        require(any('.appex/' not in root for root in roots), 'Missing application gallery')
        for path in files:
            if path == 'animal-library/words.json' or path.endswith('/animal-library/words.json'):
                require(path[:-len('animal-library/words.json')] in roots, 'Missing gallery notice for '+path)


def check(product, target, head, output, release=False):
    guard = Guard()
    excluded_names, excluded_bytes = exclusions()
    files, modules, problems = {}, {}, []
    for name, data in unpacked(target):
        require('..' not in Path(name).parts and not name.startswith('/') and '\\' not in name and name not in files,
                'Ambiguous member '+name)
        digest = sha(data)
        files[name] = digest
        if product == 'android' and (name.lower().endswith('/libbarhopper_v3.so') or
                (name.endswith('.dex') and b'Lcom/google/mlkit/' in data)):
            problems.append('Review Android SDK terms '+name)
        if digest in excluded_bytes:
            problems.append('Unresolved package file '+excluded_bytes[digest]+' at '+name)
        blob = hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
        for why in guard.violations(name, blob, data, False):
            problems.append(name+': '+why)
        if re.search(r'(^|/)(?:android-platform-tools|browser-engine|@cursor/sdk[^/]*|@anthropic-ai/claude-(?:code|agent-sdk)[^/]*)(/|$)',name,re.I):
            problems.append('Unapproved bundled program '+name)
        if re.search(r'(^|/)(openmausbot|mausbot)\.(exe|app|icns|ico|desktop)(/|$)', name,re.I):
            problems.append('Upstream product branding '+name)
        if name.endswith('licenses/elkjs.txt') and digest != guard.policy['notices']['public/licenses/elkjs.txt']:
            problems.append('Stale EPL source instructions '+name)
        # ditto may add AppleDouble ._ sidecars. Inventory and scan them, but
        # only literal basenames are package manifests or legal documents.
        filename = Path(name).name
        if filename in ('THIRD-PARTY-NOTICES.json','renderer-components.json'):
            for c in component_report(data):
                key = c['name']+'@'+c['version']
                if c['name'] in excluded_names:
                    problems.append('Unresolved bundle input '+key)
                modules[key] = c
        if filename == 'package.json':
            pkg = json.loads(data)
            if pkg.get('name') in excluded_names:
                problems.append('Unresolved package '+pkg['name']+' at '+name)
            if re.match(r'^(@cursor/sdk|@anthropic-ai/claude-(?:agent-sdk|code))', pkg.get('name','')):
                problems.append('External-only SDK '+name)
        if filename in ('THIRD_PARTY_NOTICES.txt', 'OpenMausBot-LICENSE.txt', 'OpenMausBot-NOTICE.txt',
                        'ZIPFoundation-LICENSE.txt', 'StartupBot-NOTICE.txt', 'novnc-NOTICE.txt'):
            if product in ('ios','android'):
                original = ('ios/App/Licenses/' if product=='ios' else 'android/app/src/main/assets/licenses/')+Path(name).name
                if name.endswith('ZIPFoundation-LICENSE.txt'):
                    original = 'ios/App/ZIPFoundation-LICENSE.txt'
                if guard.policy['notices'].get(original) != digest:
                    problems.append('Stale mobile notice '+name)
            elif product == 'site':
                if digest != guard.policy['notices']['startupbot-site/web/notices.txt']:
                    problems.append('Stale website credits')
            elif name.endswith('THIRD_PARTY_NOTICES.txt'):
                for path in ('NOTICE','LICENSE','THIRD_PARTY_NOTICES'):
                    if (ROOT/path).read_bytes() not in data:
                        problems.append(name+' omits '+path)
            elif name.endswith(('OpenMausBot-LICENSE.txt','StartupBot-NOTICE.txt','novnc-NOTICE.txt')):
                path = 'public/novnc-NOTICE.txt' if name.endswith('novnc-NOTICE.txt') else ('LICENSE' if name.endswith('LICENSE.txt') else 'NOTICE')
                if digest != guard.policy['notices'][path]:
                    problems.append('Stale attribution '+name)
    check_gallery(files,guard.policy,product)
    if product == 'desktop':
        desktop_notices(files,guard.policy)
    for suffix in REQUIRED[product]:
        if not any((p == suffix or p.endswith('/'+suffix)) and h != sha(b'') for p,h in files.items()):
            problems.append('Missing '+suffix)
    manifest = sha(json.dumps(files,sort_keys=True).encode())
    artifact = manifest
    if target.is_file():
        with target.open('rb') as f:
            artifact = hashlib.file_digest(f,'sha256').hexdigest()
    components = [{'type':'file','name':n,'hashes':[{'alg':'SHA-256','content':v}]} for n,v in sorted(files.items())]
    for key,c in sorted(modules.items()):
        item = {'type':'library','name':c['name'],'version':c['version'],
                'properties':[{'name':'startupbot:notice-sha256','value':h} for h in sorted(c['files'].values())]}
        if c.get('declaredLicense'):
            item['licenses'] = [{'license':{'name':c['declaredLicense']}}]
        components.append(item)
    bom = {'bomFormat':'CycloneDX','specVersion':'1.6','version':1,
           'metadata':{'component':{'type':'application','name':'StartupBot '+product,'version':head,
                                    'hashes':[{'alg':'SHA-256','content':artifact}]}},'components':components}
    encoded = (json.dumps(bom,sort_keys=True,ensure_ascii=False)+'\n').encode()
    output.write_bytes(encoded)
    if release:
        try:
            review = release_review(product,head)
        except (ValueError, subprocess.CalledProcessError):
            review = {}
        if not (review.get('digest') == artifact and review.get('source') == head and
                review.get('bom') == sha(encoded) and review.get('decision') == 'GO' and
                review.get('evidence') and review.get('unresolved') == []):
            problems.append('No exact cleared source, rights review and artifact SBOM for '+product)
    enforce(problems)
    # A blocked inventory still helps investigation, but must never claim approval.
    print(json.dumps(dict(product=product,source=head,files=len(files),packages=len(modules),
                          digest=artifact,manifest=manifest,bom=sha(encoded),commercial=release)))


def release_review(product, head):
    # Approval can land after the build without a circular commit hash.
    policy = json.loads(subprocess.check_output(
        ['git', '-C', ROOT, 'show', 'refs/remotes/origin/main:compliance/policy.json'], stderr=subprocess.PIPE))
    review = policy['releaseProducts'].get(product,{})
    require(review.get('source') == head and review.get('evidence') and review.get('decision') == 'GO'
            and all(re.fullmatch(r'[a-f0-9]{64}', review.get(field, '')) for field in ('bom','digest'))
            and review.get('unresolved') == [], 'Commercial build blocked pending rights review: ' + product)
    return review


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('product',choices=REQUIRED)
    cli.add_argument('target',type=Path)
    cli.add_argument('output',type=Path)
    cli.add_argument('--release',action='store_true')
    args = cli.parse_args()
    check(args.product,args.target,git(ROOT,'rev-parse','HEAD').decode().strip(),args.output,args.release)
