# Dodo Payments for managed AI

The service defaults to Paddle for legacy configurations. A Dodo deployment needs a separate ledger and explicit operator configuration. No live merchant, public checkout, external key or app link is enabled by the repository.

## Six monthly products

Use one recurring SaaS product per plan, in the same Dodo business and environment. Set USD prices before tax, billing frequency 1 Month and subscription duration 20 Year (Dodo's long-running subscription setting). Disable trials, discounts, purchasing power parity, localized pricing and add-ons. Keep the actual product IDs in the private AI configuration. These example IDs are placeholders.

| Plan | USD per month | Internal AI cost ceiling in USD |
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
The app never puts an account identifier, session or key in this URL. Sign in
in the browser, verify the email and review the monthly price. Dodo hosts the
payment form. All six prices exclude tax. Show the tax and original total
from the verified receipt. For example, a $50 Pro charge with $5 tax totals
$55 and funds the same $40 AI budget as a $50 charge with no tax. Never add
another fixed VAT fee on top of the provider tax.

The browser return performs one authenticated status check and polls the
account. A paid response queues reconciliation. An expired session may be
retired only after a provider check. Never treat a return URL as a receipt.

Allow the service to read subscriptions and to call these endpoints on the
same Dodo business only.

- `POST /subscriptions/{id}/change-plan` schedules both upgrades and
  downgrades at `next_billing_date`. Pair it with `full_immediately` and
  `prevent_change` as specified in the [Dodo API](https://docs.dodopayments.com/api-reference/subscriptions/change-plan).
  Nothing is charged at selection. A failed change can renew the old plan.
- `DELETE /subscriptions/{id}/change-plan/scheduled` keeps the current
  product. The customer must explicitly confirm Keep. An uncertain Keep can
  be retried by the customer after a fresh read of that exact schedule.
  The background worker only reads the provider.

Reserve the larger budget before scheduling. Keep the original key until
the paid period ends. The next key requires a verified, contiguous payment
for the same subscription and product or the exact saved switch target.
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

Create a fresh product ID for each price change, then publish the new ID and price in the admin catalog. Read-back checks happen before publication. The 80% budget is computed from the verified price and historical terms stay pinned. The ledger supplies seven-day windows including a prorated last interval. Keep provider IDs, URLs and secrets out of user-editable application settings.

A future Stripe adapter can implement the hosted-billing.mjs interface for checkout, session status, signed events, payment facts and subscription facts. Add Stripe's own credential checks, origin allowlist and tests. Keep the existing Dodo ledger and webhooks serving existing subscriptions until migration is verified. Do not retarget a ledger by changing the provider string or bill a customer on both systems. A payment-method transfer requires provider support or new customer authorization.
