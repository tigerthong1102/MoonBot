# Published-page receipts on a paired phone

A receipt is **not** a publishing interface. iOS and Android show the status of an existing page in a conversation the desktop has already allowed the device to read. This view does not fetch the page, discover other links, create a page, change its audience, unpublish it, request a private browser grant, or send a chat message.

| Receipt | Display and actions |
| --- | --- |
| Confirmed public, including legacy receipts without a visibility field | Page title and status. For a bot message on an actively authorized paired stream only, Copy/Open act on the canonical URL after an explicit tap. |
| Owner only | Title and private status. No URL, copy-link, open, browser grant, or link from the message's plain-text fallback. |
| Publication uncertain, withdrawn, limit reached, unsupported or malformed | Status only (and the title if supplied); no link actions. |
| Standalone account, disconnected, or user-authored receipt | No link actions even when a public link is present. An ordinary message without a receipt is unchanged. |

The wire contract is [PublishedPageCard](../../packages/phone-protocol/src/published-page.ts). A public Worker URL has one 20–63 character lowercase ASCII alphanumeric label matching the supplied page ID under `mausbot.page`. Only the HTTPS origin with no non-root path, port, query or fragment is accepted. Native clients normalize it to a trailing slash. Unknown visibility is not public. The current stream must have completed its greeting, and the session, client generation, connection, thread, message and current receipt must still match when the user taps. A cached connection or interrupted stream alone cannot authorize an open or clipboard action. The card title is rendered as plain text; a title containing an address scheme or owner-page route is omitted. The roster preview and message-level copy/select actions do not use the raw fallback, and a typed receipt cannot enter Edit and retry.

## Offline checks

Run from the checkout, with the normal project toolchains:

```sh
(cd ios && swift test --filter PublishedPagePreviewTests)
(cd android && ./gradlew :core:test --tests '*PublishedPagePreviewTest*' :app:testDebugUnitTest --tests '*PublishedPageActionsTest*' --tests '*PublishedPageReceiptViewTest*')
```

The current search service projects a structured receipt into its safe title before creating a search snippet. Ordinary search results and their offsets stay unchanged. For an older desktop, the phone uses its loaded typed message or suppresses a recognizable owner route/grant. A clipped legacy snippet without either signal cannot be identified reliably. This UI is not a wire-format scrubber: the existing protocol still carries authorized message text; this change does not alter export or claim that old cached payloads have been erased.

Both cores read the [same synthetic vectors](../../ios/Tests/CompanionCoreTests/Fixtures/published-page-receipts.json). They cover visibility, uncertainty, bad field types, unsupported states, canonical origins and safe serialization. Whole-message tests also cover private fallbacks, old plain text, and malformed receipts that must not discard the rest of a transcript. Android includes row-action tests, a paired-session revocation in the real MessageRow, and a Compose stale-tap fixture with an intercepted URI opener. The iOS app test PublishedPageSessionTests exercises an authenticated local fixture stream, disconnect and stale client revision. No browser or real page is required. For the SQLite projection, run `pnpm exec vitest run server/published-page-search.test.ts`.

On a separate QA app/simulator with a synthetic paired thread, inspect one public, private, uncertain and withdrawn receipt, then switch to standalone. Check narrow text and large text, Vietnamese and an RTL locale. Public actions should only appear in the first case; use an intercepted opener and local clipboard, not a live publishing service. Do not open a private account or use a production conversation to generate these receipts.

## Separate future workflow: ask the desktop to publish

Today's desktop Share action takes a publishable **app page**, not an arbitrary draft block, at an exact revision. The existing [owner/admin handler](../../server/routes/published-pages.ts) is distinct from the external website's News/Blog CMS. Neither path is added to the phone here.

A future mobile action would request, **not perform**, publication. It would need a separately reviewed contract:

1. A paired caller must still have access to the workspace and source conversation. Bind a request to the exact workspace, bot, thread, message, immutable revision/content identifier and explicit audience. Default to no publication. Do not accept arbitrary URLs or a desktop bearer from the phone.
2. The desktop owner sees a preview of that revision and the proposed audience (owner-only or public). Only an explicit confirmation obtained on the authorized desktop may invoke the existing publish operation. A draft change, revoked membership, sign-out, rejected request or expiry must invalidate it; no substitution of the newest revision.
3. Use a short lifetime and a single-use/idempotent request ID. Double taps, retries and replayed replies must not cause a second publication. If the result is ambiguous, report uncertain, not success. Never return private browser grants to paired clients.
4. Return only the resulting scoped receipt. Validate in a local fake publisher with approval, denial, revision changes, membership changes, expiry, retry and offline recovery before proposing any live use. This PR intentionally implements none of these mutations.
