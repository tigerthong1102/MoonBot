# StartupBot mobile account service

This Worker uses Better Auth sessions with a standalone email, password and passkey service and revocable schedule proofs. It has a separate Cloudflare D1 database and signing secret. A verified email on two issuers can correspond to different user IDs. Run a gateway with a ledger dedicated to this issuer until an explicit account migration is performed.

On a new D1 database apply the existing control-plane migrations 0001, 0003, 0011 and 0022 in order, then the standalone migrations in this directory. Configure the canonical HTTPS Worker origin, verified email sender and D1 binding in wrangler.json. Set BETTER_AUTH_SECRET with Wrangler secrets. Keep the signing secret stable across deployments. Set STARTUPBOT_PILOT_ACCOUNT_ORIGIN on the gateway to this issuer.

Apply migration 0022 before upgrading an existing issuer. Proofs only authorize a liveness check. Signing out invalidates legacy session proofs. With explicit consent, account schedules continue after ordinary sign-out for up to 31 days. Explicit session revocation withdraws the corresponding grants. The gateway must still verify the proof, remaining runs, consent and wallet budget before each dispatch.

## Desktop email sign-in and Chat without a computer

Set `STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN` for desktop builds to the exact HTTPS issuer configured as `STARTUPBOT_PILOT_ACCOUNT_ORIGIN` on the standalone gateway. For local desktop development use `STARTUPBOT_PILOT_ACCOUNT_ORIGIN`. The mobile client connects to its gateway, which uses that issuer. Keep the public build variable unset until the issuer accepts customers. Do not use the mobile chat URL or the Inbox URL as an issuer.

Shared sign-in uses a separate cookie partition per issuer. Desktop sign-out ends that session only. It does not transfer chat history, connect a computer, grant an AI plan or opt in to marketing. A legacy Inbox build uses `STARTUPBOT_INBOX_ORIGIN` separately. Setting both package origins fails the build to avoid ambiguous account ownership. No existing Inbox identity is migrated by email.

## Account security rollout

Use one stable HTTPS issuer for desktop, gateway and phone. The exact hostname is the WebAuthn relying party ID. Changing hostnames after enrollment requires users to register new passkeys. Native iOS and Android clients pin the exact production Worker origin. For a staging build, update the pinned issuer in both CompanionCore clients and their local tests. Electron uses the packaged issuer or the production default. Never accept a replacement login hostname from a gateway response. The hosted page at `/account` is the security center. It works in a system browser, including on a standalone phone.

1. Deploy to an isolated staging issuer with a fresh signing secret, test D1 and a test mailbox. Use the same migration order as production. For an existing standalone database, confirm 0022 is installed, back up the database and apply **only** `migrations/0023_account_security.sql` followed by `migrations/0024_account_devices.sql` once. Do not apply these two migrations to the shared control plane. Preserve the production issuer, account IDs and signing secret.
2. Keep the gateway, UI and issuer versions compatible. Before requiring a password for all new accounts, distribute clients that support protected sign-in. The checked-in standalone configuration sets `STARTUPBOT_REQUIRE_PASSWORD=on`. Legacy OTP clients can request codes only for existing unenrolled accounts. Upgrade those clients before setting a password. After enrollment, full browser sessions require a passkey or password. Native delegated sessions follow the separate policy below. Old OTP-only builds cannot sign in as that user. Previously issued OTPs may need to be requested again.
3. `STARTUPBOT_PWNED_PASSWORDS=on` checks new passwords with the Pwned Passwords range API. Only the first five SHA-1 hex characters leave the Worker. The local check compares the remaining digest with a padded response. If unavailable, password creation and changes fail closed. Existing logins continue to work. Password storage uses Better Auth scrypt. Verify production-equivalent CPU usage before rollout. Do not weaken hashing to fit the Workers Free CPU budget. Verify outbound mail eligibility and the actual account quota before enabling public signup.
4. The account page uses no human verification widget. Password, email code, second factor, passkey and device approval checks still apply. Email delivery is limited to one request per address per minute and three per 15 minutes. Signup and password recovery each allow 30 requests per source IP per hour, including requests without browser headers. Signup also has a deployment-wide D1 limit of 30 requests per minute and 300 per hour. All admitted requests count equally, even when no mail is sent. A full window returns HTTP 429 regardless of whether the address is registered. Recovery only sends to existing accounts and uses source and recipient limits so unrelated addresses cannot exhaust a shared recovery pool. Password-authenticated second factors have separate capacity. Browser routes ignore widget bindings. Native email code requests share the browser signup limits per source, per recipient and across the deployment.
5. Register a passkey and an authenticator on staging, save the one-use recovery codes offline, and test recovery and session revocation from a second browser. Exercise desktop and phone separately. The authenticator uses the manual setup key. Never log passwords, codes, cookies, grant secrets or authenticator URIs.
6. To enforce second factors for a privileged identity, first enroll its authenticator and confirm recovery codes. Before granting privileges, insert its verified issuer user ID into `sb_require_mfa(userId)` using a bound parameter. The trigger rejects unenrolled accounts, clears existing sessions, schedule grants and browser trust, and blocks disabling TOTP. This policy grants no permissions. Local team roles belong to a different identity system. Do not map administrator identities by email. Remove the policy only after withdrawing privileges.
7. On rollback, preserve the security tables and use a version enforcing the same password and MFA checks. If such a version is unavailable, pause new logins. An older OTP-only Worker would bypass enrollment.

