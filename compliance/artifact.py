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
from msix import check_msix, check_store_identity, reject_links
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


def unpacked(target, physical=None):
    for name, data in entries(target):
        if physical is not None:
            physical[name] = sha(data)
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


DESKTOP_FORMATS = {
    'darwin-arm64': ('dmg', 'zip'), 'darwin-x64': ('dmg', 'zip'),
    'win32-arm64': ('exe','msix'), 'win32-x64': ('exe','msix'),
    'linux-x64': ('deb', 'rpm', 'AppImage'),
}


DESKTOP_BINARIES = {
    'darwin': 'Contents/MacOS/StartupBot', 'win32': 'StartupBot.exe', 'linux': 'startupbot',
}


def verify_architecture(platform, data):
    system, arch = platform.split('-')
    if system == 'darwin':
        cpu = 0x0100000c if arch == 'arm64' else 0x01000007
        valid = data.startswith(struct.pack('<II', 0xfeedfacf, cpu))
    elif system == 'win32':
        cpu = 0xaa64 if arch == 'arm64' else 0x8664
        pos = int.from_bytes(data[60:64], 'little')
        valid = (data.startswith(b'MZ') and pos >= 64 and
                 data[pos:pos+6] == struct.pack('<4sH', b'PE', cpu))
    else:
        valid = data.startswith(b'\x7fELF\x02\x01') and data[18:20] == struct.pack('<H', 62)
    require(valid, 'Unexpected StartupBot executable architecture for '+platform)


def desktop_package(platform, installer):
    require(platform in DESKTOP_FORMATS and installer is not None, 'Specify desktop target and package file')
    kind = installer.suffix[1:]
    require(kind in DESKTOP_FORMATS[platform], 'Invalid package format for '+platform)
    require(installer.is_file() and not installer.is_symlink() and installer.stat().st_size > 0,
            'Expected a local package file')
    with installer.open('rb') as stream:
        return kind, hashlib.file_digest(stream, 'sha256').hexdigest()


def check(product, target, head, output, release=False, desktop_target=None, installer=None):
    details = {}
    kind = binary = None
    if desktop_target is not None or installer is not None or (release and product == 'desktop'):
        require(product == 'desktop', 'Desktop options require a desktop product')
        kind, package_digest = desktop_package(desktop_target, installer)
        require(target.is_dir(), 'Review an installed desktop directory')
        binary = DESKTOP_BINARIES[desktop_target.split('-')[0]]
        require(installer.resolve() != output.resolve(), 'The inventory cannot replace the installer')
        details = dict(desktopTarget=desktop_target, format=kind, packageSha256=package_digest)

    physical = {} if kind == 'msix' else None
    if physical is not None:
        require(not output.resolve().is_relative_to(target.resolve()), 'Write the MSIX inventory outside the payload')
        reject_links(target)
    guard = Guard()
    excluded_names, excluded_bytes = exclusions()
    files, modules, problems = {}, {}, []
    for name, data in unpacked(target, physical):
        require('..' not in Path(name).parts and not name.startswith('/') and '\\' not in name and name not in files,
                'Ambiguous member '+name)
        digest = sha(data)
        files[name] = digest
        if name == binary:
            verify_architecture(desktop_target, data)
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
    if physical is not None:
        identity = check_msix(installer, desktop_target, physical, package_digest)
        details['msixIdentity'] = identity
        if release:
            check_store_identity(identity)
    check_gallery(files,guard.policy,product)
    if product == 'desktop':
        desktop_notices(files,guard.policy)
    for suffix in REQUIRED[product]:
        if not any((p == suffix or p.endswith('/'+suffix)) and h != sha(b'') for p,h in files.items()):
            problems.append('Missing '+suffix)
    if binary and binary not in files:
        problems.append('Missing desktop executable '+binary)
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
            approved = release_review(product, head, desktop_target, kind)
            if kind == 'msix':
                release_review(product, head, desktop_target, 'sign')
            verify_review(approved, artifact, sha(encoded), details.get('packageSha256'), details.get('msixIdentity'))
        except (ValueError, subprocess.CalledProcessError):
            problems.append('No exact cleared source, rights review and artifact SBOM for '+product)
    enforce(problems)
    # A blocked inventory still helps investigation, but must never claim approval.
    print(json.dumps(dict(product=product,source=head,files=len(files),packages=len(modules),
                          digest=artifact,manifest=manifest,bom=sha(encoded),commercial=release,**details)))


def verify_review(review, digest, bom, package_digest, msix_identity=None):
    require(review['digest'] == digest and review['bom'] == bom, 'Payload or inventory changed')
    if package_digest is not None:
        require(review.get('packageSha256') == package_digest, 'Installer changed')
    if msix_identity is not None:
        require(review.get('msixIdentity') == msix_identity, 'Review does not match MSIX identity')


def release_review(product, head, desktop_target=None, kind=None):
    # Approval can land after the build without a circular commit hash.
    policy = json.loads(subprocess.check_output(
        ['git', '-C', ROOT, 'show', 'refs/remotes/origin/main:compliance/policy.json'], stderr=subprocess.PIPE))
    review = policy['releaseProducts'].get(product,{})
    if product == 'desktop':
        require(desktop_target in DESKTOP_FORMATS and kind in ('sign', *DESKTOP_FORMATS[desktop_target]),
                'Desktop review requires a target and a stage or format')
        # Approval to sign an internal candidate never authorizes distribution.
        review = review.get(desktop_target, {}).get(kind, {})
    else:
        require(desktop_target is None and kind is None, 'Unexpected desktop options')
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
    cli.add_argument('--desktop-target', choices=DESKTOP_FORMATS)
    cli.add_argument('--installer', type=Path)
    args = cli.parse_args()
    check(args.product,args.target,git(ROOT,'rev-parse','HEAD').decode().strip(),args.output,args.release,
          args.desktop_target,args.installer)
