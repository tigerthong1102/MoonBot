import unittest

from audit import PROFILES
from blueprint_drafts import ANDROID_REPORTS, REVIEW, STAGED, blueprint_strings, reviewed_blueprint
from resources import DESKTOP, digest, findings, foreign_scripts, read, registry


class ReportTranslations(unittest.TestCase):
    def test_all_languages(self):
        rows = registry()
        staged = {code for code, row in rows.items() if not row["shipping"]}
        proof = read(REVIEW)
        self.assertEqual({path.stem for path in STAGED.glob("*.json")}, rows.keys())
        self.assertEqual(proof["drafts"].keys(), staged)
        self.assertEqual(proof["shipping"].keys(), rows.keys() - staged - {"en"})
        english = blueprint_strings(read(DESKTOP / "en.json"))
        self.assertIn("blueprint.install", english)
        self.assertEqual(read(STAGED / "en.json"), {"source": digest({"desktop": english}), "desktop": english})
        for code, row in rows.items():
            if code == "en":
                continue
            with self.subTest(locale=code):
                profile = (PROFILES / f"{code}.md").read_text(encoding="utf-8")
                if code in staged:
                    sample = read(STAGED / f"{code}.json")
                    messages = reviewed_blueprint(code, english, sample, profile, proof)
                    browser = blueprint_strings(read(DESKTOP / "browser" / f"{code}.json"))
                    self.assertEqual(browser, {key: messages[key] for key in browser})
                else:
                    messages = blueprint_strings(read(DESKTOP / f"{code}.json"))
                    self.assertEqual(messages.keys(), english.keys())
                    sample = {"source": digest({"desktop": english}), "desktop": messages}
                    self.assertEqual(read(STAGED / f"{code}.json"), sample)
                    self.assertEqual(proof["shipping"][code], digest({"sample": sample, "profile": profile}))
                for key, source in english.items():
                    with self.subTest(key=key):
                        self.assertEqual(findings("desktop", source, messages[key]), [])
                        self.assertFalse(foreign_scripts(row["script"], source, messages[key]))

    def test_android_assets_match_shared_reports(self):
        self.assertEqual({path.name for path in ANDROID_REPORTS.glob("*.json")},
                         {path.name for path in STAGED.glob("*.json")})
        for code in registry():
            with self.subTest(locale=code):
                self.assertEqual((ANDROID_REPORTS / f"{code}.json").read_bytes(),
                                 (STAGED / f"{code}.json").read_bytes())

    def test_rejects_drift(self):
        code = next(code for code, row in registry().items() if not row["shipping"])
        english = blueprint_strings(read(DESKTOP / "en.json"))
        sample = read(STAGED / f"{code}.json")
        proof = read(REVIEW)
        profile = (PROFILES / f"{code}.md").read_text(encoding="utf-8")
        for source, draft, style in [
            ({**english, "blueprint.install": "Activate"}, sample, profile),
            (english, {**sample, "desktop": {**sample["desktop"], "blueprint.days": "7"}}, profile),
            (english, sample, profile + " changed"),
        ]:
            with self.assertRaises(ValueError):
                reviewed_blueprint(code, source, draft, style, proof)
