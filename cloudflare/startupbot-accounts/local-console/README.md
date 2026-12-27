# Referral console for the operator Mac

Open the personal report on [app.startupbot.ai](https://app.startupbot.ai/referrals).
Staff operations and the organization API run only in a short-lived process on
the operator Mac. The public account Worker does not route them. Never forward
the port, publish a tunnel, add a dev server or bind to a network address.

## Setup

Use a trusted checkout with the locked root and control-plane dependencies,
Node 24, Swift and the authorized Cloudflare profile `startupbot-site`.
Use the operator's macOS login with FileVault and screen locking. A person
who controls this login or the Cloudflare profile can access the underlying
database independently of this application. Never share the macOS login or
Cloudflare credentials with staff. Staff roles alone grant no remote access.

1. Apply account migration 0032. Verify the intended Owner's identity, exact
   corporate email and immutable issuer ID independently. Require the account
   owner to enroll an authenticator and store recovery codes privately.
2. Follow the issuer's mandatory MFA procedure. This revokes prior sessions and
   trusted browsers. Confirm the policy before setting the local pin.
3. In `~/Library/Application Support/StartupBot/Referral Console` (mode 0700),
   store only the verified user ID in `owner-id` (mode 0600). Do not store a
   mailbox, a password or the issuer secret. Missing configuration blocks startup.
4. For paid reports, create `billing.json` (mode 0600) in that directory with
   fields `origin` and `key` for the trusted billing reporter. Only a StartupBot
   HTTPS subdomain is accepted. Without a reporter, plan and commission data
   are unavailable. Do not put secrets in command arguments or the repository.

## Start

Run `node cloudflare/startupbot-accounts/local-console/start.mjs` on that Mac.
Approve the system authentication prompt. The application reads the installation's
Cloudflare login through Wrangler in memory and uses the [D1 query API](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/query/)
for prepared queries and atomic batches. The public Worker receives no console
configuration. No inbound Cloudflare service or preview URL is created.

The browser opens automatically on a random port at `127.0.0.1`. Launch proof
expires in one minute and can be exchanged only once. Do not save or forward
the launch URL. The browser removes the fragment and keeps a replacement
credential in memory. Sign in with the corporate account and a six-digit
authenticator code. The local process sends credentials only to the configured
StartupBot issuer and keeps its session cookie outside the browser. Use the
ordinary account page for recovery. The local page cannot enroll an account.

Close the dashboard to revoke the issuer session and stop the server.
Inactivity closes the view after three minutes. The ten-minute absolute
session limit still applies when active. A refreshed page needs a new
launch. Reopening an existing browser tab cannot restore access.

The organization reporting endpoint works only on the displayed loopback
origin while a person with API permission has an active session. Keys with
no expiration remain revocable and do not keep the server running. The
separate machine secret in `console-key` guards the key fingerprints. Never
reuse the issuer secret or copy the machine secret to another device.

## Incident response

Review `access.jsonl` locally for repeated denials, rate limiting and unsuccessful
revocations. Entries include time, operation and status. Search text, message
contents, credentials, company addresses and customer identifiers stay out
of this log. Keep it private. For unconfirmed sign-out, revoke the session
from the account security page. After a lost device, revoke the Mac's
Cloudflare access and account sessions immediately. From a trusted recovery
environment revoke the organization key, remove affected grants and rotate
any billing credential present on that device. Reverify the Owner ID before
enrolling a replacement. Removing a grant or changing the pinned account
does not invalidate credentials outside this application.
