# Dodo Payments for managed AI

The service defaults to Paddle for legacy configurations. A Dodo deployment needs a separate ledger and explicit operator configuration. No live merchant, public checkout, external key or app link is enabled by the repository.

## Six monthly products

Use one recurring SaaS product per plan, in the same Dodo business and environment. Set USD prices before tax, billing frequency 1 Month and subscription duration 20 Year (Dodo's long-running subscription setting). Disable trials, standing product discounts, purchasing power parity, localized pricing and add-ons. Keep the actual product IDs in the private AI configuration. These example IDs are placeholders.

| Plan | USD per month | Initial AI ceiling at 80% (USD) |
| --- | ---: | ---: |
| Starter | 10 | 8 |
| Plus | 20 | 16 |
| Pro | 50 | 40 |
| Super | 100 | 80 |
| Max | 200 | 160 |
| Ultra | 500 | 400 |

Merge these properties into the commercial service configuration, retaining the appropriate account issuer, origin, operator, audience, model policy and funding settings.

```json
{
  "environment": "sandbox",
  "billingProvider": "dodo",
  "dodo": {
    "businessId": "bus_replace",
    "webhookId": "whk_replace",
    "products": {
      "starter": "pdt_starter",
      "plus": "pdt_plus",
      "pro": "pdt_pro",
      "super": "pdt_super",
      "max": "pdt_max",
      "ultra": "pdt_ultra"
    }
  }
}
```

Set AI_BILLING_ENVIRONMENT to sandbox and supply DODO_TEST_API_KEY and DODO_TEST_WEBHOOK_SECRET only on the server. Omit Paddle credentials, clientToken and PAYOS_MODE. The legacy PADDLE_ENVIRONMENT setting, if present, must agree. Configure the HTTPS endpoint at the exact billing origin plus /webhooks/dodo. Select all entries in dodoEvents in billing-provider.mjs explicitly. The server needs checkout session creation and read access to sessions, payments, subscriptions, products, webhook configuration and the signing secret. Separate catalog authoring from runtime credentials. Keep the Dodo Test ledger separate from the existing Paddle ledger.

Run `node check-staging.mjs initial` before initialization, then use the existing service.mjs and checkpoint workflow. Preserve all OpenRouter funding, key and model controls. A sandbox has smaller key caps than the nominal production allowance. Use an invited test user and Dodo test payment details. Confirm delivery in the dashboard, the signed notification, the matching server-side payment and subscription, the recorded period, a single bound key and the first metered draft. Replay the notification, verify a second user remains isolated, cancel renewal and test a refund. Check key disablement. The return page never grants access.

## Customer handoff and plan changes

Open the configured billing origin with `/?lang=en#plans` or `/?lang=vi#plans`.
The Billing shortcut uses the same language and the `#billing` fragment.
The app never puts an account identifier, session or key in this URL. Sign in
in the browser, verify the email and review the monthly price. Dodo hosts the
payment form. All six prices exclude tax. Show the tax and original total
from the verified receipt. For example, a $50 Pro charge with $5 tax totals
$55 and funds the same $40 AI budget as a $50 charge with no tax. Never add
another fixed VAT fee on top of the provider tax.

### Using the hosted web app

Build the personal web workspace with the approved
`VITE_STARTUPBOT_AI_BILLING_ORIGIN` on a separate first-party hostname.
Only `https://app.startupbot.ai` adds the fixed `entry=web` hint. Keep the
original chat tab open, sever the opener and suppress the referrer before
navigation. A repeat click focuses the outstanding tab when the browser
permits it. The account page accepts only section changes from the app
origin and ignores them during confirmation. A bank or provider page is
never redirected. The Back to StartupBot button closes the separate tab
on request. Browsers that disallow closing it show a manual return hint.

Expose authenticated `GET /api/account-usage` and `GET /api/auth/session`
on the app's own gateway. After validating the signed-in cookie and
checking the user with the same account issuer as billing, return
`via: "cookie"` on the session response. The session ID is the existing
per-login identifier, never the cookie or the issuer token. Before
workspace dispatch, use the following handler for the usage route.

```js
if (path === "/api/account-usage") {
  return webPlanResponse(request, {
    session: { id: auth.id, userId: auth.userId, exp: auth.exp },
    user, owner,
  }, id => commercial.usage(id));
}
```

Import `webPlanResponse` from `web-usage.mjs`. Bind the last argument to
the private consumption service, in-process or via authenticated service
RPC. Use the verified issuer ID for the ledger and the opaque workspace ID
for `owner`. Never take either from request parameters. Keep credentials
and raw ledger data off the browser. When the private service is missing
the handler returns 503. Only the plan name, active flag and end date
accompany the opaque workspace and session identifiers. Responses are
never cached. The settings view reads the current plan on focus and
discards late replies on blur, sign-out, account changes and expiry.
If usage is unavailable, the shortcuts still work without a paid badge.
Do not infer an entitlement from a URL, message, tab closure or cached
plan name. Every managed request still needs server-side admission.
The browser signs in to billing independently. Never forward a session,
a workspace identifier, an email address or a chat URL to the portal.

### Verifying payment

The browser return performs one authenticated status check and polls the
account. A paid response queues reconciliation. An expired session may be
retired only after a provider check. Never treat a return URL as a receipt.

The authenticated billing page at `#billing` lists payments, displays the
settled tax and total, and links to the correct Dodo customer portal for
card and billing edits. Customers sign in there with their purchase email.
Card fields stay on Dodo. Keep the hosted order summary visible on mobile.

Allow [payment invoice downloads](https://docs.dodopayments.com/api-reference/payments/get-invoice)
on the runtime credential. The browser posts an opaque session-specific
reference to `/invoice`. The service resolves an owned payment, checks the
merchant, subscription and buyer, retrieves a PDF up to 4 MiB from Dodo,
then revalidates the session before serving an uncached attachment. Verify
one original invoice and one upgrade invoice in Test. An unavailable PDF
must leave the receipt visible and allow a retry without a new checkout.

Allow the service to read subscriptions and to call these endpoints on the
same Dodo business only.

- A higher monthly price starts a fresh month upon successful payment. Use
  the [Dodo preview](https://docs.dodopayments.com/api-reference/subscriptions/preview-change-plan)
  before showing the bill and again before confirmation. Send the identical
  plan and discount using `effective_at=immediately`, `full_immediately` and
  `prevent_change` to the existing subscription.
- A lower price takes effect on the next successful renewal only.
  `POST /subscriptions/{id}/change-plan` schedules a downgrade at
  `next_billing_date`. Pair it with `full_immediately` and
  `prevent_change` as specified in the [Dodo API](https://docs.dodopayments.com/api-reference/subscriptions/change-plan).
  Nothing is charged at selection. A failed change can renew the old plan.
- `DELETE /subscriptions/{id}/change-plan/scheduled` keeps the current
  product. The customer must explicitly confirm Keep. An uncertain Keep can
  be retried by the customer after a fresh read of that exact schedule.
  The background worker only reads the provider.
- Grant the runtime credential permission to
  [update a subscription](https://docs.dodopayments.com/api-reference/subscriptions/patch-subscriptions).
  For end-of-period cancellation, `PATCH /subscriptions/{id}` sends only
  `{"cancel_at_next_billing_date":true}`. The service checks the exact
  subscription, customer, order, product, price and paid window before
  sending and again with an independent GET. It issues no refund or
  immediate termination. A scheduled switch requires an explicit Keep
  first. Resolve an unconfirmed switch before cancellation.

Existing subscribers can stop renewal while sales are paused or updated
usage terms await acceptance. A confirmed cancellation leaves the current
allowance and key usable through the paid period and releases the next
renewal reserve. Continue processing `subscription.updated`,
`subscription.cancelled` and `subscription.expired` notifications.

If confirmation is unavailable, the account shows a pending cancellation.
Renewal may still occur. Keep the reserve and check status with the signed-in
account's `POST /cancellation-status`. This endpoint and the worker only
read Dodo. An explicit retry requires a fresh account view, checks the same
paid period and reuses the request key. Dodo [keeps PATCH keys for 24 hours](https://docs.dodopayments.com/api-reference/idempotency).
Verify the current subscription before every retry. A paid renewal supersedes any
unconfirmed request for the previous period. Review that payment and its
renewal status before taking further action.

## Configure a promotion

Start with all campaigns disabled. In the operator account open **Promo codes**,
set a 3–11 character prefix, a start and end in local time, eligible plans, new sales
and/or upgrades, total uses and a per-buyer cap. Set a percent or a fixed
number of US cents. The final subtotal must be at least $1. Save a paused
campaign first and check its estimated margin. Reopen to activate or pause.
The editor shows the estimated margin for each selected new subscription
and a sample upgrade, using current catalog rates and sample tax. The
break-even commission ceiling includes rounding down to whole cents per
payment. Prepaid funding assumes pooled purchases. Past contracts may
have different rates. Leave room for foreign exchange, support, chargebacks
and infrastructure. The estimate never changes the customer quote.
A new revision preserves past redemptions. An upgrade quote holds no slot
until confirmation. Checkout reserves a slot when creating the order.
Reservations survive retries. A verified failure or expiration releases a slot.
If the original plan renews while an upgrade is pending, the service returns
the unused promotion slot in the same transaction that records the verified
renewal. A timeout or an unconfirmed renewal keeps the slot reserved.

After saving, select the campaign and copy its full code. The server adds
20 random hexadecimal characters to the prefix. Editing preserves that code.
Older short codes are ineligible for new uses. Pause them and create a new
campaign. Existing reservations and paid receipts keep their original terms.

Code checks share a ten-minute counter across checkout, checkout quotes
and upgrade quotes. Both accepted and failed attempts count. Each account
gets 12 attempts and each client address gets 120. Full-price purchases
and account management stay available.

For the local HTTPS proxy, set `promotionProxy` to `"127.0.0.1"` in the
account configuration before enabling campaigns. Restrict access to the
backend port to that proxy. Overwrite any incoming `X-Real-IP` with the
verified client address at the proxy, for example with nginx
`proxy_set_header X-Real-IP $remote_addr` on a directly connected edge.
Verify that two clients have separate limits. A missing or ambiguous address
prevents code checks. Without this setting, only the socket peer is used
and all clients behind the same proxy would share one limit.

The provider receives a unique single-use discount for the initial invoice,
restricted to the product and to the customer when a provider customer ID
exists. On a first purchase without an existing ID, the hosted form can show
the provider-generated code. The service verifies the order, session, code
ID, subscription and exact paid amount before issuing the allowance.
A renewal uses the pinned monthly price with no promotion. The marketing
code stays in StartupBot. Keep provider IDs and codes out of public pages.

The catalog editor sets the AI percentage for new contracts. Existing contracts
retain their revision, including at renewal and on a plan change. By default
the first allowance uses the monthly list price less the marketing discount
at the contract rate. The transferred credit has already funded its share.
The marketing funding option covers the discount from a separate company
budget and lets the customer use the full allowance. Neither option gives
credit for the marketing discount on a later upgrade.

Live Dodo referrals default to off. To offer them set the private configuration
field `dodo.referrals` to true and publish an operator referral policy.
Select a commission percentage, eligible plans, paid periods, review delay and payout
methods. One eligible period covers only the first charge. Renewals and
immediate upgrades each count as another paid period. A campaign permits
a referral by default. Uncheck that option to exclude referred buyers from
the campaign. The signed-up referral keeps its policy and percentage even
if the operator changes the rate later. The commission defaults to 10%
and uses the actual subtotal after both
deductions and before tax. It never increases the buyer’s price.
Review and record external payments separately. No money is sent by the app.

For example, $200 less $50 in unused value leaves $150. A 10% promotion
takes off $15. At a sample tax rate of 10% the total is $148.50 and the
eligible commission is $13.50. At an 80% AI rate the first allowance is
$148, comprising $40 of previously funded value and $108 newly funded.
The next full renewal restores $160. Verify the campaign estimate with
actual fees before publishing. Enabling both incentives can cause a loss.

## How an immediate upgrade is billed

Use the price and allowance of the customer's current catalog revision.
Compute both remaining fractions using the exact period timestamps and
settled usage across all seven-day windows. Wait for in-flight AI requests
to settle. Opening a new week has no charge of its own. Different models
consume different amounts of the same metered allowance.

```text
unused_time  = (end - quoted_at) / (end - start)
unused_AI    = (monthly_allowance - consumed) / monthly_allowance
paid_value   = old_price_cents - prior_campaign_discount
credit_cents = floor(paid_value × min(unused_time, unused_AI))
remainder    = new_price_cents - credit_cents
discount     = floor(remainder × campaign_bps / 10000) or fixed cents
subtotal     = remainder - discount
due_today    = subtotal + provider_tax_on_subtotal
```

With Pro at $50, half of its $40 internal allowance consumed and 8 days
elapsed out of 28, the unused portion is $25. Max costs $200 for a fresh
month. The buyer pays $175 before tax, or $192.50 where Dodo returns 10%
tax. Its next renewal is $200 plus applicable tax. The $20 remaining AI
budget and 80% of the $175 subtotal fund $160 for the new month. Each
previous period is closed exactly once. The same rule applies to every
upgrade in a chain. The prior grant's original end is retained for receipts.

Grant the service permission to verify and create a [flat discount](https://docs.dodopayments.com/api-reference/discounts/create-discount)
when either deduction is positive. An upgrade combines both deductions in
one private discount scoped to the existing customer, one product, one
redemption and one cycle. The billing UI shows each deduction separately.
Disable general coupon entry in [hosted checkout](https://docs.dodopayments.com/api-reference/checkout-sessions/create). The two-minute review shows the monthly price, credit, tax,
total and expected renewal. If usage, tax or price changes, show a fresh
bill and obtain a new confirmation. The preview's future amount includes
tax. The actual recurring subscription amount excludes it.

Reserve the new allowance and its renewal before dispatch. A timeout
leaves the request pending. Check the payment and subscription via signed
notifications or read-only status queries. Reconcile the merchant, customer,
order, transaction, discount, charge, tax, plan and period before switching
keys. Do not retry a charge from a worker. A refund or dispute on the
original payment also freezes dependent discounted grants up to the first
independent payment.

The private contribution estimate uses [Dodo card pricing](https://dodopayments.com/pricing)
and [pooled OpenRouter card funding](https://openrouter.ai/docs/faq).
It assumes 6% of the tax-inclusive charge plus $0.40 and a 5.5% funding fee
on the incremental AI budget. Keep funding purchases large enough to avoid
the $0.80 minimum affecting this estimate. The estimate excludes support,
foreign exchange, chargebacks and other overhead. It never changes a quote
or restricts a buyer. Recurring 10% commissions can exceed the remaining
margin at full utilization. Inspect actual fees and referral policy before
enabling additional recurring incentives.

For a downgrade the original key remains valid until the paid period
ends. The next key requires a verified, contiguous payment for the same
subscription and product or the exact saved switch target.
After timeouts, inspect pending changes and review events before retrying.
A missing schedule by itself cannot release the reservation. Do not remove
a pending intent or create a second subscription to repair a failed read.

The personal desktop and web shortcut requires a trusted build-time origin.
See [iOS](../../../ios/README.md) and [Android](../../../android/README.md)
for the narrower distribution and storefront gates. A disabled build must
never direct users to a checkout. See [business bundles](BUNDLES.md) for the
separate software, AI and combined entitlement contract.

## Live activation and rollback

Verify the website, identity and payout account in Dodo. Confirm the production website shows the actual offers, cancellation process, refund channel and seller. Require a successful Test purchase through the real provider and explicit operator release approval. Use an independent live configuration and secrets. Set both environment values to live and supply DODO_LIVE_API_KEY, DODO_LIVE_WEBHOOK_SECRET and STARTUPBOT_DODO_LIVE_BUSINESS matching the approved live business. This last value is an operator acknowledgement, not a provider verification result. Use a dedicated funded OpenRouter workspace and live recovery vault as described in LIVE-FUNDING.md and LIVE-SERVICE.md. Run `node live-runtime.mjs check-live`, then use the listed audience for controlled acceptance. Verify the chosen billing domain matches the app build setting VITE_STARTUPBOT_AI_BILLING_ORIGIN. Opening the app link never authorizes a charge.

Pause checkout for rollback. Keep webhook ingestion and reconciliation available for existing buyers. A refund or dispute freezes access pending review. Canceled contracts and frozen periods trigger key disablement. Investigate review events in the admin dashboard before retrying. A pending session with an existing payment remains held for reconciliation. An untouched or terminally failed session older than 25 hours can be retired on an explicit retry following a provider status check.

## Pricing changes and migration

When upgrading the previous six-plan catalog, create fresh monthly products for Max at $200 and Ultra at $500. Set each product’s `metadata.plan` to its lowercase plan ID and replace the corresponding IDs in `dodo.products`. Keep the old products for subscriptions already sold. A subscriber with an earlier catalog can keep or renew the current product. A target without a matching product and price is unavailable for a new switch. A mismatched plan tag or price blocks checkout. Run `node check-staging.mjs` against an existing Test ledger to verify the incoming offers before startup. Startup creates one new catalog revision, preserving historical contracts, custom rates and sale controls.

Create a fresh product ID for each price change, then publish the new ID and price in the admin catalog. Read-back checks happen before publication. The configured budget percentage defaults to 80% of the verified price. Historical terms stay pinned. The ledger supplies seven-day windows including a prorated last interval. Keep provider IDs, URLs and secrets out of user-editable application settings.

A future Stripe adapter can implement the hosted-billing.mjs interface for checkout, session status, signed events, payment facts and subscription facts. Add Stripe's own credential checks, origin allowlist and tests. Keep the existing Dodo ledger and webhooks serving existing subscriptions until migration is verified. Do not retarget a ledger by changing the provider string or bill a customer on both systems. A payment-method transfer requires provider support or new customer authorization.

### Friend invitation program

The billing server asks the configured account issuer for referral metadata
when verifying the current bearer for the account and checkout. Ignore any
client-supplied affiliation. Configure STARTUPBOT_REFERRAL_SERVICE_KEY to match
the private issuer secret before enabling the plan. When enrollment is active,
a missing issuer decision postpones first checkout. A mobile trial does not
consume a buyer's first paid period. A signup claim reserves the same buyer slot as
a checkout referral. Existing attributions and buyers with earlier orders
are never reassigned. Each payment can yield only one commission.

To enroll new buyers in live Dodo, use the existing private referrals switch
and publish a reviewed policy above version 1 with 1000 basis points, one
paid period and no renewals for standard checkout affiliates. Use
an explicit list of eligible AI plans. Use zero hold days and no manual review
for immediate enrollment, or retain a compatible legacy policy with fraud
review and at least 30 hold days for separate checkout affiliates. Other
legacy policies stay outside this program. Neither eligible configuration
delays a verified friend commission. Until then, the private conversion
view tracks verified links and paid periods without promising a commission.
The example ten-buyer, USD 10 credit milestone is a disabled preview. It
counts distinct approved or paid buyers and excludes held or reversed amounts.
No registration, claim, approval or milestone transfers money or grants a plan.

With the matching policy and a verified issuer profile, Billing displays the
same app.startupbot.ai invitation link as the clients. Previously shared
checkout links remain redeemable, subject to the same single-buyer slot.

Use this private query for reconciliation. The inviter ID appears when the
owner of the code opens Billing. A payment received earlier stays associated
with the code. Billing credits each eligible payment once the issuer confirms
that the code is active. A payout needs a verified owner.

Deploy the account Worker before Billing. The private POST endpoint
`/v1/referral-sources` uses both the profile and report keys. It resolves
up to 50 codes with confirmed joins to internal account IDs. Keep its body
and headers out of logs. Billing checks unconfirmed codes at startup and
every five minutes, then reconciles previously confirmed codes hourly.
Deletion in the gateway stops accrual immediately. Issuer-only deletion is
applied on synchronization. A missing response keeps unconfirmed rewards out
of the available balance without interrupting plan access.

```sql
SELECT invitedBy, inviter, buyer, joined, review, payment, eligible, amount,
       state, releaseAt, policy
FROM ai_friend_conversions
ORDER BY joined DESC, buyer, payment LIMIT 100;
```

Friend referrals earn 10% on each eligible confirmed purchase and every
eligible paid renewal, with no period limit. Checkout affiliate period
settings only govern checkout referrals. The payment ID protects against
duplicate provider delivery in the grant transaction. Earlier payments are
not replayed. A signup burst flag is informational.
Existing affiliate arrangements retain their own hold, approval and batch rules.
Refunds, disputes, account retirement and chargebacks still affect the balance.
Commission adjustments use the retained eligible amount.

The first friend withdrawal requires USD 200, tracked by recorded payouts for
the same affiliate. Later withdrawals have no minimum. Never combine legacy
and friend commissions in one batch. Friend payouts remain disabled while the
identity verification and AML integration is deferred. Enabling them will
require trusted current verification of the payout beneficiary, AML clearance
and two-factor authentication. User-supplied verification flags are ignored.
The statement and dashboard do not initiate a bank transfer.

### Private referral status

The account Worker can read the plan, earned commission, balance and minimum in USD cents through
POST /internal/friend-report. Configure STARTUPBOT_FRIEND_REPORT_KEY separately
from the profile key on both services. Use a random secret of at least 32
characters, restrict proxy access to the issuer and never log headers or bodies.
The endpoint rejects browser origins and cookies and scopes each requested
member code to the inviter recorded in ai_friend_profiles. It never returns
buyer IDs, addresses, prices, purchase references or invoice data.
The account service selects members from verified joins before calling Billing.

An active, unfrozen, unexpired paid period counts toward the paid total.
A trial or an order alone does not. An earned commission can outlast the paid period. The report does not change terms or issue
payments. Validate profile synchronization, seller environment, active periods
and reversals against the private ledger before enabling the report origin.
