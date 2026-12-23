import unittest

from audit import PROFILES
from control_drafts import REVIEW, STAGED, control_candidates, cua_strings, reviewed_control
from resources import DESKTOP, findings, foreign_scripts, read, registry


PLATFORM_LABELS = {"computer.linux.meta", "computer.linux.metaOmarchy"}


class ComputerControlTranslations(unittest.TestCase):
    def test_driver_messages(self):
        rows = registry()
        pending = {code for code, row in rows.items() if not row["shipping"]}
        self.assertEqual({p.stem for p in STAGED.glob("*.json")}, pending)
        self.assertEqual(read(REVIEW)["drafts"].keys(), pending)
        english = cua_strings(read(DESKTOP / "en.json"))
        for code, row in rows.items():
            if code == "en":
                continue
            with self.subTest(locale=code):
                if code in pending:
                    profile = (PROFILES / f"{code}.md").read_text(encoding="utf-8")
                    messages = control_candidates(code, english, profile)
                    self.assertEqual(messages.keys(), english.keys())
                else:
                    messages = read(DESKTOP / f"{code}.json")
                for key, source in english.items():
                    with self.subTest(key=key):
                        text = messages[key]
                        if key not in PLATFORM_LABELS or text != source:
                            self.assertEqual(findings("desktop", source, text), [])
                        self.assertFalse(foreign_scripts(row["script"], source, text))
                        for token in ("cua-driver-background.exe", "cua-driver.exe", "cua-hyprland-plugin"):
                            self.assertEqual(text.count(token), source.count(token))

    def test_rejects_changed_drafts(self):
        code = next(code for code, row in registry().items() if not row["shipping"])
        english = cua_strings(read(DESKTOP / "en.json"))
        profile = (PROFILES / f"{code}.md").read_text(encoding="utf-8")
        pack = read(STAGED / f"{code}.json")
        proof = read(REVIEW)
        modified = {**pack, "desktop": {**pack["desktop"], "computer.linux.title": "changed"}}
        for source, candidate, style in (
            ({**english, "computer.linux.title": "changed"}, pack, profile),
            (english, modified, profile),
            (english, pack, profile + " changed"),
        ):
            with self.assertRaisesRegex(ValueError, "Review computer control"):
                reviewed_control(code, source, candidate, style, proof)
