# Business bundle integration

The individual AI checkout and `bundleGrants` share `readPaidSubscription` for
verified provider receipts. No business products, checkout routes or key
workers are enabled. The individual catalog and existing accounts stay separate.

## Server contract

1. Construct `bundleGrants(dedicatedLedger, adapter)` with a fresh Ledger.
   A database binds to one provider, merchant and environment. Use
   `dodoReceipts(config, api)` or a compatible verified adapter. The adapter
   must authenticate deliveries, fetch payment and subscription records from
   the merchant and reject unpaid, refunded, disputed or prorated charges.
2. After verifying the product and authorizing the buyer, call
   `pin({ order, organization, customer, session, members }, offer)` on the
   server. Supply a unique checkout and the verified IDs of all named seats.
   Use a trusted offer with `id`, integer `revision`, unique provider `product`,
   `amount` in pre-tax cents, `currency: "USD"`, `interval: "month"` and `seats`.
   A new revision needs a new product. Keep the order and roster immutable.
3. Pass the payment ID from the verified queue to `reconcile(paymentId)`.
   A paid period gets one grant even on replay. Renewals require the same
   subscription and start exactly at the previous end. Route signed refund
   and dispute deliveries to `hold(raw, headers)`, including early arrivals.
   Holds persist for review. Returning from checkout never activates access.
4. Check current organization membership and call
   `current(order, organization, member)` on every use. A missing, held,
   expired or unassigned period returns `null`. Treat the grant ID as a
   receipt reference only.

| Offer components | Result for each assigned member |
| --- | --- |
| `software` only | Named software entitlement, no AI key |
| `ai: { scope: "organization", allowance }` | One shared key reference and one total AI cap |
| `ai: { scope: "member", allowance }` | Separate references with equal shares, remainder assigned by sorted member ID |
| Both fields | Software and the selected AI allocation for the same period |

`allowance` is the entire bundle budget in micro-USD. A server-side key
worker must deduplicate by `ai.keyRef`, enforce `ai.credits` once per reference
and expire keys at `end`. The module returns allocation instructions only.
Before selling, supply approved products and pricing, authenticated membership
and revocation checks, funding and spend controls, provider key creation and
disabling, subscription status handling and a durable event queue. Test these
with the selected merchant. The local tests use isolated ledgers and fixtures.

```sh
node --test apps/ai-pilot/commercial/bundle-grants.test.mjs
```
