from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import json
from unittest.mock import patch
import zipfile

from artifact import desktop_package, release_review, verify_review
from guard import sha
from msix import check_msix, check_store_identity, read_identity

MANIFEST = b'''<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
 xmlns:r="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities">
 <Identity Name="Example.Product" Version="1.2.3.0" Publisher="CN=Example" ProcessorArchitecture="x64"/>
 <Applications><Application Id="App" Executable="StartupBot.exe" EntryPoint="Windows.FullTrustApplication"/></Applications>
 <Capabilities><r:Capability Name="runFullTrust"/></Capabilities></Package>'''


class MsixInventory(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/'sample.msix'
        self.files = {'[Content_Types].xml':b'types','AppxBlockMap.xml':b'map',
                      'AppxManifest.xml':MANIFEST,'StartupBot.exe':b'program',
                      'resources/%40example/model%20A':b'content'}
        self.payload = {'AppxManifest.xml':sha(MANIFEST),'StartupBot.exe':sha(b'program'),
                        'resources/@example/model A':sha(b'content')}

    def review(self, target='win32-x64', digest=None):
        with zipfile.ZipFile(self.path,'w') as archive:
            for name, data in self.files.items():
                archive.writestr(name, data)
        kind, actual = desktop_package(target, self.path)
        self.assertEqual(kind, 'msix')
        return check_msix(self.path, target, self.payload, digest or actual)

    def test_match_architecture_and_decoded_names(self):
        for arch in ('x64','arm64'):
            data = self.files['AppxManifest.xml'] = MANIFEST.replace(b'x64', arch.encode())
            self.payload['AppxManifest.xml'] = sha(data)
            identity = self.review('win32-'+arch)
            self.assertEqual(identity['ProcessorArchitecture'], arch)
            check_store_identity(identity)
        with self.assertRaisesRegex(ValueError, 'architecture mismatch'):
            self.review()

    def test_signed_footprint_is_optional_in_staging_but_checked_when_present(self):
        self.files['AppxSignature.p7x'] = b'example'
        self.review()
        self.payload['AppxSignature.p7x'] = sha(b'other')
        with self.assertRaisesRegex(ValueError, 'payload mismatch'):
            self.review()

    def test_unknown_omitted_changed_or_replaced_file(self):
        with self.assertRaisesRegex(ValueError, 'bytes changed'):
            self.review(digest='0'*64)
        with patch.dict(self.files, {'extra.exe':b'new'}), self.assertRaisesRegex(ValueError, 'Unreviewed'):
            self.review()
        with patch.dict(self.payload, {'other.dll':'0'*64}), self.assertRaisesRegex(ValueError, 'payload mismatch'):
            self.review()
        self.files['StartupBot.exe'] = b'different'
        with self.assertRaisesRegex(ValueError, 'payload mismatch'):
            self.review()

    def test_invalid_or_ambiguous_names(self):
        for name in ('../data','res/%2e%2e/a','C:/data','/abc','x%2Fy','a%5cb','bad%xx',
                     'resource%00name','resources/@example/model A','startupbot.EXE'):
            with self.subTest(name=name), patch.dict(self.files,{name:b'other'}), self.assertRaises(ValueError):
                self.review()

    def test_required_package_members(self):
        for name in ('[Content_Types].xml','AppxBlockMap.xml','AppxManifest.xml','StartupBot.exe'):
            with self.subTest(name=name), patch.dict(self.files), self.assertRaises(ValueError):
                self.files.pop(name)
                self.review()
        self.path.write_bytes(b'not a package')
        with self.assertRaisesRegex(ValueError, 'Invalid MSIX'):
            check_msix(self.path, 'win32-x64', self.payload, sha(self.path.read_bytes()))

    def test_manifest_must_target_the_reviewed_application(self):
        for data in (MANIFEST.replace(b'StartupBot.exe', b'other.exe'),
                     MANIFEST.replace(b'runFullTrust', b'other'),
                     MANIFEST.replace(b'Publisher',b'Other'), b'<other/>', b'<!DOCTYPE x>'+MANIFEST):
            with self.assertRaises(ValueError):
                read_identity(data, 'win32-x64')

    def test_isolated_qa_and_non_store_versions_never_release(self):
        identity = self.review()
        for fields in ({'Name':'StartupBot.IsolatedQA'}, {'Publisher':'CN=StartupBot Local QA'},
                       {'Publisher':'CN=Example, OID.2.25.311729368913984317654407730594956997722=1'},
                       {'Version':'1.0.2.5'}, {'Version':'0.1.2.0'}, {'Version':'1.65536.1.0'}):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                check_store_identity(dict(identity, **fields))

    def test_exe_sign_and_other_arch_never_authorize_msix(self):
        record = dict(source='a'*40, decision='GO', evidence='sample', unresolved=[],
                      bom='1'*64, digest='2'*64, packageSha256='3'*64, msixIdentity=self.review())
        desktop = {'win32-arm64':{'msix':record}, 'win32-x64':{'exe':record,'sign':record}}
        def policy(*args, **kwargs):
            return json.dumps({'releaseProducts':{'desktop':desktop}}).encode()
        with patch('artifact.subprocess.check_output',side_effect=policy):
            with self.assertRaisesRegex(ValueError,'blocked pending rights review'):
                release_review('desktop', record['source'], 'win32-x64', 'msix')
            desktop['win32-x64']['msix'] = record
            approved = release_review('desktop', record['source'], 'win32-x64', 'msix')
            with self.assertRaisesRegex(ValueError,'Installer changed'):
                verify_review(approved, record['digest'], record['bom'], '0'*64)
            verify_review(approved, record['digest'], record['bom'], record['packageSha256'], record['msixIdentity'])
            for name in record['msixIdentity']:
                changed = dict(record['msixIdentity'], **{name:'different'})
                with self.subTest(field=name), self.assertRaisesRegex(ValueError,'MSIX identity'):
                    verify_review(approved, record['digest'], record['bom'], record['packageSha256'], changed)
