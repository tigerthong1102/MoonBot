from contextlib import redirect_stdout
from io import StringIO
import hashlib
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
import zipfile

from artifact import REQUIRED, check, check_gallery, component_report, desktop_notices, gallery_inputs
from inputs import check_removed, verify
from guard import ROOT, Guard, sha, windows


class Boundaries(unittest.TestCase):
    def setUp(self):
        self.guard = Guard()
        self.payload = b' '.join(('symbol'+str(i)).encode() for i in range(150))
        self.guard.fingerprints.update(windows(self.payload, 8))

    def problems(self, path, data):
        oid = hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
        return list(self.guard.violations(path,oid,data,True))

    def test_denies_paths_and_aliases(self):
        for path in ['Enterprise/main.js', 'dist/server/ENTERPRISE/index.js', 'out\\enterprise\\entry']:
            self.assertTrue(self.problems(path,b'x'))
        for oid in self.guard.forbidden:
            self.assertTrue(list(self.guard.violations('renamed.dat',oid,b'x',False)))

    def test_pinned_inputs_survive_a_windows_checkout(self):
        policy = self.guard.policy
        paths = set(policy['notices']) | {
            policy['exclusions'], 'compliance/policy.json', 'compliance/enterprise-fingerprints.json',
            'compliance/upstream-artwork.json', 'compliance/reviewed-inputs.tsv',
            'connector/rust/Cargo.toml', 'relay/rust/Cargo.toml',
        }
        with TemporaryDirectory() as directory:
            # Use Git's actual filters, and keep the developer's checkout and config intact.
            root = Path(directory)
            subprocess.run(['git', '-c', 'core.autocrlf=true', 'checkout-index',
                            '--prefix=' + root.as_posix() + '/', *sorted(paths)], cwd=ROOT, check=True)
            for path in sorted(paths):
                with self.subTest(path=path):
                    self.assertEqual(sha((root/path).read_bytes()), sha((ROOT/path).read_bytes()))
            Guard(root)

    def test_upstream_artwork_cannot_return_under_a_local_name(self):
        marks = json.loads((ROOT / 'compliance/upstream-artwork.json').read_bytes())
        for prefix in ['android/', 'ios/', 'build/', 'src/assets/mausbot-steel/']:
            oid = next(oid for oid, record in marks.items() if record['path'].startswith(prefix))
            for changed in [True, False]:
                self.assertIn('excluded path or blob', list(self.guard.violations('resources/new-icon.png', oid, b'', changed)))
        self.assertFalse(list(self.guard.violations('licenses/NOTICE', '0'*40, b'OpenMausBot attribution', False)))

    def test_detects_bundled_illustration_without_blocking_attribution(self):
        self.assertEqual(len(self.guard.shapes), 21)
        d = b'M14 21 ' + b'C25 43 46 51 55 61 ' * 6 + b'Z'
        self.guard.shapes.add(sha(d.replace(b' ', b'')))
        for payload in [d, d.replace(b' ', b','), d.replace(b' ', b'  ')]:
            data = b'const chunk = {shape:"' + payload + b'"}'
            self.assertIn('excluded upstream avatar geometry',
                          list(self.guard.violations('assets/chunk.js', '0'*40, data, False)))
        self.assertFalse(self.problems('public/original.svg', d.replace(b'25', b'29')))

    def test_similar_copy_with_changed_name_format_and_header(self):
        self.assertTrue(self.problems('tools/billing.bin',b'new header\n'+self.payload.replace(b' ',b'; ')))
        self.assertTrue(self.problems('compiled.js',self.payload[80:550]))
        self.assertFalse(self.problems('server/independent.ts',b'export const mayAccess = session => session.active;'))

    def test_rejects_new_exceptions(self):
        for name,data in [('docs/LICENSE.md',b'reserved'), ('src/a.ts',b'// SPDX-License-Identifier: LicenseRef-Custom'),
                          ('vendor/x.js',b'code'), ('pnpm-lock.yaml',b'new-package'), ('node.bin',b'\0\x01'),
                          ('app.js', b'import ' + b'"../enter' + b'prise/server/adapter.js"')]:
            self.assertTrue(self.problems(name,data),name)

    def test_requires_evidence_even_for_permissive_dependency(self):
        p = 'package.json'
        b = b'{"dependencies":{"approved":"1.0.0"}}'
        self.assertTrue(self.problems(p,b))
        self.guard.policy['reviews'][p] = dict(category='A',sha256=sha(b),evidence='Fixture MIT text and archive checked')
        self.assertFalse(self.problems(p,b))
        self.assertTrue(self.problems(p,b.replace(b'approved',b'unknown')))
        self.assertFalse(self.problems('src/example.ts',b'// SPDX-License-Identifier: Apache-2.0\nexport const okay = true;'))

    def test_historical_review_only_applies_to_the_exact_intermediate_commit(self):
        path, data, commit = 'electron-builder.yml', b'prior', 'a' * 40
        record = dict(category='A', sha256=sha(data), evidence='Reviewed fixture')
        self.guard.policy['historicalReviews'] = {commit: {path: record}}
        def issues(ref, name=path, content=data):
            return list(self.guard.violations(name, 'blob', content, True, historical_commit=ref))
        self.assertFalse(issues(commit))
        self.assertTrue(issues(None))
        self.assertTrue(issues('b' * 40))
        self.assertTrue(issues(commit, name='package.json'))
        self.assertTrue(issues(commit, content=b'changed'))
        record['evidence'] = ''
        self.assertTrue(issues(commit))

    def test_notice_change_requires_prior_exact_approval(self):
        with TemporaryDirectory() as tmp:
            subprocess.check_call(['git','init','-q',tmp])
            oid = subprocess.check_output(['git','-C',tmp,'hash-object','-w','--stdin'], input=b'next').decode().strip()
            entries = {'NOTICE': ('100644',oid)}
            self.guard.policy['notices'] = {'NOTICE': sha(b'previous')}
            self.assertTrue(self.guard.scan(tmp,entries,{}))
            self.guard.policy['reviews']['NOTICE'] = dict(action='replace-notice',sha256=sha(b'next'),
                                                           category='A',evidence='reviewed fixture')
            self.assertFalse(self.guard.scan(tmp,entries,{}))
            self.assertTrue(self.guard.scan(tmp,{},{}))

    def test_bundle_component_integrity(self):
        value = {'schema':1,'components':[dict(name='fixture',version='1',files={'LICENSE':sha(b'MIT')})],
                 'texts':{sha(b'MIT'):'MIT'}}
        self.assertEqual(len(list(component_report(json.dumps(value)))),1)
        value['texts'][sha(b'MIT')] = 'changed'
        with self.assertRaises(ValueError):
            list(component_report(json.dumps(value)))

    def test_source_review_cannot_approve_a_product_dependency(self):
        with TemporaryDirectory() as tmp:
            def run(*args):
                return subprocess.check_output(['git', '-C', tmp, '-c', 'user.name=tigerthong1102',
                    '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', *args]).decode().strip()

            def save(label):
                run('add', '.')
                run('commit', '-qm', label)
                return run('rev-parse', 'HEAD')

            run('init', '-q')
            p = self.guard.policy
            p['notices'] = {}
            p['upstreamDocuments'] = {}
            for name in ('LICENSE', 'NOTICE', 'LICENSING.md'):
                (Path(tmp) / name).write_bytes(b'fixture')
                p['notices'][name] = sha(b'fixture')
            packages = ('package.json', 'pnpm-lock.yaml', 'electron-builder.yml')
            for path in packages:
                (Path(tmp) / path).write_bytes(b'product')
                p['reviews'][path] = dict(category='C', sha256=sha(b'product'), evidence='product')
            base = p['previousOriginal'] = save('destination')
            for path in packages:
                (Path(tmp) / path).write_bytes(b'source')
            vendor = p['audited'] = save('vendor')
            plan = dict(upstream_sha=vendor, upstream_tree=run('rev-parse', 'HEAD^{tree}'), exclusions=[])
            source = {key: dict(category='C', sha256=sha(b'source'), evidence='source only') for key in packages}
            binding = p['imports'][vendor] = dict(vendor=vendor, evidence='review', reviews=source,
                                                  plan=sha(json.dumps(plan, sort_keys=True).encode()))
            self.assertFalse(self.guard.presync(tmp, plan))
            failures = self.guard.presync(tmp, dict(plan, upstream_branch='main'))
            self.assertTrue(any('package.json:' in item for item in failures))
            for path in packages:
                self.assertTrue(self.problems(path, b'source'))
                self.assertFalse(self.problems(path, b'product'))
            self.assertTrue(any('package.json:' in item for item in self.guard.post(tmp, base, vendor)))
            (Path(tmp) / 'app.ts').write_bytes(b'export const flag = true')
            tip = save('product retains the wrong dependencies')
            self.assertTrue(any('pnpm-lock.yaml:' in item for item in self.guard.post(tmp, base, tip)))
            (Path(tmp) / 'app.ts').write_bytes(b'export const flag = false')
            inherited = save('another product commit retains the wrong dependencies')
            for path in packages:
                (Path(tmp) / path).write_bytes(b'product')
            restored = save('restore product dependencies')
            issues = self.guard.post(tmp, base, restored)
            for commit in (tip, inherited):
                for path in packages:
                    self.assertTrue(any(item.startswith(f'{commit} {path}:') for item in issues), (commit, path, issues))
            p.setdefault('historicalReviews', {})[tip] = {
                path: dict(category='C', sha256=sha(b'source'), evidence='separate product review')
                for path in packages
            }
            issues = self.guard.post(tmp, base, restored)
            self.assertFalse(any(item.startswith(tip + ' ') for item in issues))
            self.assertTrue(any(item.startswith(inherited + ' pnpm-lock.yaml:') for item in issues))
            p['historicalReviews'][inherited] = p['historicalReviews'][tip].copy()
            self.assertFalse(self.guard.post(tmp, base, restored))
            integrated = run('commit-tree', restored+'^{tree}', '-p', base, '-p', vendor, '-m', 'adapt on merge')
            self.assertFalse(self.guard.post(tmp, base, integrated))
            binding['vendor'] = '9' * 40
            self.assertTrue(any('electron-builder.yml:' in item for item in self.guard.post(tmp, base, integrated)))
            with self.assertRaisesRegex(ValueError, 'product tree'):
                self.guard.scan(tmp, {}, {}, source_reviews=source)

    def test_history_and_pre_import(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            def run(*args):
                return subprocess.check_output(['git','-C',tmp,'-c','user.name=tigerthong1102',
                    '-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false',*args]).decode().strip()
            def save():
                run('add','.')
                run('commit','-qm','fixture')
                return run('rev-parse','HEAD')
            run('init','-q')
            p = self.guard.policy
            p['notices'] = {}
            p['upstreamDocuments'] = {}
            for name in ['LICENSE','NOTICE','LICENSING.md']:
                (root/name).write_text('fixture')
                p['notices'][name] = sha(b'fixture')
                p['upstreamDocuments'][name] = run('hash-object',name)
            base = save()
            p['previousOriginal'] = base
            (root/'app.ts').write_text('// SPDX-License-Identifier: Apache-2.0\nexport const x = 1;')
            pin = save()
            p['audited'] = pin
            plan = dict(upstream_sha=pin,upstream_tree=run('rev-parse','HEAD^{tree}'),exclusions=[])
            self.assertTrue(self.guard.presync(tmp,plan))
            p['imports'][pin] = dict(evidence='review fixture',plan=sha(json.dumps(plan,sort_keys=True).encode()))
            self.assertFalse(self.guard.presync(tmp,plan))
            merged = subprocess.check_output(['git','-C',tmp,'-c','user.name=CI',
                '-c','user.email=ci@example.invalid','commit-tree',pin+'^{tree}','-p',base,'-p',pin,'-m','merge']).decode().strip()
            run('update-ref','HEAD',merged)
            self.assertFalse(self.guard.post(tmp,base,'HEAD'))
            run('update-ref','HEAD',pin)
            (root/'NOTICE').write_text('new terms')
            (root/'alias.js').write_bytes(self.payload)
            changed = save()
            plan.update(upstream_sha=changed,upstream_tree=run('rev-parse','HEAD^{tree}'))
            issues = self.guard.presync(tmp,plan)
            self.assertTrue(any('Changed upstream terms' in i for i in issues))
            self.assertTrue(any('derivative' in i for i in issues))
            (root/'alias.js').unlink()
            (root/'NOTICE').write_text('fixture')
            tip = save()
            self.assertTrue(any('derivative' in i for i in self.guard.post(tmp,base,tip)))

    def test_each_gallery_requires_its_own_notice_assets_and_dictionary(self):
        for product in ('web', 'desktop', 'npm', 'container', 'ios', 'android'):
            expected = gallery_inputs(self.guard.policy, product)
            self.assertEqual(sum(name.endswith('.png') for name in expected), 132)
            self.assertEqual(any(name.endswith('words.json') for name in expected), product in ('ios','android'))
            files = {'app/'+path:digest for path,digest in expected.items()}
            check_gallery(files, self.guard.policy, product)
            for name in files:
                if name.endswith(('UNICODE-LICENSE.txt','words.json','animal-snake-2.png','catalog.json')):
                    with self.subTest(product=product, name=name):
                        broken = dict(files)
                        broken['unrelated/'+name] = broken.pop(name)
                        with self.assertRaisesRegex(ValueError, 'gallery'):
                            check_gallery(broken, self.guard.policy, product)
                        broken[name] = sha(b'outdated')
                        with self.assertRaisesRegex(ValueError, 'gallery'):
                            check_gallery(broken, self.guard.policy, product)
        widget = {'Widget.appex/'+path:digest for path,digest in gallery_inputs(self.guard.policy,'ios').items()}
        with self.assertRaisesRegex(ValueError, 'application gallery'):
            check_gallery(widget, self.guard.policy, 'ios')

    def test_appledouble_cannot_replace_or_invalidate_a_notice(self):
        with TemporaryDirectory() as tmp:
            target = Path(tmp)/'device.zip'
            output = Path(tmp)/'device.cdx.json'
            def archive(notice):
                with zipfile.ZipFile(target,'w') as package:
                    for file in (ROOT/'public/animals').iterdir():
                        package.writestr('App/animals/'+file.name,file.read_bytes())
                    package.writestr('App/animal-library/words.json',(ROOT/'shared/animal-library/words.json').read_bytes())
                    for name in REQUIRED['ios']:
                        if name.startswith('PdfSandbox/'):
                            data = b'fixture'
                        elif name == 'ZIPFoundation-LICENSE.txt':
                            data = (ROOT/'ios/App'/name).read_bytes()
                        else:
                            data = (ROOT/'ios/App/Licenses'/name).read_bytes()
                        package.writestr('App/._'+name,b'fixture metadata')
                        if name == 'OpenMausBot-NOTICE.txt' and notice == 'absent':
                            continue
                        if name == 'OpenMausBot-NOTICE.txt' and notice == 'changed':
                            data = b'wrong'
                        package.writestr('App/'+name,data)
            archive('intact')
            check('ios',target,'0'*40,output)
            self.assertEqual(len(json.loads(output.read_text())['components']),2*len(REQUIRED['ios'])+len(gallery_inputs(self.guard.policy,'ios')))
            for mode in ['absent','changed']:
                archive(mode)
                with self.assertRaisesRegex(ValueError,'blocked'):
                    check('ios',target,'0'*40,output)

    def test_desktop_notices_are_platform_specific_and_outside_asar(self):
        policy = self.guard.policy
        files = {'resources/app.asar': 'archive', 'StartupBot.exe': 'executable'}
        paths = {'1password-sdk-LICENSE.txt': 'onepassword-sdk/LICENSE',
                 'native-sources.md': 'native-runtime/README.md',
                 'cua-driver-LICENSE.txt': 'cua-driver/LICENSE.md'}
        for name, src in paths.items():
            files['resources/licenses/'+name] = policy['notices']['third_party/'+src]
        for name, digest in policy['notices'].items():
            if name.startswith('third_party/cua-driver/sdk/'):
                files['resources/licenses/cua-sdk/'+Path(name).name] = digest
        files['resources/licenses/Electron-LICENSE'] = '5154e165bd6c2cc0cfbcd8916498c7abab0497923bafcd5cb07673fe8480087d'
        credits = 'resources/licenses/Electron-LICENSES.chromium.html'
        files[credits] = '7ae82e97b8a60b9d97871e0e11a05285aea2d42bef665f93f6a4f415235839ed'
        with self.assertRaisesRegex(ValueError, 'chromium'):
            desktop_notices(files, policy)
        files[credits] = 'c971fa90cb787337e9df73773f3b43cd5621f035e53cded439bd927b3b759e0c'
        desktop_notices(files, policy)
        key = 'resources/licenses/cua-sdk/node-runtime-NOTICE.md'
        files['resources/app.asar!/'+key] = files.pop(key)
        with self.assertRaisesRegex(ValueError, 'node-runtime-NOTICE'):
            desktop_notices(files, policy)

    def test_removed_dependencies_cannot_return(self):
        check_removed("  unrelated-posthog-js@1.0.0:")
        for key in ("'@posthog/browser-common@0.5.0'", "'@posthog/core@9.0.0'", "posthog-js@1.415.6"):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'Reintroduced'):
                check_removed(f"packages:\n  {key}:\n")

    def test_input_review_and_exclusion(self):
        verify()
        with TemporaryDirectory() as tmp:
            target = Path(tmp)/'app'
            target.mkdir()
            (target/'LICENSE').write_text('fixture')
            (target/'package.json').write_text(json.dumps(dict(name='@posthog/core',version='1.47.0')))
            with self.assertRaisesRegex(ValueError,'blocked'):
                check('native',target,'0'*40,Path(tmp)/'sample.json')

    def test_embedded_dependencies_block_parent_only_bundle_report(self):
        with TemporaryDirectory() as tmp:
            target = Path(tmp)/'app'
            target.mkdir()
            (target/'LICENSE').write_text('fixture')
            digest = sha(b'fixture')
            report = {'schema':1, 'texts':{digest:'fixture'}, 'components':[
                {'name':'posthog-js', 'version':'1.415.6', 'files':{'LICENSE':digest}}]}
            (target/'renderer-components.json').write_text(json.dumps(report))
            with self.assertRaisesRegex(ValueError, 'blocked'):
                check('native',target,'0'*40,Path(tmp)/'sample.json')

    def test_release_fails_without_approval(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root/'native'
            target.mkdir()
            (target/'LICENSE').write_text('MIT')
            out = StringIO()
            with redirect_stdout(out), self.assertRaisesRegex(ValueError,'blocked'):
                check('native',target,'0'*40,root/'out.json',True)
            self.assertEqual(out.getvalue(), '')
            self.assertTrue((root/'out.json').is_file())
            with redirect_stdout(out):
                check('native',target,'0'*40,root/'out.json')
            self.assertIs(json.loads(out.getvalue())['commercial'], False)
            (target/'LICENSE').unlink()
            with self.assertRaisesRegex(ValueError,'blocked'):
                check('native',target,'0'*40,root/'out.json')
