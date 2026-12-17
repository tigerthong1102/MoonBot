import io
import json
from pathlib import Path
import tarfile
from tempfile import TemporaryDirectory
import unittest

from guard import Guard
from image import members


def archive(items):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode='w') as tar:
        for name, content in items.items():
            info = tarfile.TarInfo(name)
            info.size = len(content)
            tar.addfile(info, io.BytesIO(content))
    return data.getvalue()


class ImageTest(unittest.TestCase):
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
