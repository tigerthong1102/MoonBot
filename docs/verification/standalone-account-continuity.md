# Standalone account chat continuity

This check covers the native account conversation shared by a phone and the
desktop account window. A paired computer, a desktop agent workspace and
person-to-person Messages have separate data and authorization. Use an isolated
account, empty profiles and an HTTPS gateway under the tester's control.

## Regression checks

Run the gateway and Electron tests from the repository root.

```sh
pnpm exec vitest run --maxWorkers=2 scripts/testing/mobile-native-chat.test.mjs electron/native-mobile-account.test.mjs electron/mobile-account-chat-window.test.mjs
for mode in email sso device plan-only; do
  pnpm exec electron scripts/testing/mobile-account-window.smoke.mjs --"$mode" --lang=en
done
```

Run StartupBotAppTests/AccountRecoveryTests in a Debug iOS simulator build
generated from ios/project.yml. Run the Android core tests with
`./gradlew :core:test --tests '*MultiComputerSessionTest*'` inside android.
These cover buffered greetings, account rejection, stream lifetime or
cancellation using controlled transports. They do not contact a paid provider.

## Account layout checks

Use an installed Chrome executable in `CHROME`. The first render exercises
account-window states with the shipping packs and staged account strings.
The second uses the built CSS and React components for shipping languages.

```sh
pnpm i18n:verify
node --experimental-strip-types scripts/l10n/render.ts "$CHROME"
pnpm exec vite build --manifest
SETUP_SCENES=1 node --experimental-strip-types scripts/l10n/render-billing.mjs "$CHROME" dist
```

Run `StartupBotUITests/LocalizationLayoutTests` in the simulator fixture build
and the Android `LocalizationLayoutTest` class with the mobile origin configured.
Use a narrow window, large text and a right-to-left locale. Check the following
on a device before releasing.

* Enter a long email. Check that the field, verification methods and computer
  button remain readable and reachable. With all six provider shortcuts
  available, the rows should have equal lengths.
* On iOS choose Password, enter text, switch to Email code, then back to
  Password. The previous password must be gone. Switching must not send a
  request. On Android use Change email to return to the method choice.
  Selecting Email code can start a new verification request.
* Confirm the authenticator label wraps, the entry stays masked and the
  final action stays in place while typing. Check Terms and Privacy in the
  selected language, including after restarting the app.

Keep staged languages disabled. An English fallback or a successful layout
test does not establish translation coverage. Check release status separately
with `pnpm i18n:audit release`.

## On-device acceptance

1. Start with a signed test build and no paired computer. Sign in and verify
   that Threads has no computer status subtitle. Leave sharing off, type a draft
   and verify it remains unsent. No provider call should occur. Enable
   sharing in Settings → Privacy before testing a send.
2. On a normal streaming route, leave both clients idle for five minutes.
   Expect one feed per client with heartbeats. A healthy feed should not
   restart on a four-minute timer. Check deltas and the final reply separately.
3. In a dedicated QA proxy, return the authenticated event headers but hold
   the event body. Allow normal account reads to complete. The roster must
   load through the same verified origin. Reads must not advance an event
   cursor. A delayed greeting must stop periodic reads. Do not use a buffered
   route for production streaming.
4. Send one unique prompt from the phone and reply from the desktop account
   window. Verify both replies once on both clients, including after relaunch.
   Confirm exactly two accepted turns in the test ledger. Stop a separate
   long-running fixture turn and verify its final state on the host.
5. Temporarily return service errors for snapshot reads with a draft open.
   Restore service and verify the draft and transcript. Return HTTP 401
   separately. The old account must not remain usable. Repeat with a paired
   workspace and verify the mobile account recovery path stays off.
6. Test search, thread creation, rename, switch and removal. Check that the
   selected conversation retains its own messages. Create, edit, undo removal
   and remove a test reminder. Review and cancel a schedule without authorizing
   any runs. Export a synthetic transcript without sending it outside the app.
7. Open a conversation with at least three pages of messages. Load older
   pages. With the greeting delayed, update a different conversation and
   then append to the open one. Verify that the overlapping text history
   stays in order without duplicates. An empty replacement history or a
   change of owner must remove the old text.
8. Switch from Wi-Fi to cellular and back. Verify the draft on the first
   switch and open a known reply after a cold launch on each network.
   Check that connection errors are still visible. In paired mode, verify
   that the name of the computer remains visible under Threads.
