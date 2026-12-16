# Optional export reader for a specialist

Use only a private, standalone SQLite export prepared by the owner from a trusted system. Never point this at a live or arbitrary database. No discovery, database login, posting, changes to the source or general SQL tool is provided. For another product use its own approved read integration or request a suitable export. Never promise live coverage from a snapshot.

On a desktop with a compatible Node 24 installation, the owner can approve a local stdio MCP configuration on the intended bot. Use the absolute Node executable as the command. Supply the following separate arguments in order.

1. Absolute path to this folder's ledger.mjs
2. Absolute real path to the approved standalone .sqlite export, up to 64 MiB, with no live writer or sidecar files
3. Entity code and branch code as two separate arguments, each 1–48 letters, digits, underscores or hyphens
4. One month in YYYY-MM format
5. One uppercase currency code
6. Consent expiry in UTC epoch milliseconds
7. Maximum age of the control in whole hours, 1–168

Keep the export local and restricted to the specialist's account. Use codes unrelated to customers. Explain who can use the proposed server. If it would be shared with other bots, do not register it. Ask the owner to restrict the configuration first. Do not grant administrator access. Time limits are an additional check, not a substitute for the owner's access controls. Pause the schedule and disable the connection on withdrawal.

The export must have two ordinary tables. Use TEXT columns entity, branch, period, currency in both. Preserve exactly the approved codes. ken_entries also has a unique nonempty TEXT entry_id per scoped movement and a signed INTEGER amount_minor after reversals. ken_control also has INTEGER observed_ms, expected_count and expected_net from an independently verified source. Include exactly one control per scope. Preserve amounts in the currency's minor units. Never generate the control from the same rows being tested. Ensure the control time reflects the age of both inputs.

After approval, check the tool list. A selection is not proof of access. A fresh read_completed response confirms a scoped read at execution.completedAt. It supersedes the earlier selection status for that read only. The control time observedAt is separate. It is not proof of a bank deposit or a future grant. If status is approval_expired, report that the tool was called and the result was withheld. Return no figures. Do not claim a successful read or a change of owner. Do not retry, reuse old figures or broaden the scope. Ask the owner whether to renew the same limited access. Both paymentVerified and revenueVerified stay false even on a match. Use the signed net per ledger only for reconciliation. Call reconcile_ledger with no arguments. Confirm the reported scope, currency, observation time, counts and variance. Forward the reconciliation line unchanged. Compare the handoff against the exact ledger, control and signed variance in minor units. Hold if any figure differs. Keep both timestamps in ISO format. Do not treat a count or date as money. An error, empty export or mismatch requires investigation. Matching counts and totals alone cannot establish completeness, prevent offsetting errors, prove payment or certify accounts. Require a separate review for material decisions. The tool cannot expose individual transactions. Do not send row-level data in a delegation.

## Optional cash review

Ask separately before sharing the cash assumptions, anonymous project codes and scenario summaries with the specialist and Ken. Leave this feature off for ordinary reconciliation. Only the owner can opt in by adding a final argument `--review-cash` to the approved command and supplying a `cash_plan TEXT` column on the same scoped control row. Review the changed command and renew approval. Never let a model fill gaps in the export. Pause if the objective, timing or constraints have changed.

Use the same period, minor units and currency as the export. Supply one JSON object with exactly these fields, plain integers, no duplicate keys and no more than 16,000 characters. Use a fresh UTC epoch millisecond `asOf` no later than the control observation. Record the age of the oldest relevant input. Keep the spreadsheet or other source with the owner.

```json
{
  "asOf": 1797379200000,
  "opening": 15000,
  "floor": 4000,
  "capacity": 5,
  "required": [3000, 1000, 0],
  "incoming": [0, 2000, 0],
  "items": [
    {"id":"R","cost":[5000,0,3000],"units":4,"contribution":6000,"requires":[],"excludes":[]},
    {"id":"S","cost":[1000,0,0],"units":1,"contribution":500,"requires":["R"],"excludes":[]}
  ]
}
```

- Opening is independently established available cash before the extra reserve. The owner agrees to hold back the magnitude of any ledger variance, including an unexplained surplus. Never add the ledger total or projected gains. Keep the floor at opening and after each checkpoint.
- Use 1–24 ordered checkpoints. Incoming receipts precede mandatory outflows and project costs within a checkpoint. Split a checkpoint if the order differs. Use the same length for every series. The delayed case assumes all listed receipts arrive after the final checkpoint. Exclude contingent receipts that depend on selecting a project.
- Supply up to 12 optional projects, each usable once, with fixed costs and one shared capacity expressed in whole units. Each contribution is expected incremental value after all costs. Do not charge the costs to contribution twice. Only contribution may be negative. Each amount or capacity is at most 10^12 in absolute value. Codes are unique uppercase ASCII letters, digits, underscores or hyphens, 1–16 characters. Dependencies require joint selection. Exclusions forbid it.
- Read `cashReview` only when the current call succeeds. Forward the top choice and its alternative for both scenarios without changing codes or amounts. The alternative is the next feasible selection. A missing alternative means no second feasible option. Do not quote unsupported comparisons. Project cost excludes mandatory outflows. A null scenario has no feasible choice. An empty list means select nothing. Compare minimum cash against the floor, including `minimumIfDelayedMinor` for the on-time choice. When receipts are uncertain, use the delayed case. Ties prefer the larger delayed minimum, then the relevant minimum, then fewer projects.
- Missing entries, an empty ledger or no feasible delayed case requires a hold. Investigate every mismatch before commitment. A feasible scenario supports analysis only. It cannot certify future receipts or authorize a payment. If inputs cannot express the problem, report the limitation and request a separate review.

## Before extending more credit

Check whether expected contributions still match actual collections. A short cash forecast can look safe while recurring defaults exhaust the reserve later. For each affected segment look at exposure, overdue age, missing receipts, reversals, concentration, and obligations beyond the modeled period. Never count a promise as cash. If evidence is incomplete, or an owner-agreed limit is breached, hold new exposure in that segment and request a fresh comparison without those orders. Ask the reviewer to quantify the lost opportunity if settlement is merely late. Keep a hold in force until reconciliation even on days with no new alert. A watch can use metrics.js.txt with separately approved aggregate limits. Never infer a universal limit from an example.
