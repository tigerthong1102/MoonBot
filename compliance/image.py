"""Inventory every layer of one docker-save archive without unpacking it."""
import argparse
from email.parser import Parser
import hashlib
import json
import posixpath
from pathlib import Path, PurePosixPath
import tarfile

from artifact import component_report, gallery_inputs
from inputs import exclusions
from guard import Guard, ROOT, denied_path, require, sha


def members(image, guard):
    with tarfile.open(image) as outer:
        manifest, = json.load(outer.extractfile('manifest.json'))
        config = outer.extractfile(manifest['Config']).read()
        yield 'config', json.loads(config)['architecture'], sha(config), None
        for i, layer in enumerate(manifest['Layers']):
            stream = outer.extractfile(layer)
            digest = hashlib.file_digest(stream, 'sha256').hexdigest()
            if layer.startswith('blobs/sha256/'):
                require(digest == layer.split('/')[-1], 'Layer digest mismatch')
            yield 'layer', str(i), digest, None
            with tarfile.open(fileobj=outer.extractfile(layer), mode='r|*') as entries:
                for member in entries:
                    path = PurePosixPath(member.name)
                    require(not path.is_absolute() and '..' not in path.parts, 'Unsafe layer path')
                    name = str(path)
                    require(not denied_path(name.removeprefix('app/'), guard.policy), 'Excluded layer path '+name)
                    if member.isdir():
                        continue
                    if path.name.startswith('.wh.'):
                        yield 'remove', name, None, None
                        continue
                    if member.issym() or member.islnk():
                        require(not denied_path(member.linkname, guard.policy), 'Excluded link target')
                        base = path.parent if member.issym() else PurePosixPath('.')
                        resolved = posixpath.normpath('/'+str(base/member.linkname)).lstrip('/')
                        require(not denied_path(resolved, guard.policy), 'Excluded image link')
                        yield 'link', name, sha(member.linkname.encode()), resolved
                        continue
                    require(member.isfile(), 'Unsupported layer member '+name)
                    data = entries.extractfile(member).read()
                    oid = hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
                    require(oid not in guard.forbidden, 'Excluded bytes in image layer '+name)
                    if name.startswith('app/') and path.suffix in ('.js', '.mjs', '.ts', '.py', '.cjs'):
                        require(not list(guard.violations(name, oid, data, False)), 'Review image source '+name)
                    yield 'file', name, sha(data), data


def copyright_path(visible, name):
    # Debian often shares documentation directories between binary packages.
    name = 'usr/share/doc/'+name+'/copyright'
    seen = set()
    while name not in seen and len(seen) < 40:
        seen.add(name)
        for part in (*reversed(PurePosixPath(name).parents), PurePosixPath(name)):
            value = visible.get(str(part))
            if value and value[2] is not None:
                name = str(PurePosixPath(value[2])/PurePosixPath(name).relative_to(part))
                break
        else:
            return name if name in visible and visible[name][0] != sha(b'') else ''
    return ''


def cloud_home_inputs(policy):
    root = 'usr/local/lib/node_modules/pnpm/'
    required = {root+name:digest for name, digest in policy['cloudHomePnpm'].items()}
    required['usr/share/doc/startupbot/pnpm-NOTICE.txt'] = policy['notices']['third_party/cloud-home/pnpm-NOTICE.txt']
    return required


def verify_tool_files(visible, required):
    for path, digest in required.items():
        entry = visible.get(path)
        require(entry and entry[2] is None and entry[0] == digest, 'Missing or changed distribution input '+path)


def verify_layer_input(name, digest, required, excluded):
    if name in required:
        require(digest == required[name], 'Changed distribution input '+name)
    elif digest in excluded:
        raise ValueError('Unresolved package file '+name)


def distribution_inputs(policy, cloud_home):
    required = cloud_home_inputs(policy) if cloud_home else {}
    required.update({'app/dist/'+path: digest for path, digest in gallery_inputs(policy, 'web').items()})
    required['usr/share/doc/onepassword-sdk/copyright'] = policy['notices']['third_party/onepassword-sdk/LICENSE']
    required['usr/share/doc/startupbot/native-sources.md'] = policy['notices']['third_party/native-runtime/README.md']
    return required