9. Interrupt a search for the oldest message after the first older page.
   Restore the connection. Retry and verify every intervening message is
   present exactly once, including after the next account snapshot.
10. Leave the phone on Threads. Rename a test conversation in the account
    web client, then delete it. Confirm both changes appear without sending
    another message. Check that account settings only show features available
    without a host. Switch to a paired workspace and check its own controls.
11. In Messages, open Blocked people on one device. Block and unblock a test
    contact on another. Verify the list updates in place and a closed list
    stays closed. Repeat across an account switch. The test contact must
    have no effect on account chat or the paired workspace.

## Account stream renewal on iPhone

Keep Threads visible for at least five minutes. Check both a long-lived feed
and a test route that closes an otherwise healthy stream every 45 seconds.
Record only elapsed time, connection state and stream boundaries. After the
first successful load, a normal renewal must not show Offline or Connecting.
Confirm a later change reaches the same conversation without a manual refresh.

Repeat with the feed unavailable but authenticated reads healthy. Check for
updated history and no duplicate sends. Then interrupt both paths. After
four seconds without a successful reconnection or read, the warning should
stay visible until recovery. Reject the session separately and verify that
the client immediately requires sign-in. Keep the server authorization
deadline and identity checks in place throughout.

## Account storage and first send

Use an English QA build and an isolated account. Try an email code and a
password on a supported issuer. Verify the enrolled second factor is still
required. Interrupt the response after the issuer sends a code. Enter that
code with the original device grant and verify no second email is requested.
An explicit rejection or rate limit must still block the attempt.

On iOS and Android, confirm a single Sign in action stays above the keyboard.
Sign-in and account history do not authorize forwarding messages to AI.
Opening a chat, typing a draft or returning from the background must not
show a sharing prompt. When sharing is off, open Privacy from the lock in
the composer and close it. The switch should remain off and the draft intact.
Enable sharing in Settings → Privacy. No request should leave the device
until the user taps Send. Verify one question and one answer. Reopen the
same session and confirm Send is available. Turn sharing off again, including
during an active turn. Verify that Stop still works and a second turn cannot
start. Check a new login, another account and an expired session. A paired
host must never inherit a standalone grant.

## Idle Threads and computer suggestions

Leave the foreground account roster open for at least five minutes, including
several authenticated feed renewals. A normal server close after a healthy
stream should resume without showing a disconnected banner. Hold both the
replacement greeting and authenticated reads past four seconds to check the
offline state. Reject the login separately and verify the rejection takes
effect immediately. A successful snapshot must never invent a stream cursor.

