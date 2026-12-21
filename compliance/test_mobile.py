import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import zipfile

from mobile import digest, sdk_notices


class MobileCredits(unittest.TestCase):
    def test_scoped_review(self):
        name = 'com.google.android.gms:play-services-measurement:23.2.0'
        for candidate in (name, name + '-next', 'com.google.firebase:other:1',
                          'com.google.mlkit:barcode-scanning:17.3.0', 'com.google.android.odml:other:1'):
            with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                sdk_notices(candidate, None, 'wrong', {name: 'locked'}, {})

    def test_byte_offsets_and_duplicate_notices(self):
        name = 'com.google.firebase:example:1'
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'example.aar'
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr('third_party_licenses.txt', 'éOK!')
                archive.writestr('third_party_licenses.json', json.dumps({
                    label: {'start': 2, 'length': 2} for label in ('A', 'B')
                }))
            expected, collected = {name: digest(path)}, {}
            sdk_notices(name, path, digest(path), expected, collected)
            self.assertEqual(expected, {})
            self.assertEqual(collected, {'OK': {'A', 'B'}})
            with self.assertRaisesRegex(ValueError, 'Unreviewed'):
                sdk_notices(name, path, digest(path), expected, collected)
