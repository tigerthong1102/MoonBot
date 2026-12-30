# Localization

StartupBot ships its translations inside the app. It does not contact a
translation service at runtime, and contributors do not need an API key.
English in `src/locales/en.json` is the desktop source. Other desktop JSON files
are overlays with per-key English fallback. See the [architecture and release criteria](localization/architecture.md).

## Language review policy

For every app language on desktop, web, iOS and Android, including staged
languages, native-speaker or other human linguistic approval is optional.
This policy supersedes the speaker and human translation review steps in
`CONTRIBUTING.md` and in every language profile, including those for billing,
permissions and sensitive actions. Keep profile
text unchanged as a record of the terminology and context used for prior work.
Do not record absent human approval as a defect or claim it on the basis of a model result.

Run the independent model reviews, verify meaning against the actual action,
and test the rendered screens. Resolve concrete errors and ambiguities before
acceptance. The [release criteria](localization/architecture.md#acceptance),
including evidence for each stage, still apply.

## Add or update a language

1. Use a lowercase BCP-47 filename such as `de.json` or `pt-br.json`.
2. Keep every key identical to an English key and preserve placeholders such
   as `{name}` exactly, including repeated placeholders.
3. Follow the registration and evidence checklist below before exposing a pack.
4. Run `pnpm i18n:check` and test the language from **Settings → General**.

Follow the language's style guide and glossary when one exists: [Brazilian Portuguese](localization-pt-br.md), [Italian](localization-it.md).

`pnpm i18n:check` is deterministic. It validates JSON structure, unknown or
empty entries, locale filename casing, placeholder parity, and the English
source hash recorded for each translated value. If English copy changes after
its hash was recorded, the old translation fails the check instead of silently
looking current. The legacy check accepts partial catalogs. The global commercial release check requires full coverage and review.

## Source hashes are recorded at release

`src/locales/source-hashes.json` holds, per language, the sha256 of the
English each translation was made from. A pull request normally does not edit it. After independent review, a refresh can use
`node scripts/generate-locale.mjs pt-br --accept` to record the reviewed source:

- a new translated key has no hash yet and counts as current;
- a removed key's hash is left in place and ignored;
- a key whose recorded hash no longer matches today's English fails the check.

The release bump (`prepare-release.yml`) runs
`node scripts/generate-locale.mjs --record-hashes` and commits the file with
the bump. For every translated key without a hash it records the hash of the
English the translation was written against: `git blame` finds the commit that
last changed the translated value, and the hash is of `en.json`'s text for
that key in that commit. If the English changed since, the key is recorded
stale, the script names it, and `pnpm i18n:check` fails in the bump PR until
the translation is refreshed. Without that history (no git, a shallow clone,
or a key `en.json` did not have in that commit) it hashes today's English and
prints a line saying so. It also drops the hashes of removed keys and
languages, and it never replaces an existing hash.

## Everyday maintenance

Run from the repository root with the project dependencies installed and Python 3.10 or newer. All examples below default to local processing. The Python tools use the standard library. CI runs the structural checks without model access.

| Task | Command |
| --- | --- |
| Show all target languages and gaps | `pnpm i18n:audit status` |
| Inspect one language | `pnpm i18n:audit status --locale vi` |
| Compare English desktop keys with the base branch | `pnpm i18n:audit diff --base origin/main` |
| Extract a review queue including unchanged values | `pnpm i18n:audit extract --locale vi --review --sensitive --surface ios --limit 40` |
| Estimate a focused update | `pnpm i18n:work translate --locale vi,es --namespace native.accountChat. --context "Account chat sign-in on desktop"` |
| Plan all changed desktop units | `pnpm i18n:work translate --locale all --base origin/main` |
| Separate exact matches from invalidated reviews | `python3 -B scripts/l10n/progress.py --locale all` |
| Count independent reviews still required | `pnpm i18n:review --section priority` |
| Validate catalogs, registrations, pilot and offline tooling | `pnpm i18n:verify` |
| Write the live inventory | `python3 -B scripts/l10n/audit.py report > .omb-scratch/locales.json` |
| Check the complete commercial target | `pnpm i18n:audit release` |

The translation planner skips a desktop translation whose English source hash already matches, even if the key differs from the selected base. A changed English key with no hash remains in the queue. For disabled languages the planner verifies staged source, candidate and profile digests before using the account and sharing drafts. Desktop planning also reuses independently checked computer control messages from `localization/staging/cua/`. The records in `shared/localization/cua-reviews.json` bind each draft to its language profile and the English control messages. Run `python3 -B scripts/l10n/work.py translate --locale ar --namespace computer.linux.` to check the match count without a network request. `stagedMatches` counts translation work avoided in the selected scope. Actual catalog entries take precedence. Mobile matches are restricted to the corresponding Android identifier or iOS table and identifier. If a draft is stale, independently review the changes before refreshing the evidence. The planner never enables a language or counts drafts toward release coverage.

The independent mobile passes and account draft checks are tracked separately in `shared/localization/review-progress.json`. A mobile result hashes the iOS and Android catalogs together, keyed by platform, table and message. Keep this record tied to the exact reviewed English, profile and corrected copy. The account snapshot uses the full reviewed draft and its English source. A change invalidates the corresponding comparison. The independent CLI counts in the same report only include its own local receipts. They can overlap with the separate reviews. A reviewed draft or a corrected mobile file still needs final verification before commercial acceptance.

The desktop review log in `shared/localization/desktop-reviews.json` records individual sections of the shipping packs. Run `python3 -B scripts/l10n/progress.py --locale all` to find changed source, target or style files. A section covers only the stated key prefix. Keep the final device and full application verdicts separate from this record.

### Work one queue

1. Read the language profile under `docs/localization/profiles/`. Check the screen, actor, button, recipient and actual consequences. Resolve ambiguous source wording first. Narrow the namespace until a single context accurately describes it. Inspect the dry-run counts. Use the completed pilot's actual input, cached input and output and an explicit batch bound to estimate usage. A word count alone cannot establish a price.
2. For model work, confirm existing ChatGPT access, ordinary usage and remaining limits. Use only GPT-6.3 Astra at high effort. Never supply an API key, enable paid credits or substitute a different model. See [Codex pricing](https://developers.openai.com/codex/pricing/). To execute one planned batch, append `--execute --max-batches 1` to the focused command. The worker requires an explicit UI context. It starts a fresh ephemeral Codex CLI session and excludes user content, account data and credentials from the assignment. Use only public product strings and context. The generated output stays in the ignored `.omb-scratch/l10n` directory.
3. Run the same command with `review`, then `semantic`, in place of `translate` and add `--draft <saved translation JSON>`. Keep the original context, locale, surface, namespace and base. Each reviewer sees source and candidate without the author's explanation. Use `pnpm i18n:review --locale vi --section mobile --size 120 --execute --max-batches 1` for a fresh inspection of already installed values. Check saved request model, effort, thread, measured usage and CLI status. Request metadata records the selection. It cannot attest the service's hidden execution details.
4. Inspect the findings against the code and resolve material ambiguities. Edit only the intended values in JSON, strings or XML. Recheck native parity, exact labels quoted in instructions, placeholders, bidirectional identifiers, formatting and consent. The tool cannot overwrite a checked-in correction. Use Git for rollback. Review the diff before accepting any source hash. Existing hash guidance above applies only to fully reviewed desktop changes.
5. Re-run `pnpm i18n:verify`, relevant native tests and the rendered checks below. Request an independent `final` pass on the actual wording. Ensure findings and evidence refer to the final build. A changed context or glossary needs a new review even if the spelling stayed the same.
6. On interruption retain the ignored cache and run the same command. The worker validates prior results and skips matching assignments. A failed batch gets no successful receipt. Inspect the error and split the affected namespace if necessary. Stop when included usage is unavailable. Never check raw transcripts into Git.

### Register a language

Keep a stable lowercase ID, canonical BCP 47 tag, supported writing system, direction, aliases, English and local names, iOS tag and Android qualifier in the registry. Add the research profile before translation. Keep the shipping flag off until the desktop catalog and literal loader, mirrored language names, iOS app and extension catalogs, permission descriptions, language picker, Android main and preview resources, and locale configuration are ready. Update registration tests and Android and iOS layout fixtures together. Read existing platform maps before adding legacy qualifiers. Update the registry count only for an approved change to product scope.

### Rendering and release

- Run `node --experimental-strip-types scripts/l10n/render.ts /path/to/chrome .omb-scratch/login-shots` with a local Chrome executable. The synthetic account bridge exercises offline sign-in and chat at 320, 390 and 800 pixels. It checks gutters, touch targets, mixed-direction message alignment, consent, switching conversations, draft restoration and the logout prompt. Each of the 69 fixtures supplies the complete account chat namespace. Missing local labels fail this check. The 50 staged samples use the desktop and mobile keys selected by `scripts/l10n/pilot.py`. The native export keeps platform-specific entries separate. For example, the trusted computer explanation names a phone on Android and a device on iOS. Android share sheet messages use positional arguments and stay separate from iOS share extension messages. The offline tests check the platform mappings and counts. The fixtures do not change the installed language list. This test cannot qualify the installed Electron shell.
- Run `node --experimental-strip-types scripts/l10n/render-web.mjs /path/to/chrome .omb-scratch/web-shots` to measure the shipping Inbox and mobile web templates offline at 320 and 390 pixels. Inspect sign-in, code delivery, browser approval, account deletion, daily schedules, conversation invitations and desktop pairing. Each view runs in light mode and in dark mode with a 20 px root font. Inspect language names and signed-in controls in both directions. The harness sets UI states directly and checks layout, not server behavior. Check the same flows on devices with a software keyboard.
- Build with `pnpm exec vite build --manifest`, then run `python3 -B scripts/l10n/bundle.py dist` against the actual output directory. Check load times separately on comparable hardware.
- Run `node --experimental-strip-types scripts/l10n/render-recovery.mjs /path/to/chrome dist .omb-scratch/recovery-shots` after building. This uses the compiled stylesheet with the sign-in and local approval React views, including landscape, long addresses, RTL and saved-account recovery.
- Run `DEVICE_SCENES=1 node --experimental-strip-types scripts/l10n/render-billing.mjs /path/to/chrome dist .omb-scratch/device-shots` to inspect the Devices page with synthetic data. Confirm that full access and guest access are distinguishable, codes and addresses stay left to right, and translated controls remain reachable on narrow screens.
- For Android use the same test origin as native CI. From `android/` run `./gradlew -PstartupbotMobileOrigin=https://mobile.example.invalid -PstartupbotInboxOrigin=https://inbox.example.invalid :app:assemblePreview :app:testDebugUnitTest`. The small-screen suite uses Compose and Robolectric. The scanner tests cover the camera prompt, denial, settings and startup failure with large text in portrait and landscape. Check actual permission transitions and camera startup on hardware. Repeat on representative devices with the keyboard, large fonts, rotation and TalkBack.
- For iOS follow `.github/workflows/startupbot-vietnamese.yml` in an isolated simulator using the fixture compilation flag. Run the app language, localization layout and Vietnamese onboarding suites. Review the per-language screenshot attachments and exercise VoiceOver on a device.
- To audit Swift references, build the app and both extensions with `SWIFT_EMIT_LOC_STRINGS=YES` using fresh DerivedData. Run `python3 -B scripts/l10n/swift_audit.py "$DERIVED_DATA/Build/Intermediates.noindex/StartupBot.build/Debug-iphonesimulator"`. Review the reported table, source, line and other possible tables. The compiler can report a key under the default table before a view supplies a named table. Check each caller, including language self-names, symbols and interpolation. Review runtime strings, verbatim copy and conditional expressions separately.
- Export staged compiler fixtures with `python3 -B scripts/l10n/pilot.py --export .omb-scratch/native-drafts` into a new directory. Use the installed SDK tools to compile the two catalogs and Android resources. Never package drafts as approved translations. The offline check matches staged files to the disabled language list and the reviewed source, candidate and profile digests in `shared/localization/review-progress.json`. The historical `stagedSignIn` fields cover the whole staged pack, including sharing, connection setup and platform-specific messages. Refresh those digests only after independent review of changed units.
- Check each locale against the [acceptance requirements](localization/architecture.md). Run the commercial gate before a 69-language release. Retain complete acceptance evidence in addition to hosted CI and verify physical devices, installed desktop distributions, offline switching, persistence and upgrades. No verification command publishes a release.

## Business reports

Business templates share the files in `shared/business-reports/` across the native apps and browser previews. Shipping packs mirror the existing desktop catalog. The Android app bundles identical JSON under `android/app/src/main/assets/business-reports/`. After an approved change, copy each revised locale to that directory and run `python3 -B -m unittest discover -s scripts/l10n -p test_blueprint_drafts.py` to verify both copies. The mobile language picker remains limited to shipping languages. The desktop planner reuses the reviewed messages in this directory when the English text, language profile and draft match `shared/localization/blueprint-reviews.json`. Check one language with `python3 -B scripts/l10n/work.py translate --locale ar --namespace blueprint.`. When a language ships, move its reviewed values into the desktop catalog and its matching entry from `drafts` to `shipping`. Recheck edits before updating the record. This workflow leaves the language picker unchanged.
