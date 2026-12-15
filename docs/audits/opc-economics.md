# OPC economics · offline sensitivity analysis

**Decision for the next experiment** — test software with an authorized customer AI connection
first. Test included AI only with a spending ceiling. Defer bundled cloud. At full allowance in
this example, included AI leaves 40 units after allocated overhead and adding cloud loses 260.
A 50% inference cost increase wipes out even the first cushion. These are synthetic, normalized
units for comparing assumptions. No prices, sales, operating results or customer evidence.

Run `pnpm exec vitest run scripts/testing/opc-economics.test.mjs` at the repository root.
The tests call the pure functions in `apps/ai-pilot/opc-economics.mjs` and verify every matrix cell.
All money inputs are nonnegative safe integers in one common unit per run, such as the pilot's
micros. Keep periods and currencies separate.

## What the customer pays

Use one cohort of comparable tasks with final owner decisions. Allocate StartupBot and any
customer AI subscription once per cohort using a documented period and share. Include each
customer-paid metered call once, including routing, helpers, summaries, retrieval, coordination,
verification and retries. Include managed overages, tools and infrastructure across every attempt
in each task's totals. Do not double-count usage covered by a subscription. Enter zero only for
known zero cost. Pass null for unpriced calls, unknown allocations, fees or hourly rate.
Any missing cost leaves a known subtotal and suppresses total and savings estimates. The caller
must supply the full call list, final statuses and measured review and correction minutes.

The test cohort has two accepted tasks, one failed and one abandoned. Allocations total 50,
API calls 60, overages 5, infrastructure 2 and tools 3. Five review minutes and four correction
minutes at a hypothetical 600 units per hour add 90. The total of 210 costs **105 per acceptance**.
A supplied ten-minute manual baseline costs 100 per result. This suggests 11 fewer labor minutes
across both results but an extra 5 units per result. Round labor and unit costs up to whole units.
No acceptances means no unit cost. No manual baseline means no comparison.

Repeat with matched inputs, recording elapsed time, quality, errors, review burden and operational
risk separately. If the disadvantage persists, consider a deterministic step, less context, a
cheaper suitable route or manual handling. Let the owner decide whether speed or quality warrants
the difference. No automatic execution or claim of cash savings follows from this estimate.

## What StartupBot retains

For one hypothetical account period use 1,100 subscription units including 100 tax, no top-ups,
processing 30, shared delivery infrastructure 80, variable support 100 and allocated overhead 150.
Refunds and chargebacks are disjoint, tax-exclusive subscription reversals. Subtract those and
tax from subscription, then exclude any remaining ineligible portion from the referral base only.
Policy v1 allocates 1,000 basis points (10%) of that base, rounding down once per scenario.
Use a distinct version for changed terms. Recalculate with adjusted eligibility for fraud or
reversals and compare the allocation delta with the previous estimate. Net recognized top-ups
add to revenue only. Include their delivery costs separately if present.

Each result shows **gross / contribution / after overhead** in units. Gross deducts managed
inference, managed cloud and shared delivery infrastructure from revenue. Contribution further
deducts processing, variable support and referral allocation. Margin fractions divide by revenue
and are unknown at zero revenue. After overhead is a scenario estimate. Actual net profit remains
unknown pending complete books, taxes and reconciliation.

BYOK incurs neither managed cost. Included AI takes the AI column. Bundled takes both columns.
The dispute reverses 1,000 and raises processing to 150. The partial refund reverses 500.
Support incident raises support to 620. Infrastructure failure raises shared infrastructure to
350 and support to 450. Provider increase tests full usage with 1.5× inference cost.

| Scenario | AI | Cloud | BYOK | Included AI | Bundled |
|---|---:|---:|---:|---:|---:|
| Normal | 120 | 80 | 920 / 690 / 540 | 800 / 570 / 420 | 720 / 490 / 340 |
| High | 350 | 200 | 920 / 690 / 540 | 570 / 340 / 190 | 370 / 140 / -10 |
| Full allowance | 500 | 300 | 920 / 690 / 540 | 420 / 190 / 40 | 120 / -110 / -260 |
| Expensive model | 850 | 80 | 920 / 690 / 540 | 70 / -160 / -310 | -10 / -240 / -390 |
| Support incident | 120 | 80 | 920 / 170 / 20 | 800 / 50 / -100 | 720 / -30 / -180 |
| Dispute | 120 | 80 | -80 / -330 / -480 | -200 / -450 / -600 | -280 / -530 / -680 |
| Provider increase | 750 | 300 | 920 / 690 / 540 | 170 / -60 / -210 | -130 / -360 / -510 |
| Infrastructure failure | 120 | 400 | 650 / 70 / -80 | 530 / -50 / -200 | 130 / -450 / -600 |
| Partial refund | 120 | 80 | 420 / 240 / 90 | 300 / 120 / -30 | 220 / 40 / -110 |

## Evidence needed before use

The desktop usage ledger records optional request and parent references, subscription billing
and nullable cost. The pilot separately tracks personal costs, maximum request exposure, holds
and managed spending. None alone establishes complete cost per accepted company task. Reconcile
each charge to its payer and final task before importing any live data. Keep unresolved charges
unknown. Continue using the existing reservation and approval path for any future paid execution.

This calculator reads no account data and performs no reservations, attribution, policy storage,
commission booking or payouts. Keep payout approval manual until Commercial Core proves identity,
fraud review, refund adjustments and reconciliation. Validate actual usage distributions, support
time, owner acceptance and willingness to pay before setting allowances or offering a paid pilot.

## Private desktop Ken runs

The local cost panel uses the same customer cost calculation as the offline scenarios.
A result is one owner-approved objective. Multiple departments, revisions and room replies
do not create additional approvals. A new round with its own approval counts separately.
The panel groups recorded runs with the same normalized goal text, profile revision and
planning mode. A manually chosen team must also have the same set of roles. It includes
blocked, rejected, stopped and abandoned attempts. Older runs predating the retained
history cannot be reconstructed.

In a private profile, finish a goal and open the cost panel. Enter review and correction
minutes across the whole group. Enter a manual baseline for one comparable result if
available. Use either whole VND or US cents and allocate subscriptions, tools and machine
costs once for the group. Keep review and correction minutes separate. Leave unknown
amounts empty. The local inference path has no external provider charge. Model call
duration excludes waiting for the owner, page retrieval and setup. A missing receipt
or unpriced cost suppresses the unit-cost comparison. These figures are owner estimates,
not evidence of sales, verified time savings or StartupBot contribution margin.

An additional model call invalidates a saved comparison until the owner updates it.
The last five archived objectives retain their drafts. Older attempts contribute numeric
usage totals and the latest recorded cost snapshot per group to the encrypted profile.
The company export includes these records. Revocation removes them. A profile edit
starts a separate comparison group. An encrypted restore pauses work and requires the
owner to revalidate the profile before new execution.
