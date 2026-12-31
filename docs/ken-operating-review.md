# Running a private operating review

On a local desktop, open Status in an active group task that has a CEO. Choose Scheduled reviews, then Add. Set the goal, currency and scale, cash warning, first run, and number of days between runs. Choose a CEO and at least two separate staff. The clock uses fixed 24-hour days. The app must stay open. A late run takes one fresh snapshot and skips missed intervals.

The owner can turn on a Council of two or three distinct advisory models. With a larger approved pool, Ken considers specialty and results from this task. The CEO, staff and advisers have separate bot identities. An explicit model choice stays pinned. A different provider, edited connection, model, unavailable member or revoked shared answer requires a new check. Closing a task leaves its last report and scores available for inspection or deletion, with no further execution while closed.

Use AI Twin to teach this task about growth, risk and precedents. Only attach an existing room answer after checking its excerpt. The optional JSON field accepts an array of observed cohorts such as the following.

```json
[{"signal":"Cold room alarm","source":"Depot 7 inspection log","asOf":1748736000000,"days":30,"trials":40,"affected":24}]
```

Use the exact signal of the operational risk and a matching 30, 90 or 365 day window. The historical record must be no more than a year old when used. The range is a Wilson interval applied to the conditional gain over the best feasible alternative. It includes the intervention cost, any displaced order margin and the value of a competing intervention. The statement table retains the original probabilities. A duplicate signal across risks cannot identify which risk an owner example concerns, so it is excluded. A mismatch is a reason to investigate. Samples may be biased, overlap or describe a previous process. A new inspection may supersede a past owner decision.

## Input contract

Supply a fresh, de-identified export through New statement. Desktop integrations with the owner's existing access can also submit the same JSON to the task. No database or email access is granted. For each statement or correction, select only orders and controls independently cleared for internal recommendation. Every box starts unchecked. Cancel if nothing is cleared. Selecting a control permits Ken to evaluate it. All underlying exposures still count. This step grants no permission to spend, send or execute.

Desktop integrations must pass a separate `reviewScope` alongside `data`, the task key and the current revision for any eligible order or risk. For the example below, use `{"source":"Depot-7-2025-06-02","asOf":1748822400000,"offers":["A"],"covers":["M"]}` with the updated timestamp. Include both lists, even if one is empty. Obtain the selection from the owner independently of the file. A statement cannot supply its own clearance. Pending selections live only in memory. After a restart or restore, reimport the pending statement, select the permitted orders and controls again, then resume. A retry confirmation alone cannot authorize a selection. Pure accounting closes need no selection.

If any current or historical row in this task is outside the current selection, the report uses validated plan IDs, measured cash and comparisons over 30, 90 and 365 days. Ken and the board can still weigh the evidence. Their free-form suggestions stay out of that report because a sentence can contradict a valid selection. A blocked decision remains on hold. This restriction carries across later periods, including after a row drops out of a statement. When every period has a complete row list, fresh clearance for all relevant items restores narrative recommendations. If an older report lacks that list, the task keeps structured recommendations. The shortlisted plans alone cannot identify every excluded order. Never select a retired item just to restore prose. No agent or test operator needs to forward reports.

Use a unique source reference and set `asOf` to the actual UTC observation time in milliseconds. The example uses an old timestamp and will be refused unchanged. Amounts are nonnegative integers in one stated unit. Use minor units for precision. Separate posted receipts and payments from restricted funds, remaining obligations and uncollected invoices.

```json
{
  "asOf": 1748822400000,
  "source": "Depot-7-2025-06-02",
  "unit": "EUR",
  "opening": 140, "receipts": 80, "payments": 60, "statement": 160,
  "restricted": 40, "due": 50, "receivables": 150, "floor": 30,
  "capacity": [18, 6], "limit": 1,
  "offers": [
    {"id":"A","revenue":100,"cost":40,"advance":20,"credit":0,"requires":[14,4],"eligible":true}
  ],
  "risks": [
    {"id":"M","signal":"Cold room alarm","source":"Depot network",
     "cost":3,"avoidedBps":10000,"exposure":[40,40,40],"probabilityBps":[400,400,400]}
  ],
  "context": "One incident possible. Eligibility confirmed by the owner."
}
```

