"""Inventory every layer of one docker-save archive without unpacking it."""
import argparse
from email.parser import Parser
import hashlib
import json
from pathlib import Path, PurePosixPath
import tarfile

from artifact import component_report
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
                        yield 'link', name, sha(member.linkname.encode()), None
                        continue
                    require(member.isfile(), 'Unsupported layer member '+name)
                    data = entries.extractfile(member).read()
                    oid = hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
                    require(oid not in guard.forbidden, 'Excluded bytes in image layer '+name)
                    if name.startswith('app/') and path.suffix in ('.js', '.mjs', '.ts', '.py', '.cjs'):
                        require(not list(guard.violations(name, oid, data, False)), 'Review image source '+name)
                    yield 'file', name, sha(data), data


def inventory(image, output):
    guard = Guard()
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
            for old, (_, origin) in list(visible.items()):
                if origin != layer and (old.startswith(base+'/') or base == '.' or (not opaque and old == base)):
                    del visible[old]
            continue
        else:
            visible[name] = (digest if data is not None else None, layer)
        components.append({'type': 'file', 'name': f'{layer}/{kind}/{name}',
                           'hashes': [{'alg': 'SHA-256', 'content': digest}]})
        if data is None:
            continue
        require(digest not in excluded_bytes, 'Unresolved package file '+name)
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
            require(title not in excluded_names, 'Unresolved image input '+title)
            require(not title.startswith(('@cursor/sdk','@anthropic-ai/claude-agent-sdk','@anthropic-ai/claude-code')),
                    'External-only SDK in layer '+name)
            if title and pkg.get('version'):
                components.append({'type':'library','name':title,'version':str(pkg['version']),
                                   'properties':[{'name':'startupbot:layer-path','value':layer+'/'+name}]})
    for path in ('LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES'):
        require(visible['app/'+path][0] == sha((ROOT/path).read_bytes()), 'Stale '+path)
    for path in ('usr/share/doc/chromium/copyright','usr/share/doc/onepassword-sdk/copyright',
                 'usr/share/doc/startupbot/native-sources.md'):
        require(visible[path][0] not in (None, sha(b'')), 'Missing '+path)
    for path in ('app/dist-server/THIRD-PARTY-NOTICES.json','app/dist/licenses/renderer-components.json'):
        for item in modules[visible[path][0]]:
            components.append({'type':'library','name':item['name'],'version':item['version'],
                               'properties':[{'name':'startupbot:bundle','value':path}]})
    debs = packages[visible['var/lib/dpkg/status'][0]]
    require(any(row[0] == 'chromium' for row in debs), 'Missing Debian Chromium')
    for name, version, arch, source in debs:
        components.append({'type':'library','name':name,'version':version,'properties':[
            {'name':'debian:architecture','value':arch}, {'name':'debian:source','value':source or name},
            {'name':'debian:copyright-file','value':str('usr/share/doc/'+name+'/copyright' in visible)}]})
    bom = {'bomFormat':'CycloneDX','specVersion':'1.6','version':1,
           'metadata':{'component':root},'components':components}
    output.write_text(json.dumps(bom,sort_keys=True)+'\n')
    print(image.name,root['version'],root['hashes'][0]['content'],layers,'layers,',len(debs),'Debian packages,',
          len(visible),'visible files/links. Internal evidence only.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('image',type=Path)
    parser.add_argument('output',type=Path)
    args = parser.parse_args()
    inventory(args.image,args.output)
