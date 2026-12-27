# Native read-only Workspace files

Settings → Workspace → Workspace files on a modern verified owner companion or explicitly scoped direct server pairing. Choose a visible nonhidden bot to list names of actual files attached to its visible bot replies only. The narrow GET `/api/bots/:id/library/inventory` uses existing visibility and indexed stored attachments, never Markdown, folders, raw paths, URLs, apps, pages or bytes. Names are bounded and unsafe/unknown names get a generic label. No persisted data, open/edit/download/delete/upload actions. Only the direct verified server identity with explicit client/admin scopes and a signed team member gets existing `/api/team-files?path=...`. Sidecar, standalone, legacy unknown, unsigned and personal Cloud do not receive Team files. Only canonical relative paths from validated returned folder rows are navigable. Both lists cap display to 200; error distinct from empty. The existing authenticated paired read stream, greeting epoch and client revision fence reads/results and folder taps; same-ID repaired client changes reset prior selection. No redirect. Use the computer to read or change files.

## Isolated checks

```sh
pnpm exec vitest run server/routes/bot-library.test.ts server/bot-library.test.ts companion/test/routes.test.ts server/host/team-files.test.ts
pnpm exec vitest run server/cloud-team-files.e2e.test.ts -t 'a read-only team inventory needs a signed actor'
pnpm i18n:verify
swift test --package-path ios --filter WorkspaceInventoryTests
cd android
./gradlew :core:test --tests '*WorkspaceInventoryTest*'
./gradlew :app:testDebugUnitTest --tests '*WorkspaceInventoryWiringTest*'
```

Two synthetic identities, private/hidden bot/threads, exact route, unknown/duplicate/malicious name and attachment-only indexed SQL regression; signed Team member/admin list, personal and unsigned denial, traversal, cleanup. Native wire tests verify strict scopes and relative rows, no redirect; Android Settings wires the real fixture and requires explicit stream connection, tests late response and same connection-ID re-pair with replacement bearer, no old selection. `StartupBotUITests/WorkspaceInventoryUITests` checks paired and standalone Settings entrypoint. Native compile/physical readiness separate.

## Signed device acceptance

Use isolated paired owner/admin and two other synthetic accounts; verify explicit selection, only safe shared attachment names, no other person's files, no path/content/byte actions. Direct signed Team member selects root and valid returned folder, returns Back; sidecar/personal/standalone/unknown or revoked pairing denied. Delay request and switch/re-pair/disconnect; no late old names or path actions, reload only deliberate selection after replacement. English/Vietnamese/Japanese/Persian RTL, narrow and large text, record signed artifact SHA/device/OS. Full desktop file browsing/mutations not in this scope.
