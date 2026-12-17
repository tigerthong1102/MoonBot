"""Regression checks for preserving app language names across vendor merges."""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from chinese_names import LABELS, check, review_versions
from resources import DATA, ROOT, digest, read


class ScriptNames(unittest.TestCase):
    def test_sync_preserves_platform_and_company_ids_and_unrelated_copy(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            expected = {}
            for name in ("shared/app-language-names.json", "shared/localization/registry.json",
                         "ios/App/AppLanguage.swift", "docs/localization/profiles/zh.md",
                         "docs/localization/profiles/zh-tw.md"):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                text = (ROOT / name).read_text(encoding="utf-8").replace("\n", "\r\n")
                expected[path] = text.encode()
                for native, english, _ in LABELS.values():
                    text = text.replace(native, "Wrong label").replace(english, "Wrong name")
                path.write_bytes(text.encode())
            index = root / "src/locales/index.ts"
            index.parent.mkdir(parents=True)
            index.write_text('{ code: "zh-tw", label: "Wrong" },\n', encoding="utf-8")
            expected[index] = '{ code: "zh-tw", label: "繁體中文" },\n'.encode()
            preference = root / "src/lib/language-preference.ts"
            preference.parent.mkdir(parents=True)
            alias = 'const aliases = {"繁體中文' + '（台灣）": "zh-tw"};'
            preference.write_text(alias, encoding="utf-8")
            expected[preference] = alias.encode()
            with self.assertRaisesRegex(ValueError, "chinese_names"):
                check(root)
            with redirect_stdout(StringIO()):
                check(root, write=True)
            check(root)
            self.assertEqual({p: p.read_bytes() for p in expected}, expected)
            swift = root / "ios/App/AppLanguage.swift"
            swift.write_bytes(expected[swift].replace(b"var label", b"var renamed"))
            index.write_bytes(b'{ code: "zh", label: "Changed" }')
            with self.assertRaisesRegex(ValueError, "Swift"):
                check(root, write=True)
            self.assertIn(b"Changed", index.read_bytes())

    def test_profile_equivalence_is_specific_to_the_display_name_edit(self):
        for code in LABELS:
            body = (ROOT / f"docs/localization/profiles/{code}.md").read_text(encoding="utf-8")
            versions = review_versions(code, body)
            prior = read(DATA / "review-progress.json")["mobile"][code]["profile"]
            self.assertEqual(versions, (digest(body), prior))
            self.assertEqual(review_versions(code, body + "new glossary"), (digest(body + "new glossary"),))
            self.assertEqual(review_versions("fr", body), (digest(body),))
