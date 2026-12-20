import json
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from artifact import desktop_package, release_review, verify_architecture, verify_review
from guard import sha


class DesktopReview(unittest.TestCase):
    source = '1' * 40
    record = dict(source=source, digest='a' * 64, bom='b' * 64,
                  evidence='review-1', decision='GO', unresolved=[], packageSha256='c' * 64)

    def review(self, records, arch, kind):
        policy = json.dumps({'releaseProducts': {'desktop': records}})
        with patch('artifact.subprocess.check_output', return_value=policy):
            return release_review('desktop', self.source, arch, kind)

    def test_signing_cannot_clear_a_download(self):
        records = {'darwin-arm64': {'sign': self.record}}
        self.assertEqual(self.review(records, 'darwin-arm64', 'sign'), self.record)
        for target, kind in [('darwin-arm64', 'zip'), ('darwin-arm64', 'dmg'),
                             ('darwin-x64', 'sign'), ('win32-arm64', 'sign'), (None, None)]:
            with self.subTest(target=target, kind=kind), self.assertRaises(ValueError):
                self.review(records, target, kind)
        with self.assertRaises(ValueError):
            self.review(self.record, 'darwin-arm64', 'dmg')

    def test_target_and_format_are_independent(self):
        other = dict(self.record, digest='d' * 64)
        records = {'darwin-arm64': {'dmg': self.record}, 'darwin-x64': {'dmg': other}}
        self.assertEqual(self.review(records, 'darwin-arm64', 'dmg'), self.record)
        self.assertEqual(self.review(records, 'darwin-x64', 'dmg'), other)
        for target, kind in [('darwin-x64', 'zip'), ('darwin-arm64', 'sign'), ('win32-x64', 'dmg')]:
            with self.assertRaises(ValueError):
                self.review(records, target, kind)

    def test_review_needs_complete_evidence(self):
        for field, value in [('decision', 'HOLD'), ('unresolved', ['missing']),
                             ('evidence', ''), ('source', '0' * 40), ('bom', 'short'), ('digest', '')]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.review({'win32-x64': {'exe': dict(self.record, **{field: value})}}, 'win32-x64', 'exe')

    def test_wrapper_and_installed_bytes_must_both_match(self):
        digests = [self.record[k] for k in ('digest', 'bom', 'packageSha256')]
        verify_review(self.record, *digests)
        for index in range(3):
            changed = digests.copy()
            changed[index] = 'f' * 64
            with self.assertRaises(ValueError):
                verify_review(self.record, *changed)
        with self.assertRaises(ValueError):
            verify_review(dict(self.record, packageSha256=None), *digests)

    def test_desktop_formats(self):
        with TemporaryDirectory() as tmp:
            for kind, target in [('zip', 'darwin-x64'), ('dmg', 'darwin-arm64'),
                                 ('exe', 'win32-x64'), ('deb', 'linux-x64'),
                                 ('rpm', 'linux-x64'), ('AppImage', 'linux-x64')]:
                path = Path(tmp)/('StartupBot.'+kind)
                path.write_bytes(b'candidate')
                self.assertEqual(desktop_package(target, path), (kind, sha(b'candidate')))
                with self.assertRaises(ValueError):
                    desktop_package('win32-arm64' if kind != 'exe' else 'darwin-x64', path)
            with self.assertRaises(ValueError):
                desktop_package('darwin-x64', None)

    def test_executable_matches_profile(self):
        samples = {
            'win32-x64': b'MZ'+bytes(58)+struct.pack('<I4sH', 64, b'PE', 0x8664),
            'win32-arm64': b'MZ'+bytes(58)+struct.pack('<I4sH', 64, b'PE', 0xaa64),
            'darwin-arm64': struct.pack('<II', 0xfeedfacf, 0x0100000c),
            'darwin-x64': struct.pack('<II', 0xfeedfacf, 0x01000007),
            'linux-x64': b'\x7fELF\x02\x01'+bytes(12)+struct.pack('<H', 62),
        }
        for target, binary in samples.items():
            verify_architecture(target, binary)
            for different in [b'', *samples.values()]:
                if different != binary:
                    with self.assertRaises(ValueError):
                        verify_architecture(target, different)
