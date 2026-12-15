# StartupBot remote release review, December 14, 2026

Audited tigerthong1102/MoonBot 2fd5374a7c0d5069269ba885126e4dbd2f06b95f and milind-soni/OpenMausBot c02f615769dfce9468d0ef84b2b26bee1ecacd49. Follow-up to #43 and #52. Upstream #9581 split auth routes. Recheck that boundary before porting. No enterprise code required. See LICENSING.md and NOTICE.

## Threat model and release invariants

The owner grants access on a trusted local desktop. A peer, saved address, renderer, QR recipient, reverse proxy, agent tool result and customer VPS are each separate trust boundaries. A private address, a DNS match and a successful probe grant no rights. Protect device secrets, conversation history, files, computer input, admin settings and paid inference independently.

* A stale CLI response must never undo an off switch. Recheck policy and server identity across asynchronous discovery and Serve startup. An unreadable enrollment is unknown. A successfully read empty enrollment is standalone. Never infer either from connectivity to Cloud.
* Treat the LAN and tailnet as hostile. Require scoped sessions, rate limits and expiring one-use pairing. Verify Host, Origin, WebSocket upgrades, proxy trust and destination addresses independently. Reject cross-workspace tokens. On revocation cut streams and control channels as well as new requests. Test after restart.
* Keep privileged IPC local, minimize grants and require human consent for file, terminal and computer actions. No secrets in support output. Require OS-backed token storage and exclude backup copies. Do not fall back from a failed authenticated HTTPS request to plain HTTP.
* Trust only the account service for reservations, settlement and verified payment events. Never give an agent a management key. Deny managed calls if owner, allowance, price or accounting outcome is uncertain. Reconcile ambiguous outcomes before retries.
