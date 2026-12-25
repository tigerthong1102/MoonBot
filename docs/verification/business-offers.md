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
A matching report name and source on the bot suppress the corresponding choice.
An unrelated report using the same mailbox remains eligible.

A suggestion fixes the source and template. Check its period, cadence, local
time, time zone and destination. The preview shows three occurrences. The sample
uses local example data and shows the instruction that would be scheduled.
Saving rechecks the connection and creates a paused schedule. A successful
save grants no new access. The account is checked for suggestion eligibility.
The routine uses the existing read-only app scope and execution-time permissions.
It does not permanently bind a mailbox. Review those permissions before enabling
a schedule after an account change.

## Verification

Use a disposable verification server with synthetic connectors and a fake CLI.
Keep outbound traffic blocked in the browser. Do not enable any real schedule.

1. Dismiss a suggestion, close the form and reopen it. Switch bots. The second
   bot should still see the choice. Verify the same isolation for account changes.
2. Select invoices. An invalid zone must block saving. Restore a named zone,
   inspect the preview through a weekend, choose a destination and save. Verify
   one paused record with no next run, and that receivables are still offered.
   Disconnect the account between preview and save and confirm the save fails.
3. Race two identical suggested creates. Expect one creation and one conflict.
   A second time is a distinct schedule. Enabling at creation or asking for
   write access must fail. Ordinary manual creates retain their existing rules.
4. In file reconciliation, record a review for one document with two lines
   worth 1 and 9 against a single line worth 10. Replace the first file with
   lines worth 5 and 5. The decision must be blank. Restore the original inputs
   to recover the decision. Test a different mapping, separator, period, owner
   and chat. A review imported from JSON cannot claim a local file checkpoint.
5. Verify a resolved failure and an older run of a repeated failure issue no
   stale reminder. Check the legacy ACP model list and the configuration-only
   picker, including a UTF-8 label split across data events.

Run the targeted suites from the repository root.

```sh
pnpm exec vitest run server/business-offer.e2e.test.ts src/lib/business-offers.test.ts \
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
