# Business reports, local review and Hermes compatibility

## Scope

Open Automations, choose New and leave the request empty. A personal owner or
administrator using a bot that supports read-only schedules can see up to five
choices. An active Gmail or Outlook mailbox offers receivables and new invoices.
Google Calendar offers a meeting summary. A single unambiguous active account,
live inventory and the bot's app and account scopes are required. Refused,
partial, offline, pending and personal team connections produce no suggestion.
The manual template catalog remains available.

The picker uses connection metadata. It never reads mailbox contents or calls
a model. Dismissal stores a boolean under a digest of the owner, bot, app,
account and template in this browser. A saved suggestion also leaves the picker.
The saved template ID and source suppress the same suggestion after a language
change. Older schedules without a template ID are matched by name and source.
An unrelated report using the same mailbox remains eligible.

A suggestion fixes the source and template. Check its period, cadence, local
time, time zone and destination. The preview shows three occurrences. The sample
uses local example data and shows the instruction that would be scheduled.
Saving locks the destination and starts a separate inventory read. The server
also checks the current owner, bot, connection, app and account scope before
creating a paused schedule. Only the template, period and whether a new chat
was requested are added to the routine. It stores no offer or account key. A successful
save grants no new access. The account is checked for suggestion eligibility.
The routine uses the existing read-only app scope and execution-time permissions.
It does not permanently bind a mailbox. Review those permissions before enabling
a schedule after an account change.

## Mobile and hosted clients

On iPhone and Android open Threads & Routines, then Business templates. Check
the sample without a connection. In a paired personal administrator session,
select a bot, choose a suggested source, check the period and the three dates,
and save. Check the same paused draft on the paired computer. Repeat after
disabling app access, switching bot or disconnecting the account. A previous
offer must never authorize a save. Existing mobile account credentials keep
their current limits. The independent account can preview locally. A saved
cron preset shows its wall time and named zone. Enabling it requires review
on the computer. Verify that changing sessions discards pending selections
for multi-question requests and that typed answers never return from the cache.

In a local browser workspace with production measurement blocked, open
Automations from the sidebar. Verify the sample, the file reconciliation
dialog, and the suggestion for a single connected account. The hosted worker
rechecks the signed-in account, the bot and its grants on every save. A
paused draft belongs to that account workspace. Refresh to inspect it. Delete
it and select Undo within six seconds. Verify that no DELETE is sent and the
draft remains after refresh. Delete again and wait for the suggestion to
return. Leaving the list commits a pending deletion. Check that a failed
request restores the draft with an error. Check that access from a different session,
a different source, or a removed thread fails. The browser stores no offer
secret or account identifier on the draft and runs no scheduler. Personal
desktop workspaces and hosted accounts are separate stores. Record one
review decision and reopen the matching files in the same signed-in tab.
Verify that the review survives reload. A rotated session, missing thread
or second account cannot read the previous local review. Check the report
picker after revoking app access for a bot and closing a chat. A browser
session does not authorize remote command execution on a computer.

## Verification

Use a disposable verification server with synthetic connectors and a fake CLI.
Keep outbound traffic blocked in the browser. Do not enable any real schedule.

1. Dismiss a suggestion, close the form and reopen it. Switch bots. The second
   bot should still see the choice. Verify the same isolation for account changes.
2. Select invoices. An invalid zone must block saving. Restore a named zone,
   inspect the preview through a weekend, choose a destination and save. Verify
   one paused record with no next run, and that receivables are still offered.
   Keep an older inventory request pending and try to change the selected chat
   during the new request and during the save. The visible and saved chats must
   agree. Disconnect or replace the account, or revoke its scope between preview
   and save. Each must prevent creation.
3. Race two identical suggested creates. Expect one creation and one conflict.
   Retry from a different browser in another language, or with extra whitespace.
   The existing schedule still wins. A second time is a distinct schedule.
   Enabling at creation or asking for
   write access must fail. Ordinary manual creates retain their existing rules.
