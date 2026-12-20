# Phone HTTPS preview

Isolated transport experiment for one disposable host and one phone. No deployment, default public route,
production menu entry or customer data. Do not use a real user profile. This directory is separate from
the managed control plane and does not contact it.

## What it tests

A trusted operator supplies an exact HTTPS origin and a private random 32-byte connector secret.
An authorized desktop connects out over WSS. A single Cloudflare Durable Object forwards a small set
of requests from the native HTTPS phone protocol, including the live event feed, to that connection.
The connector sends them to the current sidecar's private socket. It never forwards to a TCP port.
The worker has no disk-backed message queue. It only serves a short test window and does not retry writes.
Disconnecting ends pending streams. Offline requests fail. This does not use Tailscale or a public LAN port.

The relay terminates TLS and can see contents and bearer credentials. It is a trusted intermediary.
Use fake data only. No claim of end-to-end encryption. iOS 1.0.1 (19) rejects the new encrypted relay
descriptor. The desktop should use an HTTPS-only invitation with that phone. Neither an ordinary app
account nor a QR for local Wi-Fi provides an Internet route by itself.

The connector checks the high-entropy QR locally and then accepts the single resulting device token.
The sidecar separately authenticates requests and enforces revocation. Code entry, other devices, token
replacement, provider writes, management, computer control and arbitrary destinations are excluded.
Messages can still trigger agent actions. Run only with synthetic data, no tools and a capped test provider.
One-time pairing takes precedence over retry. A lost pairing reply requires revocation and a fresh preview.

## Local test

Use Node 24 or later, OpenSSL 3 or later and the repository's locked dependencies including Wrangler in
cloudflare/control-plane. Run in this directory on a Unix development host. The following certificate is
only trusted by the test process. The fixed sample connector value is solely for this loopback test.
Never put the dev server or inspector on a tunnel.

```sh
umask 077
testdir=$(mktemp -d)
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -noenc -days 1 \
  -subj /CN=localhost -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
  -keyout "$testdir/key.pem" -out "$testdir/cert.pem"
WRANGLER_SEND_METRICS=false ../control-plane/node_modules/.bin/wrangler dev --local \
  --local-protocol https --ip 127.0.0.1 --port 18492 --inspector-port 19492 \
  --https-key-path "$testdir/key.pem" --https-cert-path "$testdir/cert.pem" \
  --var PUBLIC_ORIGIN:https://127.0.0.1:18492 \
  --var STOP_AT:$(node -p "Date.now()+1200000") \
  --var CONNECTOR_KEY:$(node -p "'L'.repeat(43)") --persist-to "$testdir/state" &
runner=$!
# Once the local server reports ready
NODE_EXTRA_CA_CERTS="$testdir/cert.pem" node --test smoke.mjs
kill "$runner"
```

The smoke uses a real local Worker runtime, secure WebSocket and HTTP socket fixture. Tests cover an
offline host, bad host key, Origin, wrong device, duplicate claims, manual-code refusal, stream delivery
and loss of permission. A separate Mac integration used openPhonePreview from pairing.mjs with the signed
arm64 host and its isolated sidecar. It paired, read existing history, received task changes, streamed a
real capped provider answer, denied the revoked token and closed the stream. No Internet-deployed Worker
or physical cellular client is covered.

For a host fixture supply the current companionOriginTarget, the actual owner policy and host generation
in stillAllowed, a start time plus at most 30 minutes in stopAt, and the same epoch-millisecond deadline
in STOP_AT. Pass openPairing as a host-only callback that opens a fresh window with both grants false.
cancelPairing must close only the expected token. Render the returned link in memory as a QR without
logging or persisting it. Stop the connector, revoke the test device and close the isolated host when done.

## Disposable iPhone workspace test over HTTPS

This second test uses a temporary Cloudflare Quick Tunnel. It creates a public test address and
sends synthetic data through Cloudflare. Run only with permission for that network test, an isolated
iOS QA build from this branch and no personal data. Leave production credentials and workspaces out.
Use a Mac with the repository dependencies installed, then run from the repository root.

```sh
pnpm build:server && pnpm build:companion && node scripts/prepare-cloudflared.mjs --current
node --test cloudflare/phone-preview/tunnel.test.mjs
pnpm exec electron scripts/smoke-phone-relay-auth.cjs --disposable-https-preview
```

1. Leave the Mac online. Turn Wi-Fi and Tailscale off on the iPhone. Open Connect computer and
   scan the test QR before it expires. The timer starts at invitation creation. Rerun for a fresh invite.
2. Find Studio Atlas, Orbit, Aster and Live sprint. Open Atlas research under Orbit. Check for
   Desktop note, send one synthetic message, and verify Desktop response arrives without refreshing.
3. Move between Wi-Fi and cellular, reopen the app and verify history. Close the Mac test window.
   The preview stops after 15 minutes at most. Remove the test connection from the phone when done.
   Stopping the tunnel first can show Offline. To check an in-session revocation, revoke from the
   isolated sidecar while the tunnel is still up and verify the phone returns to pairing after relaunch.

Quick Tunnels do not stream SSE. The iPhone advertises batch support on HTTPS event requests.
For these tests the bridge reads the private stream and returns at most 48 frames or 8 MiB,
waiting up to 12 seconds when idle. The cursor follows the last event delivered in a partial replay.
Existing SSE hosts keep streaming. The gateway serves one phone and never retries a write.
The test covers chat, recent task pages and read receipts. No screen, browser control, provider
configuration, attachments, admin access or real inference is included. The fixture is disposable
and has no stable reconnect address. Never distribute this URL or use it as a customer endpoint.

For a durable operator-owned address, see [self-hosted HTTPS and phone pairing](../../docs/self-hosting.md#using-it-from-your-phone).
That runs a separate server workspace. It does not publish a local desktop or merge standalone mobile data.

## Before any public trial

Require approval for a dedicated test account, route and cost limits. Provision CONNECTOR_KEY as an
independent secret, never a provider credential. Use a dedicated PUBLIC_ORIGIN with caching and request
logging disabled. Verify public certificate trust, request limits, denial-of-service controls, account
usage and teardown. Test an actual phone with Wi-Fi off and transitions during streaming. Revoke test
devices and delete the test deployment and its binding. The preview is single-host. It lacks production
identity, tenant separation, metering, automatic reconnection, key rotation, compatible native
end-to-end encryption and operational safeguards. Do not ship or market this preview.

[Workers pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and
[Quick Tunnel restrictions](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)
explain the capacity and streaming constraints.