### Session and recovery boundaries

- A new browser needs the password and an email code unless TOTP is enabled. Trusted browser records expire after 30 days. A changed browser agent or three password failures within 15 minutes triggers additional verification. Removing trust affects the next login. Revoke the active session separately for immediate sign-out.
- Password login with TOTP enabled requires a fresh authenticator or recovery code. Reset requires email proof and the enrolled factor. Recovery revokes sessions and passkeys. A discoverable passkey with local user verification is an independent sign-in method.
- A client keeps a 256-bit secret outside the browser URL. An approved code is valid for ten minutes, bound to the expected account, and consumable once. Type the code from your own app in the browser. A delegated session cannot authorize another device or change authentication factors. Clients retrying a dropped poll response may send a random UUID v4 in `Idempotency-Key` on the first request and its retry. Keep it in memory and out of URLs and logs. For at most 30 seconds, the original key and poll secret together can recover the same live session. The original secret alone cannot recover a completed exchange. A retry on the same gateway process can recover the existing mobile session after a lost response. It must use the same client type and draft consent. The gateway checks the issuer again and refuses recovery after local revocation or pending logout. Route retries to the same process. After a restart, a client may need to approve again. The Worker limits polls to 120 per minute per connecting IP per Cloudflare location. Monitor aggregate traffic behind shared gateways before a general rollout.
- A normal sign-out can preserve explicitly approved automation. Revoking a session also withdraws its schedule grant. Password or factor rotation invalidates outstanding grants and remembered browsers. When changing authenticator settings or replacing recovery codes, use the newly issued session cookie or signed bearer and discard the old one.

### Local verification

Run `pnpm --dir cloudflare/control-plane types`, then `pnpm --dir cloudflare/control-plane exec tsc -p tsconfig.json` and `pnpm --dir cloudflare/control-plane exec vitest run test/standalone-devices.test.ts test/standalone-security.test.ts --maxWorkers=1`. Run `node --experimental-strip-types --test cloudflare/startupbot-accounts/web.test.ts` from the repository root. These checks use local credentials and simulated mail.

### Account deletion verification

Update the gateway together with the issuer when account deletion review is enabled. The gateway requests an eight-digit deletion code for the signed-in user. The issuer binds it to that session and a hash of the pending receipt for five minutes. Confirmation checks the original session again and never starts a new sign-in. The gateway still checks explicit confirmation, the account, pending usage, billing and local session before retiring gateway data. Issuer deletion and external review remain separate steps. Email alone cannot sign in or change factors through this flow. A legacy OTP-only gateway cannot complete this process after the issuer upgrade.

### Billing portal

Upgrade the commercial account server and its web assets before enabling the new issuer. The billing page starts approval on the configured HTTPS issuer. It displays a code and opens the account page in another tab. After approval, the buyer returns to the original tab and selects Sign in. Only the short-lived HttpOnly cookie carries the poll secret. Starting another approval replaces the pending one in that browser. Successful approval goes through the same verified buyer, invitation and ledger checks as the original sign-in. The billing cookie is separate from the companion session. A 404 from an older issuer's device start endpoint enables the original email form. Other failures do not switch login methods.

### Public mobile sign-in

On iOS and Android select **Sign up or sign in**. A new email address
requires proof by email. A returning user can use email proof or their existing
password. Both methods require an enrolled authenticator or recovery code when
enabled. The app asks separately about AI use. No plan, credit or computer
access is issued at signup.

The companion starts a ten-minute grant through its configured gateway.
The pinned issuer hosts an isolated Turnstile check at `GET /account/mobile-check`.
Configure the public `TURNSTILE_SITE_KEY` for the issuer hostname and store
`TURNSTILE_SECRET` as a Worker secret. Keep both bindings for native clients.
Missing or partial configuration blocks native code requests and password
sign-in with HTTP 503. Confirmation of an issued code needs no second widget.
It never receives credentials through WebKit. The app posts the human check
and device proof directly to the issuer at /api/auth/mobile/send-code or
/api/auth/mobile/password. The first route sends an eight-digit code bound
to the grant, account email and security revision. The app submits that proof
to /api/auth/mobile/confirm. Passwords, factors and grant secrets must never
be logged. Approval consumes proofs in the same transaction and the existing
poll endpoint exchanges the grant for a delegated session. These routes do
not return an account bearer or create browser trust.

