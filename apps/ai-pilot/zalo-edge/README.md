# Zalo inside StartupBot

The Apps picker and the composer open the same store panel in the current
window. Use the signed-in StartupBot account. Do not start a second browser
session, give the customer a merchant URL or send a bot token through chat.
A user can paste a Bot API token, verify the returned bot and explicitly
approve the connection. When a shop has no prices yet, new clients request
automatic sales on the first approved catalog. Until then only the inbox
is active. Explicit inbox-only connections retain their original permissions. A bot token
and an OA grant have separate authorization flows.

## Returning buyers

Use only private events supplied by the official bot and still retained by
the shop. The [Bot API](https://bot.zapps.me/docs/apis/getUpdates/) describes
new updates. This integration does not import personal chats or fetch
pre-connection history. A short reply can complete an open price or booking
question without creating an order or confirming availability.

A greeting can suggest a basket delivered at least twice. “Như cũ” chooses
the most frequent recent basket. “Như lần trước” chooses the latest one.
Check every unit, price and remaining quantity in the current catalog. A
repeat creates at most a draft, without copying addresses, payment or notes.
It still needs the customer's new confirmation before dispatch.

Keep at most 12 completed baskets of up to 12 lines in a separate encrypted
record per shop and customer. The default deadline is the existing seven-day
permission. “Nhớ món 90 ngày” or “Remember my orders for 90 days” opts in to
a fixed 90-day preference window without extending chat access. “Quên món”,
“Forget my orders” or withdrawal deletes the preference. Disconnection
removes private records with the endpoint. The financial journal stays separate.

## Shared service

- Deploy tenants.mjs with wrangler.shops.json and a private 32-byte base64
  STORE_KEY. Preserve that key, the origin, the directory, and the SQLite
  objects on every update. Never generate a second key for an existing store.
  The public host accepts verified Zalo webhooks and health checks. Old
  landing URLs redirect to StartupBot. There are no public shop commands.
- The ZALO service binding in startupbot-accounts targets the ZaloAccounts
  entry point. The issuer verifies the session and passes the user ID and
  session ID. Only the former selects storage. The latter binds commands
  to the open panel. A login change requires a new identity request.
- Verify the issuer binding with two synthetic accounts before releasing
  the web and desktop clients. The web handler uses the existing web
  session. Electron uses the signed account partition on the local client.
  The Vite plugin packages the scripts, export workers and fonts locally.
  Native iOS and Android clients need their own qualified releases.
- A verified StartupBot owner can add official bots without a fixed bot count from
  Operations overview. Provider limits, storage and rate limits still apply.
  The original main slot stays intact. A global directory
  guards bot ownership. Each owner's object separates encrypted channels,
  message destinations, consent, outboxes, limits, order numbers and books by
  bot. Reports sum the owner's books, including disconnected accounts.
  A message to a personal Zalo contact does not grant a bot contact permission.
  Changing a bot must never replace a webhook managed by someone else.
- With BOT_ALLOW_PLAN=1 the confirmation screen offers the merchant's own
  Zalo plan. A confirmed plan has no extra daily cap. A merchant can choose a
  lower budget from 1 to 1,000 sends per rolling 24 hours. Existing approvals
  stay unchanged. Older clients without plan approval default to 12.
  Keep the per-shop pacing of two sends per second. Zalo still enforces its
  own plan. StartupBot does not purchase additional messages.

When rolling back, disable new enrollment first. Preserve webhook routing
and encrypted stores. Confirm an actual inbound receipt separately from a
successful health check. Never fall back to a public login form.

## Unanswered messages

After consent, an unanswered enquiry opens one encrypted conversation for
the customer. The assistant acknowledges it within the shop's send limit.
New enquiries and held orders stay on the owner's list across restarts.
A claim of payment never posts money to the ledger. An operator can take
a conversation, reply to the original customer or close it. A new message
can reopen it. Consent withdrawal or expiry removes it from the alert list.

The authenticated personal composer checks for work every 20 seconds.
When minimized, it checks roughly once per minute if the platform already
allows notifications. The system notice omits the customer, order details
and amounts. Browser throttling can delay delivery. No message goes to
a merchant's private Zalo account and no push is sent to a closed app.
Opening the notice rechecks the signed account and matching shop before
showing a conversation. New shops need an approved price list for sales.

## Single-merchant pilot

The original worker.mjs serves one merchant and one Bot API credential per deployment.
Customers can write to that bot on Zalo. Only authenticated operators can see
the inbox. Never hand this deployment's grants or Zalo token to another shop.
The commercial companion uses its account issuer, per-owner channel bindings
and a manual inbox. This worker cannot replace that issuer.

## Provisioning

Use a dedicated Cloudflare Worker with Node.js compatibility, a SQLite Durable
Object binding named MERCHANT and a migration creating the Merchant class.
Pin ORIGIN to the exact HTTPS origin, set a unique STORE_ID and provision a
random 32-byte base64 STORE_KEY as a Worker secret. Keep an access-controlled
backup. Changing the key, store or origin breaks the sealed binding. Disable
preview URLs and request logging. Never record an API URL containing a bot token.

Enable STARTUPBOT_ZALO_OFFICIAL_PILOT and STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT
only for approved bots. Use a JSON GRANTS dictionary keyed by admin, web,
desktop and iphone. Each entry holds the SHA-256 hash of a separate random
64-character lowercase hex bearer in hash and its expiry in milliseconds in
until. Rotate or remove a grant to revoke access. Device keys may operate on
conversations and orders. Only admin can enroll, change settings or disconnect.

Set INBOX_MODE to direct only with merchant approval. Otherwise only the
paired test conversation is eligible. Verify a new bot with begin before
activate. Use whenPriced with automation and explicit owner consent to prepare a
shop without creating a catalog. Retain inboxOnly for inbox-only consent. The direct inbox can send rule-based acknowledgments.
Sales require approved prices and customer confirmation. No model or billing provider is
called by the inbox. The single-store default is 12 attempts per rolling
24 hours. With explicit approval from the owner, a direct inbox deployment
can set BOT_OWNER_PLAN=1 to use the owner's Zalo plan without a second cap.
This flag cannot override a shared tenant's allowance. Before switching,
check for pending sends. To restore the previous policy, revert the worker
version with its bindings. Usage counts do not measure Zalo's balance.
Messages waiting longer than 15 minutes are cancelled. An uncertain receipt
halts automatic delivery until the owner resolves it.

## Verification and recovery

Check GET /health plus authenticated status and sync. Check the live webhook
and delivery receipts separately. Health alone does not establish that Zalo
is connected. Verify that a customer opt-out removes the conversation, stale
edits conflict and direct messages cannot choose a different destination.
The active ticket view retains up to 24 recent entries per chat and pages 32
chats at a time. The consent lifetime is seven days. Accounting entries use a
separate store. Never erase a merchant's store to clean up a test.

To stop intake use pause with a current revision. Resolve uncertain deliveries
before resuming. Keep the Durable Object, key, origin and bot binding intact on
rollback. Use a version that understands the encrypted zalo_tickets table after
migration. Do not re-run activation or replace a foreign webhook. Disconnect
only on the merchant's instruction. Removing a deployment does not revoke a bot
token at Zalo.

## Upgrading account and consent controls

Pause intake during the upgrade. Apply the accounts D1 migration
0031_zalo_lifecycle.sql before enabling the scheduled retirement task.
With an existing shops service, deploy the accounts worker with its private
ZaloOwnerStatus entry point first. Deploy shops with OWNER_STATUS bound to
that entry point, then verify the reverse ZALO binding to ZaloAccounts.
For a new installation, provision the services before enabling both bindings.
Reauthorize existing shops from the verified owner's session before resuming
delivery. Verify account deletion with a disposable tenant. Delivery must
stop immediately, and a scheduled retry must remove its private store without
affecting the second tenant. Monitor pending retirements until they clear.

Queued messages without a valid contact deadline must stay unsent. Request
fresh consent before creating another message. Do not replay the old queue
on rollback. If the provider cannot remove a webhook, explain the remaining
provider action to the owner before using local disconnection.
