"""Regenerate mobile notices from the resolved Gradle runtime artifacts."""
import argparse
import hashlib
import json
import zipfile
from pathlib import Path
from xml.etree import ElementTree

def terms(pom):
    root = ElementTree.parse(pom)
    labels = [l.findtext('{*}name') for l in root.findall('./{*}licenses/{*}license')]
    if labels:
        return ' AND '.join(dict.fromkeys(labels))
    parent = root.find('./{*}parent')
    if parent is None:
        raise ValueError(f'No declared license for {pom.name}')
    group, artifact, version = (parent.findtext('{*}' + key) for key in ['groupId', 'artifactId', 'version'])
    return terms(next((pom.parents[4]/group/artifact/version).glob('*/*.pom')))

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def sdk_notices(name, path, sha256, expected, collected):
    if name.startswith(('com.google.mlkit:', 'com.google.android.odml:')):
        raise ValueError('Review Android service terms before adding '+name)
    if not name.startswith(('com.google.android.gms:', 'com.google.firebase:')):
        return
    if expected.pop(name, None) != sha256:
        raise ValueError('Unreviewed Android SDK '+name)
    with zipfile.ZipFile(path) as archive:
        index, body = 'third_party_licenses.json', 'third_party_licenses.txt'
        if index not in archive.namelist() and body not in archive.namelist():
            return
        data = archive.read(body)
        for library, offsets in json.loads(archive.read(index)).items():
            start, length = offsets['start'], offsets['length']
            if start < 0 or length <= 0 or start + length > len(data):
                raise ValueError('Invalid SDK credit for '+library)
            text = data[start:start+length].decode('utf-8')
            text = '\n'.join(line.rstrip() for line in text.strip().splitlines())
            if not text:
                raise ValueError('Empty SDK credit for '+library)
            collected.setdefault(text, set()).add(library)


def mobile(platform, inputs):
    pins = json.loads(Path('compliance/mobile-sdks.json').read_text())
    common = ['third_party/hpke-js/common-LICENSE.txt', 'third_party/hpke-js/core-LICENSE.txt', 'third_party/t3-code/LICENSE']
    notes = """StartupBot mobile
Derived from the open-source portions of OpenMausBot
Copyright 2026 Milind Soni and OpenMausBot contributors
https://github.com/milind-soni/OpenMausBot

Modified for StartupBot including identity, localizations, account and
pairing flows, device sessions and notifications. See the accompanying
OpenMausBot-LICENSE.txt and OpenMausBot-NOTICE.txt. Third-party marks
belong to their respective owners. No endorsement is implied.
"""
    if platform == 'ios':
        for name, expected in pins['ios'].items():
            if digest(Path(name)) != expected:
                raise ValueError('Recheck Swift package credits for '+name)
        common.append('third_party/ios/swift-package-credits.txt')
        notes += """
iOS upstream source 37a9d185d825641750b865114497c0ddab43e6dd
ZIPFoundation 0.9.21 (MIT), see ZIPFoundation-LICENSE.txt
https://github.com/weichsel/ZIPFoundation/tree/e7048f0569f0ba37df26f8357f560b9d25e9a284
PDFium and third-party credits are distributed in PdfSandbox.
"""
    else:
        notes += """
Android upstream source 16ad4080f20fcd2fb310e27d527ce0f6a36e3724
PDFium credits are in assets/third_party/pdfium-8193.
CameraX includes libyuv. DataStore includes repackaged Protocol Buffers.
Apache-2.0 text accompanies this file in OpenMausBot-LICENSE.txt.
ZXing Core 3.5.4 (Apache-2.0), copyright ZXing authors and contributors.
https://github.com/zxing/zxing/tree/zxing-3.5.4/core
Barcode4J credits for the PDF417 code in the core archive follow below.

Gradle releaseRuntimeClasspath inputs (coordinate, SHA-256, declared terms)
"""
        common.extend(['third_party/provider-icons/LICENSE-Lobe-Icons.txt',
                       'third_party/android/libyuv-LICENSE.txt', 'third_party/android/protobuf-LICENSE.txt',
                       'third_party/android/zxing-NOTICE.txt'])
        rows, collected = [], {}
        for line in inputs.read_text().splitlines():
            if not line.startswith('RELEASE\t'):
                continue
            _, name, file = line.split('\t')
            if name == 'startupbot-android:core:unspecified':
                continue
            path = Path(file)
            sha256 = digest(path)
            if hashlib.sha1(path.read_bytes()).hexdigest() != path.parent.name.zfill(40):
                raise ValueError('Unexpected Gradle artifact bytes ' + name)
            pom = next(path.parents[1].glob('*/*.pom'))
            sdk_notices(name, path, sha256, pins['android'], collected)
            rows.append(f'{name}  {sha256}  {terms(pom)}')
        if pins['android']:
            raise ValueError('Missing Android SDK inputs '+', '.join(sorted(pins['android'])))
        if not rows:
            raise ValueError('Missing Gradle evidence')
        notes += '\n'.join(sorted(rows)) + '\n'
        notes += """
Google Play services, Firebase Analytics and Firebase Cloud Messaging
https://developers.google.com/android/guides/opensource
https://firebase.google.com/terms
https://www.google.com/analytics/terms/

Third-party notices provided by the Android SDK archives
"""
        for text, labels in sorted(collected.items()):
            notes += '\n===== ' + ', '.join(sorted(labels)) + ' =====\n' + text + '\n'
    return notes + ''.join('\n\n===== ' + p + ' =====\n' + Path(p).read_text() for p in common)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('inputs', type=Path)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    for target in ['ios/App/Licenses', 'android/app/src/main/assets/licenses']:
        path = Path(target, 'THIRD_PARTY_NOTICES.txt')
        text = mobile(target.split('/')[0], args.inputs)
        if args.check:
            if path.read_text() != text:
                raise SystemExit('Stale notices in ' + target)
        else:
            path.write_text(text)
