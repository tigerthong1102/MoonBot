# Native Apps and sites dashboard

In a modern owner-authorized desktop companion pairing, or a server pairing with explicit admin scope, on the phone, open **Settings → Workspace → Apps and sites**. Saved apps appear as read-only names and descriptions; use them on the paired computer. Published sites with an eligible live canonical-root HTTPS link can be opened explicitly in the system browser. Owner-only, team-login, unverified, unavailable and taken-down sites have no browser action; the phone does not retain their raw URL. Included hosting addresses are not assumed to be public link receipts.

Standalone mobile, non-admin server connections, and legacy desktop pairings without both the successful local pairing marker and paired device id do not offer this screen. The paired device id is metadata from the successful companion PairResponse; the actual bearer remains in its existing secure credential store. Older unknown connections can re-pair on their own computer to qualify. The list and the link action require the same currently authenticated active paired stream, its greeting epoch, and current connection/client revision. The native client asks only the existing GET /api/local-apps and GET /api/published-apps routes with its existing paired credential and an uncached request. The server still filters the list to the owner's/visible conversations. The screen cannot rename, publish, unpublish, download or execute app HTML, invoke an app RPC, or use an admin link. Returning to the foreground or refreshing re-reads the list; switching/revoking a connection or losing its live state hides the old entries and invalidates an in-flight result. No list or link is persisted by the screen. Metadata that looks like a link or owner-page grant is suppressed, using a localized generic label instead of a raw URL for titles.

## Isolated checks

Run these against a clean checkout and the repository's isolated fixtures, not the user's workspace:

```sh
pnpm exec vitest run companion/test/routes.test.ts server/routes/local-apps.test.ts server/routes/published-apps.test.ts server/host/published-apps.test.ts
pnpm i18n:verify
swift test --package-path ios --filter AppsDashboardTests
cd android
./gradlew :core:test --tests '*AppsDashboardTest*'
./gradlew :app:testDebugUnitTest --tests '*AppsDashboardWiringTest*'
```

The route tests exercise two member/owner identities, a saved app from another person and thread, shared published sites, a member's private records, and companion denial of admin mutations. Native core tests verify that only the two GET routes are requested, standalone and non-admin calls are rejected before transport, and private/unknown/invalid URLs are not exposed. Android UI fixture opens the real Settings entrypoint, uses two MockWebServer replies for local/public/owner-only metadata, shows only one open action and never displays the protected URL. The iOS navigation fixture verifies the paired Settings entry and failure state (the fixture has no harness client), and the absent entry in standalone mode. Native session fixtures additionally hold a list response across disconnect/account replacement and reject late data or stale 401; they also test a current 401 and a fresh pairing marker. Run `StartupBotUITests/AppsDashboardUITests` and the native app unit `AppsDashboardSessionTests` in the existing Xcode simulator fixture build.

## Signed acceptance

Use the intended signed test artifact and an isolated harness with two synthetic accounts. Record build SHA, OS, language, and pairing mode. Do not use a live user's app list or publish anything externally.

- On a paired owner's phone: save one synthetic app on the isolated host; fixtures provide a public link, owner-only link, stale/taken-down site and a different account's site. Check names, section counts, available browser action only for the public link; no management URLs or publish/delete controls.
- Keep an outstanding list read while switching to another authorized test connection, then revoke the original test device. Its late response must not appear and its browser action must not be possible. Go offline, foreground/refresh, and verify the error is distinct from an authoritative empty list.
- Verify standalone and non-admin settings have no dashboard; returning from pairing, rotation/background, and navigating Back never changes account or runs an app.
- Repeat in Vietnamese, English, Japanese, Persian RTL, narrow width and large text. A backend, string-catalog, unit or simulator pass is not a physical-device acceptance result.

Only the read-only metadata slice is in scope. Executing a saved app on mobile, owner-browser grants, included-host link policy, public publishing and administrative mutations need separately reviewed native and server contracts.


### Android paired-read scope

Event-stream transport end, attempt restart, same-ID client/address replacement and disconnect invalidate the preceding paired proof before a new read or action. Only a genuine authenticated `Frame.Hello` on the exact current client/attempt establishes a new greeting epoch; publish the epoch and proof before `Status.Live`. Standalone account snapshot recovery must never establish paired proof. Renderer and opener check the same current-client/epoch/greeting scope instead of trusting independently collected StateFlow values.

Core `SessionTest` regressions use an unconfined first-Live observer (catches transient old epoch), synchronous disconnect during epoch publication, blocked same-ID replacement before hello, and a real delayed MockWebServer `/api/local-apps` response across same-client retry. Existing disconnect and dashboard withdrawal fixtures remain. Run `./gradlew :core:test --tests '*SessionTest*'` and the existing app dashboard wiring tests on Android; sources/tests require exact hosted native qualification before merge.

A current dashboard HTTP 401 must revoke its paired transport so a buffered/duplicate hello cannot restore it. A late 401 from a previous greeting must not revoke a genuinely fresh same-client hello. Both cases use real delayed HTTP fixtures; explicit reconnect requires a new authenticated greeting before any read.

The Android dashboard passes its captured connection/client/greeting key into each GET. A suspended child from a previous UI effect cannot adopt a newly authenticated scope: after releasing that child, assert zero additional local/published GETs, then verify fresh-key GETs succeed.

Swift uses the same rendered connection/revision/greeting key for both metadata GETs. On current 401 the paired stream generation and event task are revoked without deleting saved credentials; duplicate buffered SSE from that stream cannot make the dashboard live. URLProtocol fixtures check this, a new explicit same-client hello, late previous-greeting 401, and zero GET for previous rendered keys. Standalone account snapshot recovery is not paired proof.

Compose 1.9.4 Robolectric fixtures must synchronize the actual enabled Refresh control and main-queue recomposition before waiting for real HTTP requests. Verify old rows disappear immediately, two fresh scoped GETs show changed metadata in the success case, and held refresh results cannot survive disconnect/switch or current 401. Keep the response latch held until the explicit transition and assert no fixture timeout.
