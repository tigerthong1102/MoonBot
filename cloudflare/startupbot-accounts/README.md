# StartupBot mobile account service

This Worker uses Better Auth sessions with a standalone email, password and passkey service and revocable schedule proofs. It has a separate Cloudflare D1 database and signing secret. A verified email on two issuers can correspond to different user IDs. Run a gateway with a ledger dedicated to this issuer until an explicit account migration is performed.

On a new D1 database apply the existing control-plane migrations 0001, 0003, 0011 and 0022 in order, then the standalone migrations in this directory. Configure the canonical HTTPS Worker origin, verified email sender and D1 binding in wrangler.json. Set BETTER_AUTH_SECRET with Wrangler secrets. Keep the signing secret stable across deployments. Set STARTUPBOT_PILOT_ACCOUNT_ORIGIN on the gateway to this issuer.

Apply migration 0022 before upgrading an existing issuer. Proofs only authorize a liveness check. Signing out invalidates legacy session proofs. With explicit consent, account schedules continue after ordinary sign-out for up to 31 days. Explicit session revocation withdraws the corresponding grants. The gateway must still verify the proof, remaining runs, consent and wallet budget before each dispatch.

## Desktop email sign-in and Chat without a computer

Set `STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN` for desktop builds to the exact HTTPS issuer configured as `STARTUPBOT_PILOT_ACCOUNT_ORIGIN` on the standalone gateway. For local desktop development use `STARTUPBOT_PILOT_ACCOUNT_ORIGIN`. The mobile client connects to its gateway, which uses that issuer. Keep the public build variable unset until the issuer accepts customers. Do not use the mobile chat URL or the Inbox URL as an issuer.

When a desktop package specifies the pinned StartupBot mobile gateway but omits the account issuer, packaging uses the same pinned issuer as native sign-in. The gateway cannot supply a replacement login hostname. Custom gateways still require explicit issuer configuration for shared sign-in. The packaging check verifies the account, chat and legacy Inbox origins in the finished application.

Shared sign-in uses a separate cookie partition per issuer. Desktop sign-out ends that session only. It does not transfer chat history, connect a computer, grant an AI plan or opt in to marketing. A legacy Inbox build uses `STARTUPBOT_INBOX_ORIGIN` separately. Setting both package origins fails the build to avoid ambiguous account ownership. No existing Inbox identity is migrated by email.

## Account appearance rollout

