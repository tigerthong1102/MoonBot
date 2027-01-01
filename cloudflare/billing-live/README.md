# Startup AI Plan billing

The public website forwards the /billing routes to entry.mjs. It uses a private BILLING binding for verified account and payment operations and SITE for unrelated pages. production.mjs exports the AccountPlans private service and the Acceptance and Monthly SQLite Durable Objects. The browser app verifies the issuer before calling AccountPlans. Native clients send the issuer login to /v1/plan/status and /v1/plan/draft. Only the billing service handles provider keys.

## Deployment boundaries

Build each Worker separately. Use the existing operator configuration outside this repository. For the billing service, enable Node compatibility, bundle node:sqlite against sql.mjs and use the existing ACCEPT namespace. Introduce MONTHLY with a new SQLite migration, preserving old namespaces and migration tags. Bind ACCOUNTS to the same issuer as the applications. Keep SEAL, PRIVATE_CONFIG, DODO_RUNTIME, DODO_SIGNING, OR_MANAGER and OR_READ in Workers Secrets. Move disabled legacy workspace entries to router.archivedKeys in the private config before migration. Each entry needs its exact name, SHA-256 digest of the provider key hash, limit and latest allowed expiry. Unknown entries fail closed. Configure CUSTOMER_PORTAL on both Workers with the merchant's public Dodo login URL. The portal button is omitted if none is configured.

Use a distinct MONTHLY_CONFIG, MONTHLY_BUSINESS_ID, MONTHLY_SEAL, MONTHLY_OR_MANAGER and MONTHLY_OR_READ for monthly service. The private config holds the merchant catalog, permitted owners, the separate OpenRouter workspace and verified capacity. An explicit managedModels list remains restrictive. A workspace without that list uses reviewed model and price bounds, with Smart Auto available only under a compatible provider policy.

Keep MONTHLY_ENROLL in servicing mode while validating existing customer access. The open value enables new orders subject to the independent merchant, consent, owner, payment and funding checks. Close new enrollment by restoring servicing. Keep the webhook and alarms running for outstanding payments, invoices, reversals and renewals. Never reset an existing ledger or regenerate the sealing key during rollback.

Plan changes are disabled unless MONTHLY_PLAN_CHANGES is set to enabled. Verify Live subscription management permissions, pricing, discounts, tax previews and available funds before activation. A buyer confirms a fresh quote for immediate upgrades. Grant the new period only after reconciling the exact payment and disabling the prior key. Downgrades and cancellation keep paid access through the current period. Reconcile uncertain provider writes without replaying them. Keep enrollment closed during maintenance and verify that existing customers can still manage their subscriptions.

## Mobile gateway

Deploy the matching `apps/ai-pilot` gateway before mobile enrollment. The iOS and Android apps call `/api/mobile-plan/status` and `/api/mobile-plan/draft` through the gateway. The gateway forwards a verified issuer session to the billing Worker. Keep `STARTUPBOT_PILOT_ACCOUNT_ORIGIN` equal to `accountIssuer` in `electron/account-sign-in.mjs`. Check the intended mobile deployment has `STARTUPBOT_MOBILE_PLUS=1` and is separate from review accounts and Zalo Live. The route defaults to off. A disabled or incompatible gateway returns HTTP 404, which both apps treat as no available plan.

With new enrollment closed, verify the same authorized test account through each app and the gateway. Confirm the paid tier, current period, weekly balance and reset time. Check sign-out, switching accounts and relaunch. Use a simulated provider for a streamed reply and check that the period binding survives the gateway. Keep the enrollment, funding and plan-change controls independent of the mobile route.

## Verification

Use Node 24 and the locked project dependencies. Run from the repository root.

    MONTHLY_TEST_WRANGLER="$PWD/node_modules/wrangler/package.json" node --test --test-concurrency=2 cloudflare/billing-live/*.test.mjs apps/ai-pilot/commercial/*.test.mjs

These tests substitute provider responses. Before enabling sales, verify the matching live products, monthly renewals, funding including outstanding obligations, signed callbacks, return to the app, customer portal and invoice readback. A redirect alone cannot activate a plan. Do not retry a checkout or key creation with an unknown outcome. Reconcile against provider records first.

The app at https://app.startupbot.ai/billing serves the plan catalog. Each purchase link opens the selected plan directly. The account service resolves the current buyer again before confirming the price. For a monthly upgrade the catalog price is reduced by the smaller of the remaining time value and unused allowance value. Only the fresh Dodo quote can authorize the final amount including tax.

Existing one-time pass holders can start a higher monthly plan at its published price. Their pass has no recurring subscription to prorate. It remains usable until verified payment or expiry. The first paid monthly grant takes precedence for every client, even if later suspended. Legacy receipts remain bound to their original owner.

Startup AI Credit requires MONTHLY_CREDITS=open, an eligible active subscription, a separately verified one-time Dodo product and sufficient funding. Each purchase starts at USD 10 and expires independently after 12 months. Spending uses the weekly allowance first, then the earliest-expiring enabled credits. A second tab must resume the existing pending purchase or wait for reconciliation.

## Opening checkout from an app

Keep comparison inside Plan & billing. A signed-in desktop build sends the selected tier, credits or billing and language to the native handoff route. Eligible mobile apps use the same operation on their account gateway. The gateway must support POST /api/mobile-plan/handoff and preserve its authenticated companion and history-generation checks.

The native client opens https://app.startupbot.ai/billing/handoff with a single-use code in the fragment. The landing page removes the fragment and exchanges the code within 60 seconds. A separate HttpOnly cookie authorizes the selected order for up to ten minutes. It cannot sign in to chat. The issuer session is checked again before dispatch. A conflicting browser identity, a stale tab, or expired access requires reopening from the app. Never record the link, credentials or cookie in analytics or logs.

Deploy the billing service, the matching web Worker and the mobile gateway before shipping the new clients. Smoke the selected plan, credit, invoices, stale account and expired links without making a live charge. Run cloudflare/browser-app/billing-handoff.test.mjs and scripts/testing/mobile-plan.test.mjs alongside the billing suite.
