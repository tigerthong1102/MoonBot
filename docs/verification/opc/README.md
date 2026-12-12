# OPC pilot evidence · 12 December 2026

[Scope, risks and gates](https://github.com/tigerthong1102/MoonBot/pull/378) start at ad88a779e7eeaad11de51968f2f7570820d3a555.
This is the qualification record for the pilot. [Operator instructions](../../../apps/ai-pilot/README.md)
cover setup, disabling access, recovery and erasure.

|Change|Dependency|Local evidence and remaining gate|
|---|---|---|
|#378 scope|main|No runtime changes. Full docs CI passed 48956135049|
|#379 company records|main|57 tests including deletion and concurrent edits. Single owner only|
|#380 drafts|#379|26 tests. No live connector or human acceptance|
|#381 mobile web|#380|561 mobile and OPC tests during development. 56 after UI review. Chrome layout fixtures at 390, 768, 1440 in both themes. No packaged claim|
|#382 economics|main|8 tests, 27 illustrative scenarios. No observed revenue|
|#383 scheduled checks|#381|29 tests. Next authorized opening only. A confirmed profile replacement invalidates all outputs, even on a brand-only change|
|#384 sandbox|#383|61 wallet and OPC tests. No real payment, approval or payout|
|Benchmark|#384|See below. Human acceptance and Windows comparison pending|

Test counts overlap. Do not add them. All code PRs require independent review of applicable changes,
exact-head CI and owner merge workflow. No production deployment. Review prompted fixes to no-op
updates, stale input renewal, account deletion, retained mobile edits, catalog drift, referral rate
versioning and independent readback. A full release review remains open.

## Repeatable synthetic qualification

Run `node scripts/testing/opc-benchmark.mjs` from the checkout. Requires Node with SQLite and installed
workspace dependencies. The script uses a temporary fixture, synthetic identities and loopback HTTP.
The rubric is declared before execution. Every pack/language must pass at least 19 of 20 cases.
Consent failures and provider activity fail the run. The independent reviewer required comparing
stored fields to original inputs, checking the entire record after refusals, and balancing order by language.

At ed7a27032abb213e5bc3f35455fb8f773ad01aea on macOS 26.7.3 arm64, M1 Pro and Node 26.4.0,
all 120 structural cases passed. For each language, 20 briefs, 14 sales drafts and 20 campaigns
were persisted awaiting review. Six sales requests per language were correctly blocked.
Zero inference rows, provider calls or provider key requests. Inference cost zero on this path.
Total cost per accepted deliverable is unknown because no owner reviewed these outputs.
The [raw fixture report](./benchmark.json) includes cases, check failures, host and batch samples.

|Measurement|Serial|Five in flight|
|---|---:|---:|
|Batch ms P50 / P95|10.633 / 14.268|4.998 / 11.115|
|Request ms P50 / P95|2.100 / 3.117|4.650 / 10.740|
|Process CPU ms per batch P50 / P95|4.325 / 22.911|3.714 / 27.156|
|Peak sampled RSS bytes|151732224|151732224|
|Failed batches out of 12|0|0|

Twelve paired batches per mode, five distinct companies per batch. The same process hosts client and
server. HTTP requests overlap while SQLite writes serialize. Batch latency improved in this run while
individual latency rose. With 12 samples P95 is the maximum. Do not extrapolate to five independent
AI workers, one company's workload, a provider rate limit or a hardware recommendation.

## Decision

Internal synthetic qualification may continue. Development incomplete. Staging, paid pilot and
commercial release remain **NO-GO** across web, desktop and native mobile. No signed OPC artifact,
physical device, production issuer, real provider, merchant lifecycle or distribution sign-off.
Personal chat is separate. This release candidate has no general durable multi-worker scheduler,
managed workflow budget, connected business sources, shared membership or approved external effects.
Do not advertise those features.

For a controlled trial, collect elapsed minutes from first sign-in to first useful draft, source revision,
approval or rejection, correction minutes, estimated manual baseline, total cost and return visits.
Use approved non-sensitive data only. Keep personal and customer material out of public reports.
Before paid testing, request a bounded provider allowance and test identities, approved recipient and
connector scope, sandbox merchant access, device/signing access and distribution review.
Without approval the real-provider spending ceiling is zero. Keep external actions disabled.

### Follow-up verification

#386 requires fresh review when changing customers. On the local combination of #378–386
and main 42c15bff8c, 850 tests passed across 41 suites at 4b08de76dd. TypeScript checks,
a fake personal chat and the packaged server smoke passed on the preceding integration
4bb2728183. Those server checks do not cover a packaged OPC client.

The compact brief follow-up adds four minimal records (new and existing, English and Vietnamese)
to the original 120 cases. The original 20 per language and pack keep their own gate. All four
additional cases must pass. The archived JSON above remains the earlier run at ed7a270.
The extended run produced 112 pending drafts and 12 required blocks. All 124 structural checks passed.
The first brief listed five absent fields separately. The revised brief groups them and suggests
a specific step without assuming a priority exists. Existing reviewed text remains unchanged.

The [before](./brief-before.png) and [after](./brief-after.png) captures use Safari in an isolated
iPhone 17e simulator on iOS 27.2. A synthetic signed-in shell and temporary pilot fixture drove
the Vietnamese company view. Both reported a 390 CSS pixel panel with no horizontal overflow.
This does not qualify sign-in, the native app or any physical phone.

## Recovery and release decision · 12 December 2026

Use an isolated checkout on a POSIX host with Node 24. Run the following from the repository root.

```sh
pnpm exec vitest run scripts/testing/opc*.test.mjs scripts/testing/mobile-restore-*.test.mjs scripts/testing/ai-pilot.test.mjs --maxWorkers 2
```

The recovery scenario creates a private temporary ledger and uses the actual loopback gateway,
SQLite authority and recovery CLI. It supplies a test identity issuer and inserts synthetic
subscription, grant and refund records. It never requires operator credentials or a funded account.

1. Start a monthly plan with an attributed partner, create an approved company, queue two drafts
   at a zero provider budget and approve the first.
2. Stop the child with SIGKILL during an uncommitted deletion. Ordinary recovery must refuse.
   Run interrupted recovery to a new export. The stale export must fail the rewind check.
3. Sign in again. Verify the approval and remaining work, retry the completed step, and finish
   only the missing step. The first retry must leave the revision unchanged.
4. Check the pending 10% projection. A partial refund must invalidate the previous tax evidence,
   block new drafts, and retain the owner's ability to read and revoke. New evidence must yield
   the revised projection. No payout takes place.
5. Stop cleanly and check for outstanding wallet reservations. Create another export from the
   intact authority. Read it independently and verify that the revoked source, drafts and plan
   are absent and the account remains ineligible.

This exercises process loss on a machine with intact storage. It does not qualify recovery after
loss of the authority volume. Stop service and reconcile independently in that case. Never promote
an export to the authority or replay a charge based on a missing response. Follow the
[operator steps](../../../apps/ai-pilot/README.md) before reopening access.

### Coverage since the initial pilot

|Change|Verified behavior|Remaining limit|
|---|---|---|
|#386–387|Consent tied to reviewed contact and source, brief for sparse input|No live outreach or measured customer acceptance|
|#388–389|Test isolation and self-reported time per decision|Self-reported savings require validation|
|#390|Balanced monthly cash sheet using minor units|No bank import or reconciliation against an external account|
|#391–392|Up to five predefined tasks with restricted role inputs and independent approval|Only the deterministic gateway path is qualified for internal use|

At main revision `614a935d66`, Safari on a physical iPhone 13 Pro Max completed the five-draft
scenario through the isolated test harness. At 428 CSS pixels the panel had no horizontal overflow.
One acceptance, one rejection and a sample time estimate survived reopening. The test revoked
the source and deleted the company. The login and surrounding chat were simulated.

The same iOS sources passed ten XCUITests on iOS 27.2.1 using a separate development app ID.
The QA build excluded shared app groups and extensions. It exercised Vietnamese onboarding through
opening and canceling the email form, navigation, draft retention and structured questions.
OPC itself was exercised in Safari. Native OPC, live login, signed distribution, production billing,
provider acceptance, and recovery on other platforms remain unqualified. Keep external access off.