Use an account with chat enabled and desktop draft delivery turned off.
Ask “Open Excel”. Check for a computer notice, the option to use an existing
cloud computer, and the link to [StartupBot Desktop](https://startupbot.ai/en/download/).
Copy the link and verify the exact HTTPS address, with no query, account
or prompt. Continue with “Explain the formula instead” without installing
anything. Reopen the thread on another account client. A normal assistant
answer quoting the notice should have no controls on a current gateway.
Inspect the ledger to confirm the notice did not invoke a provider. With
delivery enabled, opening or copying the link must not transfer a draft.
Only an explicit transfer to an authorized receiver can do that. The link
should disappear when that receiver confirms receipt.

Repeat with a paired computer or an existing cloud workspace. Verify that
the account suggestion is absent and normal workspace permissions still
apply. An account chat cannot discover, provision or control a cloud PC on
its own. Recognition is rule-based for common English and Vietnamese actions.
Older account servers without the signal can only be recognized by an exact
notice in the device language or English on a matching reply.

~~~sh
pnpm exec vitest run scripts/testing/mobile-{desktop-task,explicit-handoff,first-ui,native-chat}.test.mjs scripts/testing/native-openrouter.test.mjs
(cd android && ./gradlew :app:testDebugUnitTest --tests '*ComputerHelpTest*')
~~~

Run ComputerHelpTests and ThreadNavigationUITests on iOS. The preview uses
a sample conversation and does not make a live provider call.

## Account balance and token reconciliation

Open **Balance and usage** in the desktop account window and in phone
Settings with the same signed-in account. On the web, open the history
menu first. Refresh after a completed turn and expand **By model**.
Compare the same time window and funding source on each screen.

- The plan uses its current grant period. The StartupBot pilot wallet uses
  lifetime settled requests. Compare spendable credit separately from
  pending holds. The cost of a capped routine uses the amount charged.
- Personal OpenRouter and direct OpenAI usage have separate daily totals
  in UTC. The pending and carried reservation controls apply to OpenRouter.
  Do not add personal usage to StartupBot credit consumption.
- Compare model IDs, input and output tokens, total tokens and settled USD
  to the account ledger. Missing counters stay unknown even if other
  requests have counters. A legacy server should retain its existing
  balance and show **Data unavailable** for the breakdown.
- Sign in with a plan-only account with an empty roster. The desktop
  report opens without creating a thread. Close and reopen it from the
  toolbar. No composer or send action should be enabled.
- Switch accounts, sign out and repeat. No previous report should remain.
  The report is a read-only snapshot. It must never trigger inference,
  settlement, a provider lookup or a payment.

Native clients request `X-StartupBot-Usage: models-v1` and the browser
requests `details: "models-v1"`. Both share one service calculation.
Upgrade the account service before advertising model totals. No changes
to the ledger schema or to local desktop workspace permissions are needed.
Workspace-local engine traces and local budgets stay on that computer.

~~~sh
node --test apps/ai-pilot/commercial/{consumption,metering}.test.mjs
pnpm exec vitest run scripts/testing/mobile-{first-ui,native-chat,provider-ui}.test.mjs electron/native-mobile-account.test.mjs
swift test --package-path ios --filter ApprovalClientTests
(cd android && ./gradlew :core:test --tests '*BotModelClientTest*' :app:testDebugUnitTest --tests '*AccountModelUsageTest*')
~~~

The Electron smoke uses simulated provider responses and real account
service reads. It cannot establish agreement with a live subscription or
payment statement.

## Conversation and planner comparison

Use two independent sign-ins to the same disposable account. Keep a separate
account for the isolation check. Use English UI and a simulated provider.
Use the mobile account window on desktop. A paired workspace has its own
permissions and data.

| Phone | Desktop | Compare after reopening |
| --- | --- | --- |
| Create a thread, rename it, select an available model and send once | Search for the text under Tools, open the result and reply once | Same thread ID, one copy of each turn and the same model and token totals |
| Pin a thread, then unarchive it after the desktop change | Archive the pinned thread, then unpin after the phone restores it | Pin state and archive state persist separately. The archived thread remains searchable |
| Start a slow test reply | Stop the observed turn | Refresh before trying a stale stop. A newer turn must keep running |
| Create a daily reminder | Open Today and reminders, change the title and undo a removal | ID, time and original time zone stay the same. An older revision must be refused |
| Request a schedule quote on the fixture | Inspect Scheduled AI after approval, close and reopen after revocation | The same model, cap and run count. Rejecting a quote must never activate a schedule |
| Delete the disposable thread | Refresh and switch between remaining threads | No draft, consent or reply migrates to a different thread or account |

In the iPhone thread manager, swipe right or use the context menu. On
desktop, change the model under Tools and confirm that the next request
needs consent again. If clipboard access is unavailable, a user can select
the transcript manually. Close Tools and check that the transcript clears.

The service advertises reminder editing only when enabled. The browser
requests capabilities explicitly so older installed versions retain their
previous response shape. Reminders still require a current revision.
Scheduled AI requires explicit approval of the quoted cost and time.
Keep all live payments, unattended jobs and real account deletion out of
this test.

On the synthetic account only, open Tools and Privacy. Check that the
system dialog defaults to Cancel. Cancel once and compare the thread IDs.
Confirm on the disposable fixture and verify the old threads disappear
from both sessions. A reminder and the ledger must remain intact. Close
the window during confirmation and verify no request was made. Simulate
a lost receipt and check that a new generation cannot be erased by
replaying an old action. Never exercise this against customer data.

~~~sh
pnpm exec vitest run electron/native-mobile-account.test.mjs scripts/testing/mobile-{reminders,first-ui,native-chat}.test.mjs
swift test --package-path ios --filter ThreadNavigationTests
for mode in email device sso plan-only
do
  pnpm exec electron scripts/testing/mobile-account-window.smoke.mjs --"$mode" --lang=en
done
~~~

## Limits

Fallback reads retrieve settled history. They cannot reconstruct token timing.
A successful read does not imply that every desktop tool runs on a phone.
Qualify cellular transitions, production login, real entitlement settlement,
signed distribution builds and host-independent availability separately.
The [Cloudflare Quick Tunnel limits](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)
explicitly exclude server-sent events. Use that route only as a development
failure case.