4. In file reconciliation, record a review for one document with two lines
   worth 1 and 9 against a single line worth 10. Replace the first file with
   lines worth 5 and 5. The decision must be blank. Restore the original inputs
   to recover the decision. Test a different mapping, separator, period, owner
   and chat. A review imported from JSON cannot claim a local file checkpoint.
5. Verify a resolved failure and an older run of a repeated failure issue no
   stale reminder. Check the legacy ACP model list and the configuration-only
   picker, including a UTF-8 label split across data events.

6. In a multi-question card, select an option and enter custom text. Replace the
   snapshot with an equivalent copy. Only option selections may survive a
   remount. Change the request ID or options, or settle the request, and verify
   the previous choice cannot be replayed.
7. Check the report labels, demo and saved instructions for 1, 7 and 30 days.
   Use the [localization workflow](../localization.md) for staged languages.

Run the targeted suites from the repository root.

```sh
pnpm i18n:verify
pnpm exec vitest run server/business-offer.test.ts src/components/automations/BusinessBlueprintForm.test.ts \
  src/components/automations/BrowserBusinessReports.test.ts server/business-offer.e2e.test.ts src/lib/business-offers.test.ts \
  src/lib/business-automations.test.ts src/components/automations/automations.test.ts \
  server/routine-incidents.test.ts server/drivers/acp/hermes-picker.test.ts \
  server/drivers/acp/hermes.test.ts src/business-reconciliation/
```

## Reference and attribution

Behavior was compared with [Hermes Agent v1.1.1](https://github.com/NousResearch/hermes-agent/tree/4f19896848cf7d09d934ec99c12f1c2e6c7de6ec)
and [revision b75a06d](https://github.com/NousResearch/hermes-agent/tree/b75a06d8ae6be0285858e741ccbdb9eb6242167e).
Hermes Agent is copyright (c) 2025 Nous Research, [MIT licensed](https://github.com/NousResearch/hermes-agent/blob/b75a06d8ae6be0285858e741ccbdb9eb6242167e/LICENSE).
The reference covers routine suggestions, per-job notes, incident recovery
and the ACP model selector. These changes use StartupBot's own scheduling,
storage, UI and driver code. Existing adaptations are credited in [NOTICE](../../NOTICE)
and retain the [license](../../third_party/hermes-agent/LICENSE).
No new upstream source, assets, dependencies, client IDs or credentials are
bundled. The upstream notice reserves the Nous Research Google OAuth client.
These changes do not add an OAuth integration or request Gemini access.

## Related personal setup checks

- In a local personal chat with suggested replies enabled, send an ordinary
  prompt. Once the bot finishes, type the same first few words. The prompt
  completion comes only from visible, confirmed messages in this conversation.
  Right arrow, End, Tab or a click fills the draft. Escape dismisses it.
  Verify no send, extra model request, new history file or suggestion from an
  attachment, automated message, room or credential-shaped prompt. A modified
  arrow key, selection or IME composition must leave editing in control.
- Pick an option on a multi-question card. Leave and reopen the same live card.
  The selected indices return in memory. Typed text is excluded. Pressing Enter
  on a text answer moves to a missing required question. A different request,
  expired form or new conversation must start clean. There is no new disk or
  cross-device storage of answers.
- In the command allowlist, type a command saved for the current bot. Verify
  exact provider and directory matching. A different folder, including a
  trailing space, must show a different scope. A duplicate save is disabled.
  The preview uses the displayed rules and the server's equality predicate.
  It runs no command and makes no permission changes. An entire tool call may
  still require other checks at execution time.

Additional behavior references under the same Hermes attribution are
[prompt history](https://github.com/NousResearch/hermes-agent/blob/b75a06d8ae6be0285858e741ccbdb9eb6242167e/apps/desktop/src/app/chat/composer/prompt-history.ts),
[batched clarifications](https://github.com/NousResearch/hermes-agent/blob/b75a06d8ae6be0285858e741ccbdb9eb6242167e/approval/clarify_batch.py)
and [approval testing](https://github.com/NousResearch/hermes-agent/blob/b75a06d8ae6be0285858e741ccbdb9eb6242167e/hermes_cli/approvals_test.py).
