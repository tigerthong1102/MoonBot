"""Check one Windows package against its staged or installed payload without extracting it."""
import hashlib
import os
from pathlib import Path
import re
import stat
from urllib.parse import unquote
import xml.etree.ElementTree as ET
import zipfile

from guard import require

NS = '{http://schemas.microsoft.com/appx/manifest/foundation/windows10}'
RESCAP = '{http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities}'
FOOTPRINT = {'[Content_Types].xml', 'AppxBlockMap.xml', 'AppxSignature.p7x'}
QA_OID = '2.25.311729368913984317654407730594956997722'


def reject_links(path):
    info = path.lstat()
    require(not stat.S_ISLNK(info.st_mode) and not (getattr(info, 'st_file_attributes', 0)
            & stat.FILE_ATTRIBUTE_REPARSE_POINT), 'Linked MSIX payload entry')
    if stat.S_ISDIR(info.st_mode):
        with os.scandir(path) as entries:
            for entry in entries:
                reject_links(Path(entry.path))


def package_path(item):
    raw = item.orig_filename
    require(not re.search(r'%(?![0-9a-fA-F]{2})|%2f|%5c', raw, re.I), 'Invalid MSIX path escape')
    name = unquote(raw, errors='strict')
    parts = name.split('/')
    require(not re.search(r'[\\:*?"<>|\x00-\x1f]', name)
            and all(p and not p.endswith(('.', ' ')) for p in parts), 'Unsafe MSIX path')
    require(not stat.S_ISLNK(item.external_attr >> 16), 'Unexpected MSIX symlink')
    return name


def read_identity(data, target):
    text = data.decode('utf-8-sig')
    require('<!DOCTYPE' not in text, 'Unexpected manifest DTD')
    try:
        root = ET.fromstring(text)
    except ET.ParseError as error:
        raise ValueError('Invalid AppxManifest.xml') from error
    require(root.tag == NS+'Package' and len(root.findall(NS+'Identity')) == 1, 'Expected one MSIX identity')
    identity = root.find(NS+'Identity')
    fields = {k: identity.get(k, '') for k in ('Name','Publisher','Version','ProcessorArchitecture')}
    require(all(v.strip() for v in fields.values()), 'Incomplete MSIX identity')
    require('win32-'+fields['ProcessorArchitecture'] == target, 'MSIX architecture mismatch')
    apps = root.findall(NS+'Applications/'+NS+'Application')
    require(len(apps) == 1 and apps[0].get('Executable') == 'StartupBot.exe'
            and apps[0].get('EntryPoint') == 'Windows.FullTrustApplication', 'Unexpected MSIX application')
    caps = root.findall(NS+'Capabilities/'+RESCAP+'Capability')
    require(any(c.get('Name') == 'runFullTrust' for c in caps), 'Missing runFullTrust')
    return fields


def check_store_identity(identity):
    require(identity['Name'].casefold() != 'startupbot.isolatedqa'
            and QA_OID not in identity['Publisher']
            and 'startupbot local qa' not in identity['Publisher'].casefold(),
            'A local QA identity cannot be submitted to the Store')
    version = identity['Version'].split('.')
    require(len(version) == 4 and version[-1] == '0'
            and all(re.fullmatch('[0-9]{1,5}', v) and int(v) <= 65535 for v in version)
            and int(version[0]) > 0, 'Invalid Microsoft Store package version')


def check_msix(installer, target, payload, expected_digest):
    packaged, seen = {}, set()
    identity = None
    try:
        with Path(installer).open('rb') as stream:
            with zipfile.ZipFile(stream) as archive:
                for item in archive.infolist():
                    name = package_path(item)
                    require(name.casefold() not in seen, 'Duplicate MSIX path '+name)
                    seen.add(name.casefold())
                    require(name in payload or name in FOOTPRINT, 'Unreviewed MSIX file '+name)
                    with archive.open(item) as member:
                        if name == 'AppxManifest.xml':
                            require(item.file_size <= 4*1024*1024, 'Oversized MSIX manifest')
                            data = member.read()
                            identity = read_identity(data, target)
                            digest = hashlib.sha256(data)
                        else:
                            digest = hashlib.file_digest(member, 'sha256')
                    packaged[name] = digest.hexdigest()
            stream.seek(0)
            require(hashlib.file_digest(stream, 'sha256').hexdigest() == expected_digest, 'MSIX bytes changed')
    except zipfile.BadZipFile as error:
        raise ValueError('Invalid MSIX archive') from error
    require(identity and {'[Content_Types].xml','AppxBlockMap.xml','StartupBot.exe'} <= packaged.keys(),
            'Missing MSIX manifest, block map, content types or executable')
    for name, digest in payload.items():
        require(packaged.get(name) == digest, 'MSIX payload mismatch '+name)
    return identity