This is a separate sign-in policy for delegated sessions. A password is an
alternative to email, not a second factor. Turn on two-step verification to
protect both paths. Consent, billing, full browser sign-in and fresh-session
requirements still apply. In **Settings → Account security**, the issuer
shows the current setup (1 email only, 2 password set, 3 two-step verification).
This describes enrollment, not an estimate of compromise probability. Adding
or rotating credentials requires fresh authentication and revokes older grants.

Deploy the issuer route before the mobile client. Check the live sender domain,
recipient mode and remaining daily quota in Cloudflare Email Sending before a
public rollout. Test a new address outside the legacy invitation list, a cold
app launch, password sign-in, MFA and revocation on each target. Verify the same
account on desktop via its device approval. Do not grant a plan as a side
effect of creating an account. Roll back the client first if needed and retain
the widget route while installed clients need it.

### Migrating previously invited native users

The signed-in device exchange uses the same
account origin as the app and never grants a plan. For older companion builds only,
the invitation-checking gateway can call the private service binding to the named
`LegacySignIn` entrypoint. Bind it only to the gateway that enforces invitation and
per-address limits. Do not expose it as a public route. It can request mail only
for a verified user without credentials. New users and users who enabled passwords
use the protected sign-in flow. Send a JSON email string to `POST https://legacy.internal/code`
and a JSON object with `email` and `otp` to `POST https://legacy.internal/verify`
through the same binding. Both endpoints are private. Legacy codes and send limits
are independent of public signup. Upgrade the gateway with the issuer, after
outstanding codes have expired.

Preserve the named entrypoint on issuer updates. Before routing a release, check
the gateway's issuer, start and poll endpoints, including a pending approval, a lost
response, and local logout. Check sign-in on an existing OTP-only account separately.
For account removal use the session-bound deletion endpoints, including after enrollment.

## Personal updates

Apply migration 0025 after 0024 before deploying this Worker. The daily job
expires topic counters and replaces the internal editorial briefing. See the
[rollout, privacy controls and verification plan](../../docs/personal-updates.md).

## Invite friends

The desktop and web profile menus and native mobile settings let users invite
a friend to try StartupBot. Each message links to a
public download page. It creates no account, team membership, room invitation,
plan or marketing subscription. The subject identifies the sender by their
verified email address because anyone can choose a profile name at signup. The user
sees the address that will appear in the email and receive replies. Without a shared account, the app
offers a draft for the user's mail client and a public link to copy. It never
opens a draft as a retry for a failed or uncertain service request.

All clients use the same offline invitation catalog in
`shared/friend-invites/invitations.json`. After editing this file, copy it to
`android/app/src/main/assets/invitations.json`. The shared tests compare
the two files byte for byte. Invitations default to the current app language. The globe
lets the sender change the recipient language for this invitation. It controls
the preview, public link, email, opt-out page and short share message. It does
not change the app language. The 69 editions follow the localization registry.
The suggested messengers are per-language shortcuts. Android shows compatible
installed targets. iOS and supported browsers let the user choose an app from
the system share sheet. For chat apps without direct web sharing, desktop
copies the public invitation for pasting and can open Zalo or Messenger.
SMS uses the phone's composer. No contact list, number or destination is
sent to the invitation service by these sharing actions.

Apply standalone migration 0028 after 0027 before enabling the account Worker.
Keep the issuer and signing secret stable. Confirm the configured sender can
send to the intended recipients, accept replies at the verified user's address
via Reply-To, and leave enough provider capacity for authentication email.
Deploy the account service before the browser proxy, the mobile gateway and
the clients. The proxy and gateway forward the authenticated account to the
same issuer. The mobile client checks the active account before sending.
Rolling back the clients first preserves the opt-out links. Retain the stop
endpoint and the suppression table for previously delivered mail.

The Worker accepts one address per request. The initial limits are five
attempts per verified sender per 24 hours, 20 per IP per hour, one per
recipient per 24 hours and 50 requests per deployment per 24 hours. These use
separate keyed buckets from login mail. A provider timeout retains the
reservation. A 202 acknowledges a request without identifying people who
opted out. The stop page requires an explicit form submission and stores a
keyed digest of the recipient address. It affects only invitations sent by
this service.

Run `node --experimental-strip-types scripts/smoke-friend-invites.mjs` from
the repository root with the pinned dependencies and OpenSSL installed.
The smoke uses disposable D1 data, two email-code signups, the desktop
account client, a loopback SMTP server with STARTTLS, MIME parsing, replies
in both directions and duplicate checks. It never delivers external mail.
On staging use two controlled mailboxes to check provider acceptance,
placement, replies and opt-out separately before enabling public delivery.
