# Localization architecture and acceptance

## Decision

Use the existing offline catalog formats. The renderer imports English statically and one overlay by name on demand. The server needs only keys prefixed by `server.`. Its packaged build generates lazy factories for that subset. Its source runner filters one raw pack per cache miss. Both retain at most three non-English server packs. Historical notice matching builds a per-key index on demand, so the first reverse lookup can still read every pack. The Electron main process retains English and up to two additional packs after English is loaded.

`shared/localization/registry.json` is the target inventory. Preserve stored company IDs such as `zh-tw` and `pt-br`. Use the supplied platform tags in their respective environments. Explicit script mismatches cannot degrade into a different writing system. The renderer prefers the first supported system language when no explicit setting applies. System and app overrides remain separate. Search matches local names, English names and tags. Only shipping rows are selectable. Fallback keeps earlier partial packs usable while the commercial gate remains closed.

The desktop, iOS and Android catalogs have distinct message identities. A similar name is insufficient to merge contexts. Treat the same stable key in a different table, a changed action, changed permission, changed recipient or changed price as a new review input. Preserve English Swift lookup keys while editing their displayed English values. Inspect plural variants separately. The inventory counts a plural message once using its other variant. The native parity tests and compilers check resources beyond this inventory.

Maintain Apple string catalogs and localized permission descriptions alongside Android resources, locale config and native pickers. Bundle them at build time. No translation service is involved at runtime. Match the platform's bidirectional layout, constrain and center the onboarding column, align prose to the reading edge, and allow long actions to wrap and scroll. Treat email, verification codes and literal hostnames as left-to-right identifiers. Preserve the person's writing direction in their own messages.