- The statement must equal opening plus receipts less payments. Spendable cash excludes restricted funds and outstanding obligations. The warning refers to the difference between this amount and the cash floor.
- Each capacity position must match the corresponding resource in every offer. Advance is an immediate receipt against revenue. Credit is the deferred part of the cost. Record later settlement in future books. Eligibility must be established at the source.
- If revenue is earned later, set the optional integer `revenueAfterDays` on each offer. Cost counts from commitment. A sale earned on day 180 contributes its cost alone at 30 and 90 days and the full margin at 365 days. Omit the field only for immediate revenue. A date mentioned only in narrative context does not change the calculation. Cash still reflects upfront funding.
- To correct a completed recommendation before the next scheduled review, pause the review and upload a newer statement with a distinct source. Confirm the metered review to use it now. The next scheduled date stays unchanged. After a change to the mandate, earlier recommendations remain available under Previous report.
- Risks describe separate, non-overlapping loss components. Provide cumulative probability in basis points and loss given occurrence for each horizon. Do not sum the three horizons. The comparison considers at most three jobs and one mitigation, with upfront intervention cost. Cost of waiting compares the best feasible expected contribution with doing nothing. These are conditional estimates.
- Each risk may also carry a local sample in `local` with `source`, `asOf`, `trials`, `affected`, `days` and `condition`. Use `confirmed` when the current trigger was independently verified and `uncertain` otherwise. An observed conditional failure frequency does not establish that the trigger is present. Conflicting samples stay separate. The table keeps the original assumptions visible.
- All selected directors vote independently. If operations and every adviser agree, all forecast ranges span at most ten percentage points and no comparable cases need investigation, one rotating member challenges the plan. Otherwise each adviser critiques the evidence.
- Closing statement only uses the same record shape with empty offers and risks. It logs a reconciled observation without a model call. An observed negative cash buffer can count as an adverse outcome. Forecast accuracy reports 100 times one minus mean squared probability error for the warning event, with sample counts. A dash means no scored cases. Use the first observation on or after each horizon within seven days. Missing forecasts or observations earn no points. Scores describe forecast calibration, never profit caused by an individual director.
- The desk records reports and owner lessons in the local profile in a file with restricted permissions, without application-level encryption. Only use data cleared for the selected model providers. The ledger and status go to the selected team. Approved owner guidance is included for Ken and the selected advisers. The review does not post chat messages, contact customers, commit orders or move money.
- Pause before changing a pending record. To reapprove new models after a block, discard only the pending statement, edit the schedule and submit a fresh statement. Previous results stay in place. A reconciliation error, failed provider call or interrupted review holds the schedule for inspection. Each scheduled call has a four-minute deadline. Resume can incur fresh charges. A malformed structured response may receive one correction attempt. Remove deletes this review journal entry including scores. It cannot retract previously sent data or erase usage receipts.

## Backups and deletion

Restoring a workspace pauses active schedules, including on the original desktop. Check the pending statement against your latest records before selecting Resume. A backup may predate a completed review and resuming it can pay for that work twice. Discard the pending statement if it has already been processed.

Deleting a task or its room cancels its active review and removes the corresponding schedules, statements and reports from the current journal. Archived or closed tasks retain their records. Open the task on the desktop and choose Status, then Scheduled reviews to inspect the last report or delete the record without reopening the task. Earlier backups and recorded usage remain.

## Desktop integration

The authenticated local owner can read `/api/ken-reviews/{groupId}/{threadId}`. The owner setup screen submits the approved identities and model selections. For an existing schedule, send a JSON POST with `key` and `revision` from the latest schedule, `action` set to `statement` or `close`, and the raw object in `data`. Reload on a conflict. Never resubmit a decision after an ambiguous failure without checking the last saved state. A schedule key is a version identifier and grants no access by itself. No companion, service principal, hosted workspace or remote owner can issue this command.
