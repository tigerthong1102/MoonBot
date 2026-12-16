# Paired phone workspace verification

14 December 2026. Scope is the selected, trusted, single-owner desktop profile. The paid provider,
device-management policy, approval checks, local credential storage and route choices remain unchanged.

## What was tested

- StartupBot main `ead15302ba3822d0ce9731af4cfe9e1cee456d27`, upstream `c02f615769dfce9468d0ef84b2b26bee1ecacd49`.
  Both registries defaulted new devices to no browser or computer access. The native clients already
  requested the selected host threads and groups. A fresh state could be rendered as empty while the
  first snapshot was still pending. A manual refresh could also request only incremental events.
- Desktop change `2d3f76c45e006c5234601deee781917c9d4a53c6`. The arm64 Mac package was built
  from the local integration `4af26ea99a941043f8589d2db8acf996d3ef69f7` with the pending remote
  fixes and Ken changes. The build reused signed native components and replaced the server,
  sidecar, UI and Electron bundle before signing. The package is for internal testing.
- Native changes `993acbeb77af41182947c0672128d1676378c299`. The new UI ran in simulator tests.
  The physical iPhone 13 Pro Max retained the 1.0.1 (19) development-signed archive throughout.
  Its results cover compatibility with the new desktop and the existing mobile UI.

## Repeat with a disposable profile

1. Seed a host conversation with a recognizable reply. Add a second task without selecting it,
   then create a group. Record only counts and expected synthetic markers.
2. Use the host's Tailscale route and Add a phone. Verify both control switches are preselected
   before generating the QR. Scan from the native app, confirm the connected device and inspect
   both permissions. Only the desktop control channel can supply these choices.
3. Check the group, expand the bot, check the other thread and open the old conversation.
   Add another unselected task on the host. Check it appears, then reopen the original conversation.
4. Disable browser access and verify the computer switch stays on. Disable computer access too.
   After reconnecting, verify the same group, tasks and history. Revoke the test phone and close
   the isolated host. A second pairing must get its own choices.
5. With a current native build, delay the first response and verify the loading state. While
   waiting for approval pages, labels are read-only. Only complete snapshots commit approvals
   and a stream cursor. Pull to refresh and switch hosts to verify stale routes are discarded.

## Observed results

Steps 1–4 passed over Tailscale with the physical iPhone and signed Mac. One bot, two initial tasks,
one group and 44 selected-thread messages were present before pairing. XCTest checked specific
markers, including the third task and an old reply, with both controls enabled and disabled.
A separate Swift client on the Mac verified the counts, streamed task addition and independent
opt-out at pairing. Revoking that client left the iPhone grants unchanged. A first locator selected
a notification, so the successful rerun targeted the conversation button.

Step 5 has automated coverage. Manual refresh requests the full host view while ordinary reconnects
retain replay. No local drafts or credentials are migrated. Closed, hidden and internal execution
records remain subject to existing visibility rules. The initial page requests 50 messages per
selected thread. Older history loads on demand. A failed approval fetch can still delay access until
the next successful connection. This preserves the atomic approval snapshot.

## Commands

- `pnpm typecheck` and changed-file Oxlint passed.
- `pnpm exec vitest run --maxWorkers 3 companion/test/{devices,control,browser-revocation}.test.ts src/components/Phone* src/components/settings/pages/DevicesPage.dom.test.ts scripts/testing/file-size-ratchet.test.ts` passed 291 tests.
- In ios, `swift test --jobs 2` passed 498 tests. After `xcodegen generate`, `xcodebuild test -project StartupBot.xcodeproj -scheme StartupBot -destination 'platform=iOS Simulator,id=<simulator>' -parallel-testing-enabled NO -only-testing:StartupBotAppTests` passed 66 tests on iOS 27.2. The first simultaneous build and simulator run was interrupted for host load.
- In android, `./gradlew --offline --no-daemon --max-workers=2 :core:test :app:assembleDebug :app:testDebugUnitTest` passed 676 core and 1,064 app tests. The universal debug APK passed signature verification.
- `codesign --verify --deep --strict <unpacked-app>` passed. `node scripts/smoke-internal-desktop.mjs --app <unpacked-app> --require-phone-key --output <isolated-output>` passed on rerun. The first attempt timed out waiting for the original event stream to close under concurrent build load.

## Release limits and rollback

No production release, new subscriptions or hosted services. The new mobile UI still needs physical
Android and iPhone release-candidate runs. Windows, Linux, cellular handoffs, actual computer takeover,
notarization and store release remain outside this evidence. Do not infer commercial approval.
Reverting the native change restores the prior roster. Reverting the desktop change restores the prior
pairing flow. Existing device permissions persist in both directions. Turn off any unwanted grant or
remove the phone before downgrade.

## Direct Wi-Fi without a VPN

On the same physical phone and signed Mac package above, the isolated host had only Wi-Fi enabled.
The listener accepted an authenticated phone connection to the Mac's Wi-Fi address. The peer was
on the same subnet and the route back used en0. The local address did not belong to a VPN interface.
This checks the transport, not the iOS system VPN switch. The unauthenticated health probe returned
200 and the unauthenticated bot list returned 401.

After scanning a fresh code, the phone showed the old group, tasks and a specific historical reply.
A task created on the laptop appeared on the open phone. Relaunching the phone app and subsequently
restarting the host app and reopening the phone restored the tasks without another code. Revocation
closed the socket and the phone showed removal with no message composer. The test listener was turned
off and the runner removed. This used synthetic work on a trusted network.

