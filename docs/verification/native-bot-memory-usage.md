# Native per-bot read-only Memory usage

Profile → What this bot does → Memory usage → Show memory usage on a visible nonhidden bot of an eligible modern owner-paired companion or explicit direct server admin. No automatic read on Overview mount. The phone requests only **GET `/api/bots/:id/memory/capacity-summary`**, an owner/admin-only bounded numeric route, with existing server visibility and hidden-bot check. The exact GET is allowed through the companion; no client scope, writes, file reads, journal, raw text, path, hash, topic or log names. Older hosts fail unavailable on 403/404 with no legacy fallback or redirect. Direct server checks signed session bearer and exact server identity; standalone, nonadmin, unknown legacy and revoked connections fail closed. The shared paired read guard enforces current actual stream greeting/epoch, client revision and bot visibility, and the UI binds explicit tap to exact current read; disconnect/re-pair/foreground/permission changes invalidate previous counters and require a fresh tap. No persistence.

The bounded summary opens only regular, fixed MEMORY.md with no-follow/nonblocking flags where supported and verifies exact bigint file and root directory identity and canonical path before/after the bounded read. Reads at most 4 MiB plus one byte (16× normal 256 KiB document write limit), rejects nonregular, symlink, unavailable or oversized file with error rather than fake zero; no arbitrary caller path. A genuinely missing index is zero. Existing desktop `/memory/capacity` retains exact numeric counts even on over-budget regular files for recovery; its historical corrupted-directory recovery remains a zero index without opening the directory; FIFO, symlink and other nonregular files are safely refused. The phone summary and legacy endpoint that additionally reads raw index text deny every nonregular index, including a directory, before the raw read. Desktop full Memory layout, topics/logs, edit and journal remain separate. The phone shows stored/loaded lines and sizes, load limits and truncation warning, not RAM usage. Compare desktop count for actual regular fixtures.

## Isolated checks

```sh
pnpm exec vitest run server/memory-store.test.ts server/memory-routes.test.ts server/cloud-team-memory-capacity.e2e.test.ts companion/test/routes.test.ts
pnpm i18n:verify
swift test --package-path ios --filter BotMemoryUsageTests
cd android
./gradlew :core:test --tests '*BotMemoryUsageTest*'
./gradlew :app:testDebugUnitTest --tests '*BotMemoryUsageWiringTest*'
```

Real disposable Team Cloud owner/admin and two visible-bot members, synthetic private member layers and topics/logs: exact numeric-only summary, admin-only, guessed private/unknown layers inaccessible. Actual HTTP verifies normal over-budget counts, desktop oversized recovery, phone 413, directory/symlink/FIFO and aliased workspace-root denial, plus hidden/invisible bot denial on the new route. Native wire check exact summary route, no fallback on older host and no redirect, rejects malformed counters, missing scope/standalone/legacy. iOS `BotMemoryUsageSessionTests` and Android actual Overview fixture exercise explicit tap and stale disconnect/revoke/replacement; hidden/unknown bot cannot query. Native compile and physical acceptance separate.

## Signed acceptance

Isolated owner/admin versus two members, actual deterministic numeric memory fixture; compare same stored/loaded counts and warning with desktop, no path/contents/hash/journal/edits. Verify button absent for member/standalone/legacy, reject inaccessible or oversized summary without fake empty. Hold a response then lose permission, switch/re-pair or disconnect; stale counts never appear and no new account queried before explicit tap. Test English, Vietnamese, Japanese, Persian RTL, narrow width, large text/accessibility with exact signed iOS and Android build SHA.
