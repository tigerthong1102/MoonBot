import unittest

from messages import validate
from resources import registry


class MessagesTranslationTests(unittest.TestCase):
    def test_voice_and_messaging_catalogs(self):
        packs = validate()
        self.assertEqual(set(packs), set(registry()))
        for code, pack in packs.items():
            with self.subTest(code=code):
                text = pack["desktop"]
                self.assertNotEqual(text["personalInbox.recordVoice"], text["composer.dictation.start"])
                self.assertNotEqual(text["personalInbox.stopRecording"], text["personalInbox.recordVoice"])
