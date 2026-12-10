# StartupBot mobile account service

This Worker uses the shared Better Auth email OTP implementation and session-bound schedule proofs. It has a separate Cloudflare D1 database and signing secret. A verified email on two issuers can correspond to different user IDs. Run a gateway with a ledger dedicated to this issuer until an explicit account migration is performed.

On a new D1 database apply the existing control-plane migrations 0001, 0003 and 0011 in order. Configure the canonical HTTPS Worker origin, verified email sender and D1 binding in wrangler.json. Set BETTER_AUTH_SECRET with Wrangler secrets. Keep the signing secret stable across deployments. Set STARTUPBOT_PILOT_ACCOUNT_ORIGIN on the gateway to this issuer.

The schedule proof authorizes only a session-liveness check. Each scheduled dispatch must still check session validity, remaining runs, consent and wallet budget through the gateway. Signing out of the issuing session invalidates its proof.