Apply `0034_account_appearance.sql` once on the standalone issuer database
before enabling synced Home and Ken presets. Check the live migration history
first. Numbers 0032 and 0033 belong to the referral rollout. Preserve both
referral tables and existing session data. An application rollback can leave
the new, additive table in place.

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
- Opening Authenticator during a fresh browser session prepares a QR for an account without a second factor. The image is made inside the account Worker and returned with the manual key in the no-store response. Keep both out of telemetry, logs and screenshots. The image download is local and optional. Before entering a code, a user on the same phone can copy the manual setup key directly into an authenticator. If the browser denies clipboard access, the page reveals the key for manual selection. Recovery codes have a separate copy action after activation. No copy action checks the storage acknowledgment. Store the image or key as a secret. A new QR starts unchecked. The web UI and confirmation endpoint require explicit acknowledgment of safe storage, the account password and a valid six-digit code in the original session. The new session receives recovery codes only after activation. Native clients retain the password-first endpoints. A pending browser QR cannot be activated by those endpoints.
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
The issuer serves a credential-free background check at `GET /account/mobile-check`
for desktop, Android and iOS and at `GET /account/web-check` for the web app.
Use the [Invisible widget mode](https://developers.cloudflare.com/turnstile/concepts/widget/)
on the issuer hostname. Before enabling it, include the
[Turnstile Privacy Addendum](https://www.cloudflare.com/turnstile-privacy-policy/)
in the published privacy policy. Set `TURNSTILE_SITE_KEY` for the issuer hostname
and store the matching `TURNSTILE_SECRET` as a Worker secret.

Switch the widget on the issuer before shipping the new clients. The appearance
option alone cannot switch a Managed widget to Invisible. Test the issuer and
each client with both email and password before rollout. An interactive request,
unavailable service or script error must end the attempt without sending login data.
A caller may retry explicitly with a new proof. Keep server-side Siteverify,
hostname and action checks, rate limits, device approval and MFA active.
If a platform cannot get a proof, hold rollout and restore the previous compatible
client and issuer together. Never authorize an unverified request.
Missing or partial configuration blocks native code requests and password
sign-in with HTTP 503. Confirmation of an issued code needs no second widget.
It never receives credentials through WebKit. The app posts the background proof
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
a friend to try StartupBot. Authenticated invitations use the Messages email
template, logo and product copy. The action, platform links, plain-text links and
locally generated QR all open the same attributed signup via app.startupbot.ai.
The opt-out link stays separate. A link preview creates no account, team membership, room invitation,
plan or marketing subscription. The subject identifies the sender by their
verified email address because anyone can choose a profile name at signup.
Replies go to that address. Invite actions require a verified shared account.
Signed-out users can open the account page to sign in. If a code lookup fails,
the dialog offers a retry and cannot share an untracked download link or mail draft.

All clients use the same offline invitation catalog in
`shared/friend-invites/invitations.json`. After editing this file, copy it to
`android/app/src/main/assets/invitations.json`. The shared tests compare
the two files byte for byte. Invitations default to the current app language. The globe
lets the sender change the language of the email and opt-out page for this
invitation. The app language and public URL stay the same.
All 69 editions show the complete personal URL and emphasize the code.
Copy link puts only that URL on the clipboard. The system share sheet on
iOS, Android and supporting browsers lets the sender choose a destination,
including messaging apps. StartupBot does not receive contact lists, phone
numbers or the destination. The referral report stays on the account page.

Apply standalone migrations 0028, 0029 and 0030 in order after 0027 before enabling the account Worker.
Keep the issuer and signing secret stable. Confirm the configured sender can
send to the intended recipients, accept replies at the verified user's address
via Reply-To, and leave enough provider capacity for authentication email.
Deploy the browser short link and legacy /invite/ redirects first, then the account service, billing,
mobile gateway and clients. Verify the old issuer handles unknown fragments as
a regular account page during the transition. The proxy and gateway forward the authenticated account to the
same issuer. The mobile client checks the active account before sending.
Configure three independent random secrets of at least 32 characters per environment.
Share STARTUPBOT_REFERRAL_SERVICE_KEY only between the account Worker and Billing.
Share STARTUPBOT_INVITE_GATEWAY_KEY only between the Worker and mobile gateway.
Share STARTUPBOT_FRIEND_REPORT_KEY only between the Worker and Billing.
Keep all three out of browser and app builds, logs and metrics. The gateway uses a keyed
digest of the client IP. With a reverse proxy, set promotionProxy to 127.0.0.1
and have that loopback proxy overwrite X-Real-IP with the actual client address.
Without a valid gateway secret the Worker limits the connecting IP, which could
be shared by all phones. Test independent client buckets before rollout.

Rolling back the clients first preserves the opt-out links. Retain the stop
endpoint and the suppression table for previously delivered mail.

The Worker accepts one address per request. The initial limits are five
attempts per verified sender per 24 hours, 20 per IP per hour, one per
recipient per 24 hours. These use separate keyed buckets from login mail.
The provider ceiling is 50 invitation dispatches per 24-hour window.
The first 30 are shared. The last 20 are reserved for distinct verified accounts
that have yet to dispatch in that window. The provider and sender reservations
are atomic. Opted-out recipients consume abuse limits but no delivery capacity.
A provider timeout retains the reservation. A 202 acknowledges the request
without revealing suppression, remaining capacity or delivery. Monitor
`friend_invite_capacity_reached` before expanding enrollment. A copied
referral link remains usable when email is at capacity. The stop page requires an explicit form submission and stores a
keyed digest of the recipient address. It affects only invitations sent by
this service.

Run `node --experimental-strip-types scripts/smoke-friend-invites.mjs` from
the repository root with the pinned dependencies and OpenSSL installed.
The smoke uses disposable D1 data, two email-code signups, the desktop
account client, a loopback SMTP server with STARTTLS, MIME parsing, replies
in both directions, a masked acceptance receipt, private reporting, purchase and refund checks. It never delivers external mail.
Only the production issuer exposes share codes for the app.startupbot.ai redirect.
Other issuers link directly to their own signup page in email and disable public
link lookup. On staging use two controlled mailboxes to check provider acceptance,
placement, replies and opt-out separately before enabling public delivery.

### Edit invitation text

Apply `0035_referral_copy.sql` to the standalone issuer database before deploying
the accounts Worker. The owner can then open `/admin/ref`, select a language
and expand **Invitation text**. Choose a field and edit the text. Check the
sample and select **Publish** to change that field for that language. **Previous
version** and **Restore default** load drafts. Select **Publish** to apply them.
Switching pages or languages discards unpublished edits.

The invitation title on signed-in clients updates on the next profile load.
Older clients use the bundled title until upgraded. The personal dashboard
updates on reload. New messages and share cards use the current wording.
Updates preserve the sender, masked friend and amount placeholders. The service
generates links, QR codes and commission amounts. The editor cannot change
those values, opt-out controls, access permissions or payment rules.
A stale revision is rejected. Reopen the section to fetch the current copy.

### Referral dashboard

Open **My referrals** from the web profile menu or the account page.
The account page requires its own authenticated browser session. No login token or account
identifier travels in dashboard links. The dashboard can also send a single invitation from the verified user's own report.
Entering a referral code shows a notice about sharing the masked address and current plan.
The app locale selects the inviter’s report and receipt language independently
of the language selected for a friend. The account page supports the same 69
editions for this report. Direct signup accepts an optional invitation code.
Following a referral link opens signup with a read-only code. Reloading or
switching between signup and sign-in retains that invitation for the current
session (30 minutes in this tab). Successful login clears it. Browser and
native OTP registration bind the chosen code to the challenge. Changing or
omitting a bound code cannot complete a new registration. Existing accounts
cannot be credited again. A link visit alone never creates a referral.

Web sign-in from app.startupbot.ai uses a dedicated account window. Only the
originating app window receives its reply port, and the user confirms the
matching email before the app can complete sign-in. The account page never
accepts a device grant from the web sign-in URL. Desktop device sign-in still
requires the original device confirmation.

### Referral access and automation

The private dashboard at `/referrals` on the app domain defaults to English.
The app passes a supported language using `?lang=`. Public invitation codes
stay on their own short paths. Reading a personal report requires an active
session for the same verified account. The public visit action returns no report.

Apply 0032 and 0033 in order after 0031 and before deploying the account
Worker. The account Worker exports a separate service binding named
`ReferralPortal`. Deploy it before the web app that consumes it. The
public issuer always serves a personal report, including for the Owner.

An existing app login takes precedence. If a browser has only a verified
account login, the app checks it by a first-party round trip. The return
destination is fixed to `https://app.startupbot.ai/referrals`. The issuer
binds each single-use ticket to a tab verifier and expires it in 60 seconds.
The private binding exchanges it for a referrals-only HttpOnly cookie lasting
up to 180 days, capped by the parent session expiry. Every read and write rechecks the parent login. No device
grant, workspace login or staff unlock is issued. Signing out from this
linked view revokes the parent login. Explicit logout also blocks silent
reconnection on that browser until the next app login or 30 days.

The staff gateway at `/admin/ref` (also reachable from older `/admin/referrals` bookmarks) requires a verified StartupBot web
session for a registered staff account. Authorized staff see Referral overview in their account menu.
The browser links the issuer session to the app and checks that any active workspace belongs to the same account. Other visitors receive 404. Browser navigations show
only public sign-in and personal links, with no staff metadata. Pin
the Owner by verified immutable issuer ID in the private account Worker
secret `STARTUPBOT_REFERRAL_ADMIN_ID` only after confirming the exact
company address, enrolled authenticator and mandatory MFA policy. The
gateway denies all staff access while the pin is missing. Revoke grants
and keys before transferring ownership.

Every privileged request checks the browser login, verified company email,
mandatory MFA, current Owner and the exact role grant. At staff password sign-in,
enter the eight-digit email code and current six-digit authenticator code on one screen
within two minutes. A freshly verified issuer session may bind one tab within two
minutes without another code. Other sessions request both codes together before access.
The personal dashboard at `/referrals` shows only the current user’s own masked report, including for staff. An explicit overview navigation returns to `/admin/ref` after staff sign-in. The navigation hint grants no permissions.
The short-lived tab credential expires
after three idle minutes or ten minutes total. Signing out or revoking
access invalidates it. Background reads and reloads cannot extend it.
Reloading or navigating in the same tab rotates the proof using the tab handle
and a sealed HttpOnly cookie, bound to the same browser and member. An explicit
exit closes the grant. The invitation card and the results card both encode
the signed-in member’s own invitation link. Only the results card includes earnings.
The headline in `referral-titles.json` is an exact projection of `brand.slogan` from
`src/locales` and `src/locales/browser`. The account suite compares all 69 entries.

Open **All referrals → Team access**. The Owner and Admins with team access
can add Admins and Moderators. Only the Owner can remove an Admin.
The Owner cannot be removed through this interface. The recipient must already have verified
their corporate account and enrolled an authenticator. Enforcing the
policy clears prior sessions and remembered browser trust. Removing a
role leaves MFA protection in place. To change roles remove the previous
grant first. Moderators see organization totals only.

The Owner starts with all eight Admin permissions selected. Clear any
unneeded permissions before granting access. Delegated administrators
can grant only a subset of their own permissions, including team access.
The service validates each grant and each report request. Totals are
required for the country breakdown and the aggregate API. Directory
access is required for full emails and account details. Without email
permission, the directory masks addresses and only searches codes.
Commission access is independent of seeing a referred account's plan.

The Owner and fully privileged Admins
can search by code or full referrer email and see the verified signup ranking.
Ties keep the same rank. Searching does not change ranks or country totals.
Commission leaders show the full referrer email and code to these roles.
Members see only a rotating four-character alias and cannot search.
Individual referred buyers remain masked in each per-code report.

**Organization API** provides one read-only credential for an automated
consumer such as a reporting agent. There is no personal API. The Owner and
Admins with API permission can manage this shared key. The key is shown once. Store it in the agent's
secret manager. Set a separate randomly generated gateway secret of at least
32 bytes in `STARTUPBOT_REFERRAL_AGENT_GATE` on the issuer and in the agent's
secret manager. Without both credentials the machine endpoint denies access.
Never put credentials in browser storage, prompts, URLs or logs.
It expires after 30 days unless the creator selects **No expiration**.
Revoke it before issuing a replacement. Revocation takes effect on the
next request. An Admin-issued key is also revoked when that Admin loses
access, including a key without an expiration date. Owner-issued keys
survive changes in team membership. Removing the Owner's mandatory MFA
policy invalidates all grants and the key.

```http
GET /admin/referrals/summary HTTP/1.1
Host: app.startupbot.ai
X-Agent-Gate: <GATE_TOKEN>
Authorization: Bearer <API_KEY>
```

Successful responses are JSON with `scope` equal to `aggregate`, an ISO UTC
`asOf` timestamp, and integer lifetime `totals.visits`, `totals.joins` and
`totals.mail`. Joins count verified registrations. Mail counts provider
acceptance, not inbox placement. The endpoint exposes no user identifiers,
email addresses, referral codes, payment details or write operations.
Send no query string, Origin or cookies. Stop on 401 and wait at least
one minute on 429. The limit is 12 authorized reads per minute.

The Owner and Admins with country access see the overall distribution of verified referred signups
by country. The issuer records the region supplied by Cloudflare at signup.
This approximates the network location, which can differ from residence.
Missing and pre-migration regions are grouped as Unknown. No raw IP address,
client-provided country or individual location is included in the report.

The directory shows accepted mail, link visits and verified signups by code.
Select a code for active plan counts and the commission status of each join.
The referrer earns 10% on each eligible AI plan payment by a verified friend, including each
paid renewal. A reversal affects its own payment. The per-person figure
is cumulative. Signup anomalies do not delay earned commissions. The report shows the ledger amount in USD and the first withdrawal minimum. Withdrawals remain disabled until 2FA and KYC/AML checks can be enforced.

The signed-in dashboard requests the top ten by lifetime earned commission
every 30 seconds while visible. Billing caches the aggregate for up to 15
seconds. Only rank, a monthly pseudonym, the viewer's own marker and a
localized total leave the Worker. Identical totals share a rank. Free plans
and recoveries do not count. Never seed or simulate changes in production.

Card previews are opt-in and bind a fresh amount and QR to the signed-in
account. The generic QR card has no financial data. A results card shows the
cumulative amount, not the balance. The browser draws the card locally.
No third-party QR service, tracking pixel or screenshot of the account is used.

The account page records a foreground invitation landing only on an explicit
referral fragment, with a rate limit and browser tracking opt-outs. A restored
form or a redirect alone records no visit. These are approximate landing counts,
not unique users. They never affect eligibility. No external analytics receive
the code or the visit. The signup snapshot retains at most two trailing ASCII
characters of a sufficiently long mailbox name, omits plus tags and includes
the domain. The dashboard and receipts use this masked value. Account deletion
removes the corresponding membership row.

A new verified join is the only notification trigger. A conditional write
claims it before sending. The daily job handles unclaimed recent entries
without replaying an uncertain send. The inviter can disable future notices
on the dashboard. Check counts by notice status when diagnosing delivery.
Provider acceptance does not guarantee placement in the inbox.

Set STARTUPBOT_FRIEND_REPORT_ORIGIN on the account Worker to the configured
HTTPS billing subdomain of startupbot.ai, with no path. Use a separate origin
and keys for staging. The Worker asks the private billing endpoint for public
member codes selected from its own database in groups of 20. Missing, invalid
or timed-out responses leave the plan and commission unavailable. Before
rollout test Free, active Plus and Ultra, refunds, expired subscriptions and
cross-account access with controlled accounts. Revoke the report key to
disable commercial data while retaining tracking and access to invite links.

### Referral attribution and private reporting

Migration 0029 gives every existing and new account one ten-character code.
The issuer chooses uppercase letters and digits, omitting I, O, 0 and 1.
It tries up to eight candidates against the full unique index, including retired
codes, inside the account transaction. Exhaustion aborts the write. Deleting
an account retires its code permanently. Authenticated clients only receive
their verified sender address and public code from POST /v1/friend-referral.
All 69 editions share the same https://app.startupbot.ai/{code} URL. The
recipient's browser supplies the language. The sender's selection applies to
email. Legacy /invite/{24-hex-code}/{language} paths stay valid. The web
Worker redirects only to the account issuer, with the optional code in the
fragment. The read-only code survives reloads for up to 30 minutes in the signup tab.
Signing in clears the invitation. Only direct signup offers an editable field.
The issuer binds the code to that OTP and conditionally attributes the new
user in the same batch that spends the OTP and creates the verified account.

Count one join per new account with a confirmed matching code. Existing
logins, an unrelated signup, a changed code, an email alone, a share, a bot
preview and a download alone do not count. A forwarded link credits the
owner of that code. A matched email means this owner sent an accepted email
to that mailbox in the previous 30 days. It cannot prove which link was used.
The system has no access to chat-app recipients or read receipts.

The fourth join from a network or eleventh for a code within an hour is
flagged for review, without blocking new users on a shared network. Normalize
Gmail dots, plus tags and the googlemail.com alias. A mailbox claim survives
account deletion for 180 days to deter re-enrollment. The daily cleanup drops
network digests older than a day, mail recipient digests older than 30 days
and expired claims. Keep the account secret stable. These keyed digests
depend on it. Review the retention windows before production activation.

Run these read-only queries on the private account D1. Keep account IDs and
referral codes out of analytics, public reports and support screenshots.

```sql
SELECT c.owner AS inviter, j.buyer, j.joined, j.matchedMail, j.review
FROM sb_friend_joins j JOIN sb_friend_codes c ON c.code = j.code
WHERE c.owner IS NOT NULL ORDER BY j.joined DESC LIMIT 100;

SELECT c.owner AS inviter, c.code,
  (SELECT count(*) FROM sb_friend_mail m WHERE m.code=c.code) AS acceptedMail,
  (SELECT count(*) FROM sb_friend_joins j WHERE j.code=c.code) AS verifiedJoins
FROM sb_friend_codes c WHERE c.owner IS NOT NULL AND
  (EXISTS (SELECT 1 FROM sb_friend_mail m WHERE m.code=c.code)
   OR EXISTS (SELECT 1 FROM sb_friend_joins j WHERE j.code=c.code))
ORDER BY verifiedJoins DESC LIMIT 100;
```

Reconcile the public code and buyer ID with the commercial ledger as described
in apps/ai-pilot/commercial/DODO.md. A user's financial statement never lists
other users' email addresses.
