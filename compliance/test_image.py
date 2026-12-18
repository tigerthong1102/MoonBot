import io
import json
from pathlib import Path
import tarfile
from tempfile import TemporaryDirectory
import unittest

from guard import Guard, ROOT
from image import cloud_home_inputs, copyright_path, distribution_inputs, members, verify_layer_input, verify_tool_files
from inputs import exclusions


def archive(items):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode='w') as tar:
        for name, content in items.items():
            info = tarfile.TarInfo(name)
            info.size = len(content)
            tar.addfile(info, io.BytesIO(content))
    return data.getvalue()


class ImageTest(unittest.TestCase):
    def test_docker_context_retains_third_party_notice_sources(self):
        rules = (ROOT/'.dockerignore').read_text().splitlines()
        excluded = rules.index('third_party/*')
        for line in (ROOT/'Dockerfile').read_text().splitlines():
            if line.startswith('COPY --from=build /src/third_party/'):
                source = line.split()[2].removeprefix('/src/')
                self.assertTrue((ROOT/source).exists(), source)
                self.assertIn('!third_party/'+source.split('/')[1], rules[excluded+1:], source)

    def test_native_notices_are_bound_to_their_content_in_both_images(self):
        policy = Guard().policy
        for home in (False, True):
            pins = distribution_inputs(policy, home)
            for name in ('usr/share/doc/onepassword-sdk/copyright', 'usr/share/doc/startupbot/native-sources.md'):
                with self.subTest(home=home, name=name):
                    files = {k: (v, 3, None) for k, v in pins.items()}
                    verify_tool_files(files, pins)
                    with self.assertRaisesRegex(ValueError, name):
                        verify_layer_input(name, '0'*64, pins, {})
                    for entry in [('0'*64, 4, None), (pins[name], 4, 'other/file')]:
                        files[name] = entry
                        with self.assertRaisesRegex(ValueError, name):
                            verify_tool_files(files, pins)
                    del files[name]
                    with self.assertRaisesRegex(ValueError, name):
                        verify_tool_files(files, pins)

    def test_home_tool_is_bound_to_path_hash_and_visible_notice(self):
        pins = cloud_home_inputs(Guard().policy)
        _, denied = exclusions()
        js = 'usr/local/lib/node_modules/pnpm/dist/node_modules/err-code/index.js'
        notice = 'usr/share/doc/startupbot/pnpm-NOTICE.txt'
        digest = pins[js]
        self.assertIn(digest, denied)
        verify_layer_input(js, digest, pins, denied)
        for path, content, scope in ((js, digest, {}), ('app/other.js', digest, pins),
                                     (js, '0'*64, pins), (notice, digest, pins)):
            with self.assertRaises(ValueError):
                verify_layer_input(path, content, scope, denied)
        files = {k:(v, 3, None) for k,v in pins.items()}
        verify_tool_files(files, pins)
        files[notice] = (pins[notice], 4, 'some/link')
        with self.assertRaises(ValueError):
            verify_tool_files(files, pins)
        del files[notice]
        with self.assertRaises(ValueError):
            verify_tool_files(files, pins)

    def test_shared_documentation_and_link_loops(self):
        files = {'usr/share/doc/runtime': ('hash','2','usr/share/doc/source'),
                 'usr/share/doc/source/copyright': ('content','1',None)}
        self.assertEqual(copyright_path(files,'runtime'), 'usr/share/doc/source/copyright')
        del files['usr/share/doc/source/copyright']
        self.assertFalse(copyright_path(files,'runtime'))
        files['usr/share/doc/source'] = ('hash','2','usr/share/doc/runtime')
        self.assertFalse(copyright_path(files,'runtime'))

    def test_whiteout_does_not_hide_old_layer(self):
        with TemporaryDirectory() as tmp:
            image = Path(tmp)/'container.tar'
            for path in ['enterprise/payload', 'other/payload']:
                image.write_bytes(archive({
                    'manifest.json': json.dumps([dict(Config='config', Layers=['a','b'])]).encode(),
                    'config': b'{"architecture":"amd64"}',
                    'a': archive({'app/'+path:b'example'}),
                    'b': archive({'app/.wh.'+path.split('/')[0]:b''})}))
                if path.startswith('enterprise/'):
                    with self.assertRaisesRegex(ValueError, 'Excluded layer path'):
                        list(members(image, Guard()))
                else:
                    self.assertEqual([k for k,*_ in members(image, Guard())],
                                     ['config','layer','file','layer','remove'])
