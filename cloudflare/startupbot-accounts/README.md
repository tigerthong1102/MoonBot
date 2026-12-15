# StartupBot mobile account service

This Worker uses the shared Better Auth email OTP implementation and revocable schedule proofs. It has a separate Cloudflare D1 database and signing secret. A verified email on two issuers can correspond to different user IDs. Run a gateway with a ledger dedicated to this issuer until an explicit account migration is performed.

On a new D1 database apply the existing control-plane migrations 0001, 0003, 0011 and 0022 in order. Configure the canonical HTTPS Worker origin, verified email sender and D1 binding in wrangler.json. Set BETTER_AUTH_SECRET with Wrangler secrets. Keep the signing secret stable across deployments. Set STARTUPBOT_PILOT_ACCOUNT_ORIGIN on the gateway to this issuer.

Apply migration 0022 before upgrading an existing issuer. Proofs only authorize a liveness check. Signing out invalidates legacy session proofs. With explicit consent, account schedules continue after ordinary sign-out for up to 31 days. Explicit session revocation withdraws the corresponding grants. The gateway must still verify the proof, remaining runs, consent and wallet budget before each dispatch.

## Desktop email sign-in and Chat without a computer

Set `STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN` for desktop builds to the exact HTTPS issuer configured as `STARTUPBOT_PILOT_ACCOUNT_ORIGIN` on the standalone gateway. For local desktop development use `STARTUPBOT_PILOT_ACCOUNT_ORIGIN`. The mobile client connects to its gateway, which uses that issuer. Keep the public build variable unset until the issuer accepts customers. Do not use the mobile chat URL or the Inbox URL as an issuer.

Shared sign-in uses a separate cookie partition per issuer. Desktop sign-out ends that session only. It does not transfer chat history, connect a computer, grant an AI plan or opt in to marketing. A legacy Inbox build uses `STARTUPBOT_INBOX_ORIGIN` separately. Setting both package origins fails the build to avoid ambiguous account ownership. No existing Inbox identity is migrated by email.
