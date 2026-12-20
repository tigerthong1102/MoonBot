"""Regression checks for preserving app language names across vendor merges."""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from chinese_names import LABELS, check, restore_prompt, review_versions
from progress import MODEL, independent_mobile
from resources import ROOT, digest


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

    def test_upstream_prompt_uses_script_before_fallback(self):
        for name in ("first-hour.ts", "quick-actions.ts", "setup-suggestions.ts"):
            path = Path(name)
            first = name == "first-hour.ts"
            code = "language" if first else "place.languageCode"
            lookup = 'new Intl.DisplayNames(["en"], { type: "language" }).of(' + code + ')'
            line = ('return (language && ' + lookup + ') || "fallback";' if first
                    else 'try { language = ' + lookup + ' ?? "English"; } catch { language = "English"; }')
            source = 'import { a } from "./module.ts";\r\n  ' + line
            result = restore_prompt(source, path)
            self.assertIn(f"chineseScript({code})?.english", result)
            self.assertEqual(restore_prompt(result, path), result)
            self.assertEqual(result.count("\r\n"), 2)
            self.assertEqual(result.count("import { chineseScript }"), 1)
            with self.assertRaisesRegex(ValueError, "prompt"):
                restore_prompt(source + "\n" + line, path)

    def test_unrecognized_wrap_cannot_silently_remove_the_script_guard(self):
        for name in ("server/host/first-hour.ts", "server/setup-suggestions.ts"):
            path = ROOT / name
            source = path.read_text(encoding="utf-8")
            guard = ("chineseScript(language)?.english || " if name.endswith("first-hour.ts")
                     else "chineseScript(place.languageCode)?.english ?? ")
            self.assertIn(guard, source)
            wrapped = source.replace("new Intl.DisplayNames", "new\n      Intl.DisplayNames")
            self.assertEqual(restore_prompt(wrapped, path), wrapped)
            with self.assertRaisesRegex(ValueError, "prompt"):
                restore_prompt(wrapped.replace(guard, ""), path)
            for options in ('{ type: "language", }', "{ fallback: 'code', type: 'language' }"):
                changed = source.replace(guard, "").replace('{ type: "language" }', options)
                with self.assertRaisesRegex(ValueError, "prompt"):
                    restore_prompt(changed, path)

    def test_prompt_sync_leaves_unknown_fallback_for_review(self):
        for name, suffix in [("first-hour.ts", ' ?? "English";'), ("setup-suggestions.ts", ' || "English";'),
                             ("quick-actions.ts", ' || "English";')]:
            with self.subTest(name=name):
                expression = ('return (language && new Intl.DisplayNames(["en"], { type: "language" }).of(language))'
                              if name == "first-hour.ts" else
                              'language = new Intl.DisplayNames(["en"], { type: "language" }).of(place.languageCode)')
                with self.assertRaisesRegex(ValueError, "prompt"):
                    restore_prompt('import { a } from "./module.ts";\n' + expression + suffix, Path(name))

    def test_prompt_sync_restores_the_multiline_product_lookup(self):
        path = ROOT / "server/setup-suggestions.ts"
        current = path.read_text(encoding="utf-8")
        unguarded = current.replace("chineseScript(place.languageCode)?.english ?? ", "")
        self.assertNotEqual(current, unguarded)
        self.assertEqual(restore_prompt(unguarded, path), current)

    def test_profile_equivalence_is_specific_to_the_display_name_edit(self):
        old_profiles = {
            "zh": "5a43374f8f9015d468020e3f01a721bf8207a88d68e56c0e10276f7e8d2a7c65",
            "zh-tw": "6795bdf6adda02a24955b0ccc82f5194f2986fa7c2de956438a4c030a192887a",
        }
        self.assertEqual(old_profiles.keys(), LABELS.keys())
        for code, prior in old_profiles.items():
            body = (ROOT / f"docs/localization/profiles/{code}.md").read_text(encoding="utf-8")
            versions = review_versions(code, body)
            self.assertEqual(versions, (digest(body), prior))
            source = {"ios": {"key": "Language"}, "android": {}}
            current = {"ios": {"key": LABELS[code][0]}, "android": {}}
            record = {"profile": prior, "result": digest({"ios/key": LABELS[code][0]})}
            proof = {"modelRequested": MODEL, "reasoningEffort": "high", "mobile": {code: record},
                     "mobileSource": digest({"ios/key": "Language"})}
            self.assertEqual(independent_mobile(proof, code, source, current, body), "reviewed-awaiting-verification")
            self.assertEqual(independent_mobile(proof, code, source, current, body + "new glossary"), "changed")
            self.assertEqual(independent_mobile(proof, code, source, source, body), "changed")
            self.assertEqual(review_versions(code, body + "new glossary"), (digest(body + "new glossary"),))
            self.assertEqual(review_versions("fr", body), (digest(body),))
