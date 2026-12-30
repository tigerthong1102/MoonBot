"""Local regression tests. No subprocess may reach a model in CI."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from swift_audit import extracted, TARGETS
from progress import desktop_sections, independent_mobile
from record import missing_records
from pilot import IOS_ONLY, check as check_account, source as account_source, export as export_account, reviewed_draft, check_instruction_limit, STAGING
from audit import MODEL, evidence, source_delta
from resources import registry, read, digest, findings, unique, sensitive, foreign_scripts
from review import validate as validate_coverage
from work import assignment, batches, invoke, validate, staged_candidates, needs_translation, main as plan_work


class OfflineTests(unittest.TestCase):
    def test_record_missing_only_on_current_complete_review(self):
        source = {"plan.a": "a", "plan.b": "b"}
        target = {"plan.a": "A", "plan.b": "B"}
        result = {"result": digest(target), "profile": digest("p"), "reviewed": 2}
        section = {"source": digest(source), "units": 2, "locales": {"vi": result}}
        proof = {"modelRequested": MODEL, "reasoningEffort": "high", "sections": {"plan.": section}}
        def candidates(profile="p", original=source, translated=target):
            return missing_records(proof, "vi", {**original, "other.a": "x"},
                                   {**translated, "other.a": "X"}, profile, {"plan.a": "stale"})
        self.assertEqual(candidates(), {"plan.b": digest("b")})
        self.assertFalse(candidates(profile="new"))
        self.assertFalse(candidates(original={**source, "plan.a": "changed"}))
        self.assertFalse(candidates(translated={**target, "plan.b": "changed"}))
        self.assertFalse(candidates(translated={}))
        result["reviewed"] = 1
        self.assertFalse(candidates())

    def test_account_instructions_match_visible_actions(self):
        english = account_source()
        for surface, key, error in (
            ("desktop", "native.menu.accountChat", "wrong menu"),
            ("mobile", "mobile_sign_in", "wrong action"),
            ("desktop", "native.accountChat.sign", "wrong action"),
            ("desktop", "personalInbox.signIn", "wrong action"),
            ("mobile", "mobile_device_pending", "instructions differ"),
        ):
            with self.subTest(key=key):
                sample = read(STAGING / "ar.json")
                check_account(sample, english)
                sample[surface][key] = "unrelated"
                with self.assertRaisesRegex(ValueError, error):
                    check_account(sample, english)

    def test_share_instruction_limit_allows_localized_digits_and_separators(self):
        check_instruction_limit("۲۰٬۰۰۰")
        check_instruction_limit("20 000")
        with self.assertRaisesRegex(ValueError, "share_instruction_limit"):
            check_instruction_limit("2,000")

    def test_analytics_consent_names_the_product_and_recipient(self):
        english = account_source()
        title, details = "share_google_analytics", "google_analytics_details"
        self.assertIn("StartupBot", english["mobile"][title])
        self.assertIn("Google Analytics", english["mobile"][details])
        sample = read(STAGING / "ar.json")
        check_account(sample, english)
        sample["mobile"][title] = sample["mobile"][title].replace("StartupBot", "Example")
        with self.assertRaisesRegex(ValueError, "share_google_analytics.*brand"):
            check_account(sample, english)
        for replacement in ("Google", "Example"):
            with self.subTest(replacement=replacement):
                sample = read(STAGING / "ar.json")
                sample["mobile"][details] = sample["mobile"][details].replace("Google Analytics", replacement)
                with self.assertRaisesRegex(ValueError, "analytics consent"):
                    check_account(sample, english)

    def test_staged_connection_disclosure_names_credential_recipient(self):
        sample = read(STAGING / "ar.json")
        english = account_source()
        check_account(sample, english)
        key = "mobile_connect_disclosure"
        sample["mobile"][key] = sample["mobile"][key].replace("MISA", "Example")
        with self.assertRaisesRegex(ValueError, "MISA"):
            check_account(sample, english)

    def test_staged_share_review_requires_current_source_target_and_profile(self):
        english = account_source()
        sample = read(STAGING / "ar.json")
        proof = {"modelRequested": MODEL, "reasoningEffort": "high", "stagedSignInSource": digest(english),
                 "stagedSignIn": {"ar": digest(sample)}, "stagedProfiles": {"ar": digest("profile")}}
        self.assertTrue(reviewed_draft(proof, "ar", english, sample, "profile"))
        self.assertFalse(reviewed_draft(proof, "ar", english, sample, "different"))
        self.assertFalse(reviewed_draft(proof, "ar", {}, sample, "profile"))
        self.assertFalse(reviewed_draft(proof, "ar", english, {**sample, "source": "x"}, "profile"))
        sample["mobile"]["share_file_limit"] = "Too large"
        self.assertFalse(reviewed_draft(proof, "ar", english, sample, "profile"))
        with self.assertRaisesRegex(ValueError, "share_file_limit.*format"):
            check_account(sample, english)

    def test_changed_base_does_not_retranslate_current_entries(self):
        current = digest("Send")
        self.assertFalse(needs_translation("desktop", "Send", "Gửi", current, True, "Latn"))
        self.assertTrue(needs_translation("desktop", "Send", "Gửi", digest("Old"), False, "Latn"))
        self.assertTrue(needs_translation("desktop", "Send", "Gửi", None, True, "Latn"))
        self.assertFalse(needs_translation("desktop", "Send", "Gửi", None, False, "Latn"))
        self.assertTrue(needs_translation("desktop", "Send", None, current, True, "Latn"))
        self.assertTrue(needs_translation("desktop", "Send", "Gửi {amount}", current, True, "Latn"))
        self.assertTrue(needs_translation("desktop", "Send", "Gửi試", current, True, "Latn"))

    def test_planner_skips_matching_work_but_exposes_it_to_review(self):
        def run(mode, code, key, *args):
            argv = ["work.py", mode, "--locale", code, "--namespace", key, *args]
            with patch("sys.argv", argv), patch("builtins.print") as report, patch("work.invoke") as execute:
                plan_work()
            execute.assert_not_called()
            return json.loads(report.call_args.args[0])

        with patch("work.subprocess.check_output", return_value=b"{}"):
            matching = run("translate", "vi", "native.accountChat.", "--base", "older")
        self.assertEqual(matching["units"], 0)
        sample = read(STAGING / "ar.json")
        units = sum(k.startswith("native.accountChat.") for k in sample["desktop"])
        self.assertGreater(units, 0)
        planned = run("translate", "ar", "native.accountChat.")
        self.assertEqual((planned["units"], planned["stagedMatches"]), (0, units))
        self.assertEqual(run("review", "ar", "native.accountChat.")["units"], units)
        self.assertEqual(run("translate", "ar", "preview/share_", "--surface", "android")["stagedMatches"], 0)

    def test_only_verified_staged_units_are_reused_in_their_own_context(self):
        from resources import ios_units
        english = account_source()
        sample = read(STAGING / "ar.json")
        proof = {"modelRequested": MODEL, "reasoningEffort": "high", "stagedSignInSource": digest(english),
                 "stagedSignIn": {"ar": digest(sample)}, "stagedProfiles": {"ar": digest("profile")}}
        ios = ios_units()
        def reuse(surface, profile="profile"):
            return staged_candidates(surface, proof, "ar", english, sample, profile, ios)
        self.assertEqual(reuse("desktop"), sample["desktop"])
        phone = "ui_you_choose_which_trusted_computer_this_phone_connects_to"
        self.assertEqual(reuse("android"), {"main/" + k: v for k, v in sample["mobile"].items() if k not in IOS_ONLY})
        self.assertEqual(len(reuse("android")), 170)
        self.assertEqual(reuse("android")["main/mobile_native_retry"], sample["mobile"]["mobile_native_retry"])
        self.assertNotIn("main/ui_onboardingcopy_welcome_connect", reuse("android"))
        mobile = reuse("ios")
        self.assertEqual(len(mobile), 127)
        for key in ("mobile_native_factor", "mobile_native_credentials", "mobile_native_password"):
            identity = "App/StartupBotMobile/" + english["mobile"][key]
            self.assertEqual(mobile[identity], sample["mobile"][key])
        self.assertNotIn("App/StartupBotMobile/" + english["mobile"]["mobile_native_retry"], mobile)
        self.assertEqual(mobile["App/Localizable/Messages"], sample["mobile"]["ui_messages"])
        self.assertEqual(mobile["App/Localizable/You choose which trusted computer this device connects to."],
                         sample["mobile"]["ios_trusted_computer"])
        self.assertNotIn("App/Localizable/" + english["mobile"][phone], mobile)
        self.assertEqual(mobile["App/Localizable/Scan QR code"], sample["mobile"]["ui_scan_qr_code"])
        for key in ("pairing_camera_denied", "pairing_camera_failed"):
            self.assertNotIn("App/Localizable/" + english["mobile"][key], mobile)
            self.assertIn("main/" + key, reuse("android"))
        self.assertIn("App/Localizable/Build Your AI Team", mobile)
        self.assertEqual(mobile["App/StartupBotMobile/Send desktop tasks to my receiving computer"],
                         sample["mobile"]["mobile_allow_drafts"])
        self.assertNotIn("App/StartupBotMobile/" + english["mobile"]["share_unconfirmed"], mobile)
        with self.assertRaisesRegex(ValueError, "Review staged"):
            reuse("desktop", "changed")
        sample["mobile"]["share_file_limit"] = "Changed"
        with self.assertRaisesRegex(ValueError, "Review staged"):
            reuse("android")

    def test_native_account_exports_respect_platform_and_table(self):
        english = account_source()
        samples = {"en": english, "ar": read(STAGING / "ar.json")}
        with TemporaryDirectory() as tmp:
            out = Path(tmp)
            rows = registry()
            export_account(out, rows, samples)
            local = read(out / "Localizable.xcstrings")["strings"]
            account = read(out / "StartupBotMobile.xcstrings")["strings"]
            arabic = samples["ar"]["mobile"]
            self.assertEqual(english["mobile"]["ui_connect_a_computer"], "Connect Computer")
            self.assertEqual(local["Connect a computer"]["localizations"]["ar"]["stringUnit"]["value"],
                             arabic["ui_connect_a_computer"])
            self.assertNotIn("Connect Computer", local)
            api = read(out / "ConnectAPI.xcstrings")["strings"]
            directory = read(out / "ConnectorDirectory.xcstrings")["strings"]
            self.assertEqual(len(api), 11)
            self.assertEqual(len(directory), 12)
            for key, table in (
                ("mobile_connect_disclosure", api),
                ("mobile_connect_paste_hint", api),
                ("mobile_connect_paste_error", api),
                ("mobile_connect_help", api),
                ("mobile_connect_files", directory),
                ("mobile_connect_needs_pairing", local),
            ):
                name = english["mobile"][key]
                self.assertEqual(table[name]["localizations"]["ar"]["stringUnit"]["value"], arabic[key])
                self.assertNotIn(name, account)
                self.assertIn(f'name="{key}"', (out / "res" / rows["ar"]["folder"] / "strings.xml").read_text())
            for key in ("share_google_analytics", "google_analytics_details"):
                name = english["mobile"][key]
                self.assertEqual(local[name]["localizations"]["ar"]["stringUnit"]["value"], arabic[key])
                self.assertNotIn(name, account)
                self.assertIn(f'name="{key}"', (out / "res" / rows["ar"]["folder"] / "strings.xml").read_text())
            self.assertEqual(
                local["The file and draft together must fit within 8 KiB."]["localizations"]["ar"]["stringUnit"]["value"],
                arabic["mobile_import_text_limit"],
            )
            for key, identity in {
                "mobile_erase_history_confirm": "Permanently erase all standalone chats for this account from the active chat database? Inbox, wallet records and backups are outside this action.",
                "mobile_allow_drafts": "Send desktop tasks to my receiving computer",
                "mobile_code_uncertain": "We could not confirm that the code was sent. Check your email, or request another code.",
            }.items():
                for locale, batch in samples.items():
                    self.assertEqual(account[identity]["localizations"][locale]["stringUnit"]["value"],
                                     batch["mobile"][key])
            self.assertNotIn(english["mobile"]["mobile_logout_confirmation"], account)
            xml = out / "res" / rows["ar"]["folder"] / "strings.xml"
            self.assertIn('name="mobile_logout_confirmation"', xml.read_text())
            self.assertIn('name="share_unconfirmed"', xml.read_text())
            self.assertIn("%2$d", xml.read_text())
            for key, identity in IOS_ONLY.items():
                self.assertNotIn(key, xml.read_text())
                if identity.startswith("App/StartupBotMobile/"):
                    self.assertEqual(account[identity.split("/", 2)[2]]["localizations"]["ar"]["stringUnit"]["value"], arabic[key])
            self.assertIn("ui_you_choose_which_trusted_computer_this_phone_connects_to", xml.read_text())
            self.assertEqual(local["You choose which trusted computer this device connects to."]["localizations"]["ar"]["stringUnit"]["value"],
                             arabic["ios_trusted_computer"])
            self.assertNotIn(english["mobile"]["share_unconfirmed"], account)
            self.assertNotIn(english["mobile"]["share_unconfirmed"], local)
            english["mobile"]["mobile_import_text"] = "Different English text"
            with self.assertRaisesRegex(ValueError, "Different iOS context"):
                export_account(out, rows, samples)

    def test_dictionary_integrity(self):
        with self.assertRaises(ValueError):
            unique([("x", 1), ("x", 2)])
        self.assertEqual(digest({"a": 1, "b": 2}), digest({"b": 2, "a": 1}))

    def test_delta_includes_removed_and_changed_arguments(self):
        self.assertEqual(source_delta({"x": "{a}", "y": ""}, {"x": "{b}", "z": ""}),
                         {"added": ["z"], "removed": ["y"], "changed": ["x"], "arguments": ["x"]})

    def test_variables_formats_and_corruption(self):
        self.assertIn("variables", findings("desktop", "{x} {x}", "{x}"))
        self.assertIn("format", findings("android", "%1$s", "%2$s"))
        self.assertIn("format", findings("ios", "%lld", "%@"))
        self.assertIn("corrupt", findings("ios", "a", "a\u202e"))
        self.assertIn("urls", findings("desktop", "https://example.invalid", "link"))
        self.assertIn("brand", findings("desktop", "OpenRouter", "Open Router"))
        self.assertNotIn("brand", findings("ios", "StartupBot", "StartupBot에서"))
        self.assertIn("brand", findings("ios", "StartupBot", "StartupBots"))
        self.assertNotIn("format", findings("ios", "%1$@ %%", "%% %1$@"))
        self.assertTrue(sensitive("confirm", "ok"))

    def test_url_commas_in_prose_and_paths(self):
        example = "Use https://example.invalid/a,b, then save"
        self.assertNotIn("urls", findings("desktop", example, "https://example.invalid/a,b"))
        self.assertIn("urls", findings("desktop", example, "https://example.invalid/ab"))
        self.assertIn("urls", findings("desktop", example, "https://example.invalid/a,c"))
        self.assertIn("urls", findings("desktop", "https://example.invalid/a,", "https://example.invalid/a"))

    def test_foreign_script_detection_respects_names_and_quoted_source(self):
        self.assertEqual(foreign_scripts("Latn", "Read", "A Б"), {"CYRILLIC"})
        self.assertEqual(foreign_scripts("Jpan", "AI", "AI 日本語 ひらがな カタカナ"), set())
        self.assertEqual(foreign_scripts("Latn", "Follow 日本語", "日本語"), set())

    def test_review_assignment_cannot_omit_lines(self):
        items = [["x", "a", "b"]]
        with self.assertRaises(ValueError):
            validate_coverage(items, {"reviewed": 0, "issues": []})
        with self.assertRaises(ValueError):
            validate_coverage(items, {"reviewed": 1, "issues": [[1, "major", "out of range", ""]]})
        validate_coverage(items, {"reviewed": 1, "issues": []})

    def test_batches_use_exact_semantic_inputs(self):
        self.assertEqual(list(batches([1, 2, 3], 2)), [[1, 2], [3]])
        row = dict(id="en", tag="en", script="Latn")
        units = [{"key": "a", "source": "{foo}"}]
        job = assignment(row, "desktop", units, "menu", "translate", "v1")
        for key in ("surface", "mode", "context", "profile", "script", "locale", "model"):
            self.assertNotEqual(digest(job), digest({**job, key: "changed"}))
        with self.assertRaises(ValueError):
            validate(job, {"a": "missing"})
        with self.assertRaises(ValueError):
            validate(job, {"b": "{foo}"})
        with self.assertRaises(ValueError):
            validate({**job, "mode": "semantic"}, {"a": {"severity": "none", "finding": "ok"}})

    def test_desktop_pass_tracks_changed_and_new_keys_in_its_namespace(self):
        sample = {"a.example": "example"}
        record = {"result": digest(sample), "profile": digest("p")}
        section = {"source": digest(sample), "units": 1, "locales": {"en": record}}
        proof = {"modelRequested": MODEL, "reasoningEffort": "high", "sections": {"a.": section}}
        def status(source=sample, target=sample, profile="p", code="en"):
            return desktop_sections(proof, code, source, target, profile)["a."]
        self.assertEqual(status(target={**sample, "b.other": "another"}), "reviewed-awaiting-verification")
        self.assertEqual(status(code="vi"), "pending")
        self.assertEqual(status(profile="new"), "changed")
        self.assertEqual(status(source={**sample, "a.new": "new"}), "changed")
        self.assertEqual(status(target={"a.example": "different"}), "changed")
        self.assertEqual(status(target={}), "changed")

    def test_no_evidence_does_not_qualify(self):
        self.assertFalse(any(evidence("en", "old", "stale").values()))

    def test_phone_review_is_specific_to_both_platforms_and_profile(self):
        sample = {"ios": {"key": "a"}, "android": {"key": "b"}}
        fingerprint = digest({"ios/key": "a", "android/key": "b"})
        proof = {"modelRequested": MODEL, "reasoningEffort": "high", "mobileSource": fingerprint,
                 "mobile": {"en": {"profile": digest("p"), "result": fingerprint}}}
        self.assertEqual(independent_mobile(proof, "en", sample, sample, "p"), "reviewed-awaiting-verification")
        self.assertEqual(independent_mobile(proof, "de", sample, sample, "p"), "pending")
        self.assertEqual(independent_mobile(proof, "en", sample, sample, "q"), "changed")
        for surface in sample:
            changed = {**sample, surface: {"key": "c"}}
            self.assertEqual(independent_mobile(proof, "en", changed, sample, "p"), "changed")
            self.assertEqual(independent_mobile(proof, "en", sample, changed, "p"), "changed")

    def test_swift_extraction_is_scoped_to_the_target_and_table(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            shared = root / "Shared"
            shared.mkdir()
            swift = shared / "Fixture.swift"
            swift.touch()
            (shared / "Named.xcstrings").write_text(json.dumps({"strings": {"item": {}}}))
            fixture = dict(source=str(swift), tables={"Named": [{"key": "item"}], "Localizable": [{"key": "item"}]})
            with self.assertRaises(ValueError):
                extracted(root, root)
            for target in TARGETS:
                directory = root / (target + ".build") / "Objects-normal" / "arm64"
                directory.mkdir(parents=True)
                (directory / "Fixture.stringsdata").write_text(json.dumps(fixture))
            report = extracted(root, root)
            self.assertEqual(report["StartupBot"]["missing"], [
                dict(table="Localizable", key="item", references=["Shared/Fixture.swift:0"], alsoIn=["Named"])
            ])
            self.assertEqual(len(report["StartupBotShareExtension"]["missing"]), 2)
            self.assertEqual(len(report["StartupBotWidgets"]["missing"]), 1)

    def test_all_app_review_modes_override_historical_signoff_without_editing_input(self):
        from types import SimpleNamespace
        from review import TASK
        from work import INSTRUCTIONS, LANGUAGE_POLICY
        job = {"profile": "Require additional native review of billing and permissions before release."}
        events = [{"type": "thread.started", "thread_id": "fixture"},
                  {"type": "item.completed", "item": {"type": "agent_message", "text": "{}"}},
                  {"type": "turn.completed"}]
        for instruction in [*INSTRUCTIONS.values(), TASK]:
            with self.subTest(instruction=instruction), patch.dict(os.environ, CI=""), patch("work.subprocess.run") as run:
                run.side_effect = [SimpleNamespace(returncode=0, stderr="", stdout="Logged in using ChatGPT"),
                                   SimpleNamespace(returncode=0, stdout="\n".join(map(json.dumps, events)))]
                invoke(instruction, job)
                prompt = run.call_args.kwargs["input"]
                self.assertTrue(prompt.startswith(LANGUAGE_POLICY + "\n" + instruction + "\n"))
                self.assertIn("human linguistic approval is optional", LANGUAGE_POLICY)
                self.assertEqual(json.loads(prompt.splitlines()[-1]), job)

    def test_ci_cannot_run_inference(self):
        with patch.dict(os.environ, CI="true"), patch("work.subprocess.run") as command:
            with self.assertRaises(RuntimeError):
                invoke("", {})
            command.assert_not_called()


if __name__ == "__main__":
    unittest.main()
