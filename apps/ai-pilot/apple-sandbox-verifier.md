# Apple sandbox signature evidence

This internal module has no route, checkout, notification listener, wallet mutation or production entry point. Its SDK is a development dependency. No store account, signing key, payment or live Apple receipt was used in the tests.

## What it verifies

Call `appleSandboxVerifier({enabled:true,productId,appAppleId})` with the one configured consumable and numeric App Store app ID. Missing settings and extra options fail closed. The bundle is fixed to `ai.startupbot.ios`. The verifier always requests the Sandbox environment and online certificate status checks from [Apple’s Node library](https://github.com/apple/app-store-server-library-node/releases/tag/v3.1.0). The library may reuse a verified certificate chain from its cache.

- `verifyTransaction(signedTransactionInfo, {transactionId,appAccountToken})` compares both identifiers to the expected values. A future caller must take the account token from durable server state bound to the authenticated owner. A token supplied by the caller alone proves no ownership.
- `verifyNotification(signedPayload)` verifies the outer V2 signature, app ID, bundle and environment, then independently verifies the enclosed transaction. It returns a signed account token for server lookup. It has no authenticated owner context.
- The narrow profile accepts one purchased consumable, quantity one, a decimal transaction identifier equal to its original identifier, a UUID account token and consistent dates. Only ONE_TIME_CHARGE and full REFUND notifications are supported. Refunds require an explicit REFUND_FULL classification, allow an omitted percentage or exactly 100000, and retain the revocation date. Subscriptions, expiry-bearing payloads, partial refunds, reversals, ambiguous or missing fields and unsupported notification types require separate reconciliation. A rejected event must never be interpreted as an active purchase.
- Signed dates are historical evidence. The five-minute future clock allowance does not limit replay age. A signed purchase may have been refunded since signing. Never use these results alone to grant credit, finish a transaction or acknowledge a notification as processed.

## Internal Sandbox purchase intents

`appleSandboxIntents(ledger, settings)` returns an internal async issuer. Only trusted server configuration supplies `enabled: true`, numeric `appAppleId`, a single consumable `productId`, `catalogVersion` and integer `creditMicros`. Set the required `accountOrigin` to the trusted account service. Every issuance and retry requires an active email wallet session, a fresh verified-email check against that service and a matching owner. Legacy pilot keys and engine keys are ineligible. The issuer accepts a wallet session bearer and exactly `{requestId, productId, catalogVersion}`. The client retains the same random UUID v4 request ID across retries. The server issues a separate UUID v4 for StoreKit. Neither UUID authenticates a user.

The first successful call creates `apple_sandbox_intents` in the existing SQLite ledger. The table is dedicated to Apple Sandbox. A globally unique request digest binds the authenticated owner, iOS bundle, app ID, SKU and credit terms. A matching retry returns the original account token. Any conflicting binding fails without replacing the row. Workers must share the same SQLite file. Issuer checks happen before the write lock and local authentication is checked again inside the transaction. The result is returned after commit.

Keep the database and backups private. The account token is stored to support recovery and future notification matching. Never log the result, bearer or request body. The table stores no wallet credential. No public route calls this module. It does not contact Apple, change Stripe orders, fund inference, or map storefront prices to credits. The credit snapshot describes proposed test units only.

Run `pnpm exec vitest run scripts/testing/apple-sandbox-intents.test.mjs` for temporary SQLite fixtures, concurrent workers and process exits on either side of commit.

## Required before granting credit

These steps remain unimplemented. Verify a real sandbox purchase and notification first. Keep sandbox credits isolated from real inference costs and exclude payloads, account identifiers and credentials from logs.

1. Integrate the internal issuer with authenticated checkout and StoreKit. Match signed evidence to the persisted intent and enforce one purchase per intent. Reconcile conflicting transactions without reassigning the token.
2. Fetch current signed transaction information from Apple in Sandbox and verify it again. Hold unavailable, ambiguous or unsupported states for reconciliation. A valid earlier charge still verifies after a refund.
3. Deduplicate deliveries by notification UUID and purchases separately by store, environment, bundle and transaction ID. Persist refund evidence even before a matching purchase arrives. A late or repeated charge must never undo that refund.
4. After the remote lookup, recheck owner and evidence version inside one write transaction. Retry reconciliation if newer evidence arrived. Commit the purchase record, grant or reversal and processed delivery together. Recover interrupted work idempotently. Finish or acknowledge processing only after durable commit.

## Trust and dependency review

The PEM contains the public [Apple Root CA G3](https://www.apple.com/certificateauthority/AppleRootCA-G3.cer) listed by [Apple PKI](https://www.apple.com/certificateauthority/). Its DER SHA-256 is `63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179`. Rotation requires reviewing and updating both the file and the pin. No private key is included.

The lockfile pins the npm integrity of Apple SDK 3.1.0. Its MIT license credits Apple Inc. The transitive jsrsasign 11.1.5 package is also MIT. Preserve the respective copyright and license notices if distributing either library. The [maintainer announced end of support](https://github.com/kjur/jsrsasign/blob/master/ChangeLog.txt). Resolve that maintenance risk before exposing a verifier to public input.

On 2026-12-03, comparing `pnpm audit --json` with base `f9bf6e510` gave the same 91 npm advisory IDs across 17 affected module names and 77 distinct GHSA IDs. By unique npm ID there were 6 low, 33 moderate, 51 high and 1 critical. Counting reported dependency paths gave 93 entries, including 35 moderate. No advisory path included the Apple SDK. The [GitHub advisory query for jsrsasign 11.1.5](https://api.github.com/advisories?ecosystem=npm&affects=jsrsasign%4011.1.5) returned no matches. These are point-in-time findings, not a safety guarantee.

## Offline checks

Run `pnpm exec vitest run scripts/testing/apple-sandbox-verifier.test.mjs`. The test harness creates disposable EC keys in memory and signs synthetic payloads. The unchanged verifier rejects the local chain. For policy and signature tests only, Vitest substitutes the test trust anchor and certificate status result on the SDK prototype, then restores both. The SDK still checks chain signatures, dates, certificate extensions and JWS signatures. The module never imports the harness or accepts alternate trust settings. No successful Apple Sandbox or live OCSP exchange has been demonstrated.
