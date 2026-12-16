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

After approval, check the tool list. A selection is not proof of access. A fresh read_completed response confirms a scoped read at execution.completedAt. It supersedes the earlier selection status for that read only. The control time observedAt is separate. It is not proof of a bank deposit or a future grant. If status is approval_expired, return a blocked report without numbers. Do not retry, reuse old figures or broaden the scope. Ask the owner whether to renew the same limited access. Both paymentVerified and revenueVerified stay false even on a match. Use the signed net per ledger only for reconciliation. Call reconcile_ledger with no arguments. Confirm the reported scope, currency, observation time, counts and variance. Forward the reconciliation line unchanged. Compare the handoff against the exact ledger, control and signed variance in minor units. Hold if any figure differs. Keep both timestamps in ISO format. Do not treat a count or date as money. An error, empty export or mismatch requires investigation. Matching counts and totals alone cannot establish completeness, prevent offsetting errors, prove payment or certify accounts. Require a separate review for material decisions. The tool cannot expose individual transactions. Do not send row-level data in a delegation.
