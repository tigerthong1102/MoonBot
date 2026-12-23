import unittest

from messages import INBOX, label_errors, source_keys, validate
from resources import DESKTOP, read, registry


class MessagesTranslationTests(unittest.TestCase):
    def test_voice_and_messaging_catalogs(self):
        packs = validate()
        self.assertEqual(set(packs), set(registry()))
        for code, pack in packs.items():
            with self.subTest(code=code):
                text = pack["desktop"]
                self.assertNotEqual(text["personalInbox.recordVoice"], text["composer.dictation.start"])
                self.assertNotEqual(text["personalInbox.stopRecording"], text["personalInbox.recordVoice"])

    def test_preview_uses_the_web_catalog_and_native_navigation(self):
        keys = set(source_keys())
        self.assertTrue({"chat.find.position", "native.menu.personalInbox", "personalInbox.searchHint"} <= keys)
        self.assertFalse({"personalInbox.emailSubject", "personalInbox.otpBody"} & keys)
        en = read(DESKTOP / "en.json")
        self.assertFalse(keys - en.keys())
        self.assertFalse(keys & read(INBOX / "privacy.json")["en"].keys())

    def test_preserve_mentions_and_template_variables(self):
        original = "Ask @AITwin.{handle}"
        self.assertFalse(label_errors("desktop", "Latn", original, "Preguntar a @AITwin.{handle}"))
        self.assertIn("@AITwin.{handle}", label_errors("desktop", "Latn", original, "Preguntar a @{handle}"))
        self.assertIn("variables", label_errors("desktop", "Latn", original, "Preguntar a @AITwin.{name}"))
        self.assertIn("@", label_errors("desktop", "Latn", "Search · @ for people", "Buscar personas"))
        self.assertIn("CYRILLIC", label_errors("desktop", "Latn", "Search", "Buscar поиск"))