Desktop follow-up `51ec0e456e426c55f06ffa41b2c75343dce72c63` offers a Wi-Fi alternative when
Tailscale is already enabled. Confirming Wi-Fi enables that host route, leaving other devices'
Tailscale route untouched. Review the permissions, scan the code and choose the same host profile.
The host must remain awake. Turn off Wi-Fi in Devices after testing. Reverting this follow-up removes
the shortcut and leaves the configured routes intact.

The direct HTTP connection has no app transport encryption. Use only a trusted private network with
test data. Do not port-forward the listener. Off-network use without a VPN requires an authenticated,
reachable HTTPS service or compatible encrypted relay. The native build tested here rejects encrypted
relay descriptors. No relay, upstream account, public tunnel or cellular handoff was used.

The updated UI was built separately after physical pairing. Desktop bridge tests check both QR links,
opt-out, route refusal, loss of Tailscale and encrypted-flow separation. These are simulated UI actions.
The fresh pairing checks below cover the new buttons. `pnpm typecheck`, changed-file Oxlint,
`pnpm i18n:check` and the following 274 tests passed after adding missing Persian strings.

```sh
pnpm exec vitest run --maxWorkers 2 src/components/settings/pages/DevicesPage.dom.test.ts src/components/PhoneDevicesSection*.test.ts src/lib/companion-pairing.test.ts companion/test/{direct-routes,listener,control}.test.ts src/locales/settings-words.test.ts src/locales/customer-brand.test.ts src/locales/words.test.ts src/components/PhoneSetupFlow*.test.ts scripts/testing/file-size-ratchet.test.ts
```

## Fresh pairing from Other ways to connect

On 14 December 2026 the packaged desktop displayed the one-time code but omitted the computer
address required by iOS when discovery was unavailable. The phone card now displays the same
pinned address as the QR flow, including its port or HTTPS scheme, only with a typeable code.
The address excludes the credential. No new server, entitlement, route or operating cost is involved.
Reverting the UI change removes the address and keeps existing pairings valid.

The two new Wi-Fi and Tailscale assertions failed before the fix. Afterward the 274 tests above,
changed-file Oxlint and pnpm typecheck passed. The signed internal arm64 Mac ZIP was rebuilt with
the UI change from 856ec44dfe on integration c710c127e0, unpacked and checked with
`codesign --verify --deep --strict` and the internal desktop smoke. The phone used the existing
StartupBot 1.0.1 (19) on a physical iPhone 13 Pro Max, driven by a separate XCTest runner.

For each path, revoke the previous phone on the test Mac, restart the isolated desktop and enable
only direct Wi-Fi. Quit and relaunch the phone app. Require the unpaired screen and absence of
the test workspace, then select Pair again to sign out and restart pairing. Use Other ways to connect.
Read only the visible address and one-time code on the Mac. Never copy the digits into test reports.

- With Bonjour disabled, confirm the Mac is absent, enter its displayed address with port, compare
  the resolved destination, type the code and connect.
- With Bonjour enabled, require exactly one matching test Mac, select it, verify the resolved
  destination and type a different one-time code.

Both paths restored the existing workspace. Quitting and reopening the phone app restored previous
tasks and a new task created on the Mac arrived on the phone. The Mac observed an active device,
a consumed invitation and same-subnet Wi-Fi traffic on en0. The test ended with the phone revoked
and the Wi-Fi route disabled. This covers trusted LAN only. The direct connection has no application
transport encryption. Neither flow verifies cellular, an internet relay or a new App Store install.

## Messages between people

This feature uses the separate personal Inbox. It does not need a paired computer, an AI subscription
or a model request. A valid operator-provided `STARTUPBOT_INBOX_ORIGIN` enables Messages on the
welcome screen, the unpaired home screen, the chat list and in Settings. Builds without this
configuration keep those entry points hidden. Keep pilot and release endpoints separate. Never
substitute the model gateway. The shared-account desktop build and the legacy Inbox use distinct
sign-in providers. See [Inbox configuration](../../cloudflare/control-plane/inbox/README.md).

1. Start a configured build on a clean phone. Open Messages directly, verify the email form, then
   dismiss it. Repeat from Settings without pairing. Do the same on a small display in Vietnamese.
2. Open Messages on desktop. Sign in using consenting test recipients. Verify the sign-in code and
   choose a username if requested. Do not send an invitation to a real person without permission.
3. In New conversation, select direct chat and enter the second email. Send a unique test marker in
   both directions. Create a group with the second and third email addresses. Confirm all members
   see a new group marker and a reply from the third account. Confirm that the third account never
   sees the direct conversation. Reload and verify earlier messages are still present.
4. Test network loss, recovery, sign-out, membership changes, email delivery, the foreground and
   background separately. A successful page load establishes only that the sign-in form is reachable.

On 16 December 2026, the physical iPhone QA build rendered the pilot sign-in form both from Settings
and from the new direct entry, and returned from it. An arm64 Mac package with the same configured
origin displayed its native sign-in form. A local Worker with D1, intercepted test email and three
separate Electron profiles passed direct chat, three-person group chat and reload. These observations
do not qualify live email delivery, production accounts, Android devices, or native push.