See [Apple string catalogs](https://developer.apple.com/documentation/xcode/localizing-and-varying-text-with-a-string-catalog), [Android app languages](https://developer.android.com/guide/topics/resources/app-languages) and [Unicode LDML](https://www.unicode.org/reports/tr35/). The profiles record language-specific sources, proposed terminology and open questions. They are working references pending qualification.

## Acceptance

The [language review policy](../localization.md#language-review-policy) applies to all app surfaces and overrides earlier profile requirements for human linguistic review. No native-speaker sign-off is required.

A structural pass is necessary. Commercial acceptance also needs full translated coverage on each surface, fresh reviewed source records, no critical or major open findings, no blocking layout defects, and evidence for the exact revisions in the offline release check. No locale gains approval by being selectable or by compiling. Keep new drafts outside the built app under `localization/staging/` until the relevant resources, tests and registration are integrated.

Review accuracy, completeness, fluency, terminology, locale conventions, style, comprehension and implications for the person taking an action. A critical error can cause unauthorized disclosure, unintended payment, data loss or an inverted action. A major error changes meaning, hides a limitation or prevents a task. Minor issues affect clarity without altering the action. A preference is an equally valid alternative. Reconstruct sensitive text independently and verify the action against the actual control, backend route, recipient, amount, frequency, reversibility and effect of declining. Resolve material regional ambiguity against the source, screen and product behavior. Keep legal and compliance decisions in their own review process.

Collect evidence for each stage in a locale record in `shared/localization/acceptance/<id>.json` only after performing the work. Fields `source` and `translation` are the full SHA-256 values in the audit report, `profile` hashes the profile text and `model` is the requested model. Record `openBlockingFindings` as an integer. For every stage in `scripts/l10n/audit.py` supply an evidence reference to the reviewed artifact. The evidence must identify the exact revision, environment, result and limitations. A maintainer must verify those references. Never populate missing stages with placeholders or imply a human sign-off from model reviews.

## Chinese script names and review evidence

The native labels are 简体中文 and 繁體中文. Their English names are Simplified Chinese and Traditional Chinese. Resolve explicit scripts before region aliases. Keep the company identifiers `zh` and `zh-tw` stable in storage, network traffic, platform resources and existing links.

The display names in the first and third lines of the two Chinese profiles changed. No instructions, vocabulary, samples or regional formatting guidance changed. `review_versions` accepts the two exact before-and-after profile digest pairs for reusing matching independent review receipts. A change anywhere else in either profile invalidates that equivalence. New receipts use the current profile digest. Source text, translations, model, rubric and final release evidence still require their own checks.

## Website

Reuse canonical tags, aliases, script and direction, style references, protected terms, source fingerprints, review receipts and offline checks. Keep website copy in its own namespace. Account eligibility, price, cancellation, SEO description and store disclosures need website-specific context. Preserve explicit language selection across visits, serve a matching localized document with the correct lang and dir, generate canonical and reciprocal alternate URLs only for published pages, and avoid indexing untranslated fallback pages as new languages. Verify sharing previews, mixed-script titles, fonts, legal links and narrow layouts separately. No live site or domain change is part of the application audit.

### Inspect account, subscription and access layouts

Build the renderer with `pnpm exec vite build --manifest`. With a local Chrome executable and Node's TypeScript support, run the following from the repository root. Use an empty output directory outside the checkout.

```sh
node --experimental-strip-types scripts/l10n/render-billing.mjs "$CHROME" dist "$SCREENSHOTS"
SETUP_SCENES=1 node --experimental-strip-types scripts/l10n/render-billing.mjs "$CHROME" dist "$SETUP_SCREENSHOTS"
ACCESS_SCENES=1 node --experimental-strip-types scripts/l10n/render-billing.mjs "$CHROME" dist "$ACCESS_SCREENSHOTS"
APPROVAL_SCENES=1 node --experimental-strip-types scripts/l10n/render-billing.mjs "$CHROME" dist "$APPROVAL_SCREENSHOTS"
COMPOSER_SCENES=1 node --experimental-strip-types scripts/l10n/render-billing.mjs "$CHROME" dist "$COMPOSER_SCREENSHOTS"
CALL_SCENES=1 node --experimental-strip-types scripts/l10n/render-billing.mjs "$CHROME" dist "$CALL_SCREENSHOTS"
```

This runs the current React components and locale packs with the build's CSS in an offline tab. The fixture uses a dummy account and inert Cloud callbacks. It exercises different trial lengths, paid plans, delayed checkout, sign-in, sign-out failure, workspace replacement, cancellation and renewal failure. Inspect the initial and scrolled frames for each script. Keep a separate record of native device checks and any live billing checks. A browser fixture cannot establish either.

The second command mounts the setup checklist, first job, AI selection, personal and browser file access, final welcome step, usage meters and upgrade dialogs. Use separate capture directories. Verify that the previous request warning matches the pending state. Inspect the direction of the setup command and the gutter next to Send, the full file access notice and both confirm actions. Check the date, amount, tax and cancellation condition on the trial and paid previews. The runner measures seven viewport and root font combinations per language. A text field with user input can scroll after six lines. Its empty example must fit without scrolling.

The third command checks the Share dialog with four levels of team access, a department and recipient suggestions, then the phone permissions panel with two paired phones. Check that the group label reflects the current access level, and that permission names, action buttons and hints remain legible at larger text sizes. Inspect mixed-direction names, margin alignment, the location lookup limit and the manual Send step in Messages.

The fourth command checks approval settings, the compact menu above the composer and five types of requests. Check the session duration, tool permission, exact command and working folder, computer scope and outbound warning before answering. Both menus must fit the viewport, scroll through their full list and return focus on Escape. The command and tool identifiers retain their original direction in RTL text. The fixtures do not send answers.

The fifth command covers slash commands, mentions, an empty search, failed sends, source excerpts, the message queue, its interrupt warning and the context menus for one bot and a group. Inspect both ends of the scrollable menus and the queue. Check that the visible warning describes the button, that a pending stop is disabled and that the actions and the source selector can be reached with large text.

The sixth command renders seven Live providers and two bot overrides without starting calls. Check the effective service, key location, voice destination and separate billing terms. Inspect the grouping of each estimate and its currency unit at 320 pixels. Test actual service behavior separately with authorization.

The amount comes from the offer in USD. Only the display format follows the UI locale and matching system region. Keep the price and advertised trial length tied to the same offer. Before approving new copy, verify what the button actually does and ensure the translated reference matches its visible label. Closing the cancellation prompt and restoring renewal must stay distinct.

### Record newly reviewed strings

Run `python3 -B scripts/l10n/record.py` to preview the number of missing source hashes that can be filled. Use `--apply` to write them, inspect the diff and run `pnpm i18n:verify`. The command checks the model and effort recorded in the review manifest, the full key set, the source, translated strings, locale profile and the number reviewed. It ignores incomplete or changed sections and leaves all existing hashes untouched. A source hash only identifies the source revision. Keep evidence for linguistic and release acceptance separately.