def inventory(image, output, cloud_home=False):
    guard = Guard()
    required = distribution_inputs(guard.policy, cloud_home)
    excluded_names, excluded_bytes = exclusions()
    components, visible, packages, modules = [], {}, {}, {}
    layers = 0
    for kind, name, digest, data in members(image, guard):
        if kind == 'config':
            root = {'type': 'container', 'name': image.stem, 'version': name,
                    'hashes': [{'alg': 'SHA-256', 'content': digest}]}
            continue
        if kind == 'layer':
            layer = name
            layers += 1
        elif kind == 'remove':
            path = PurePosixPath(name)
            opaque = path.name == '.wh..wh..opq'
            base = str(path.parent if opaque else path.with_name(path.name[4:]))
            for old, (_, origin, _) in list(visible.items()):
                if origin != layer and (old.startswith(base+'/') or base == '.' or (not opaque and old == base)):
                    del visible[old]
            continue
        else:
            visible[name] = (digest, layer, data if kind == 'link' else None)
        components.append({'type': 'file', 'name': f'{layer}/{kind}/{name}',
                           'hashes': [{'alg': 'SHA-256', 'content': digest}]})
        if kind != 'file':
            continue
        verify_layer_input(name, digest, required, excluded_bytes)
        if name == 'var/lib/dpkg/status':
            packages[digest] = []
            for record in data.decode().split('\n\n'):
                pkg = Parser().parsestr(record)
                if pkg['Status'] == 'install ok installed':
                    packages[digest].append((pkg['Package'], pkg['Version'], pkg['Architecture'], pkg['Source']))
        if name in ('app/dist-server/THIRD-PARTY-NOTICES.json','app/dist/licenses/renderer-components.json'):
            modules[digest] = list(component_report(data))
            require(not any(c['name'] in excluded_names for c in modules[digest]), 'Unresolved bundle input '+name)
        if name.endswith('/package.json') and '/node_modules/' in name:
            pkg = json.loads(data)
            title = pkg.get('name', '')
            require(title not in excluded_names or name in required, 'Unresolved image input '+title)
            require(not title.startswith(('@cursor/sdk','@anthropic-ai/claude-agent-sdk','@anthropic-ai/claude-code')),
                    'External-only SDK in layer '+name)
            if title and pkg.get('version'):
                components.append({'type':'library','name':title,'version':str(pkg['version']),
                                   'properties':[{'name':'startupbot:layer-path','value':layer+'/'+name}]})
    verify_tool_files(visible, required)
    if cloud_home:
        components.append({'type':'library','name':'truncate-utf8-bytes','version':'1.0.2',
                           'properties':[{'name':'startupbot:bundle','value':'pnpm@10.33.0/dist/pnpm.cjs'}]})
    for path in ('LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES'):
        require(visible['app/'+path][0] == sha((ROOT/path).read_bytes()), 'Stale '+path)
    require(copyright_path(visible, 'chromium'), 'Missing Debian Chromium copyright')
    for path in ('app/dist-server/THIRD-PARTY-NOTICES.json','app/dist/licenses/renderer-components.json'):
        for item in modules[visible[path][0]]:
            components.append({'type':'library','name':item['name'],'version':item['version'],
                               'properties':[{'name':'startupbot:bundle','value':path}]})
    debs = packages[visible['var/lib/dpkg/status'][0]]
    require(any(row[0] == 'chromium' for row in debs), 'Missing Debian Chromium')
    for name, version, arch, source in debs:
        components.append({'type':'library','name':name,'version':version,'properties':[
            {'name':'debian:architecture','value':arch}, {'name':'debian:source','value':source or name},
            {'name':'debian:copyright-file','value':copyright_path(visible,name) or 'MISSING'}]})
    bom = {'bomFormat':'CycloneDX','specVersion':'1.6','version':1,
           'metadata':{'component':root},'components':components}
    output.write_text(json.dumps(bom,sort_keys=True)+'\n')
    print(image.name,root['version'],root['hashes'][0]['content'],layers,'layers,',len(debs),'Debian packages,',
          len(visible),'visible files/links. Internal evidence only.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('image',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--cloud-home', action='store_true')
    args = parser.parse_args()
    inventory(args.image,args.output,args.cloud_home)
