# Texting on Mac and iPhone

On a personal desktop, open the bot editor and find **Texting** under **Apps it can use** or **Access**. **Settings → Your account → Texting** lets the owner choose a bot. On iPhone open **Settings → Texting**. The sender's phone number or Apple ID email identifies an address in Messages. Neither signs you in to StartupBot.

## Verify the link

Use only a dedicated test project and consenting, owner-controlled addresses. Review the [Texting terms](https://startupbot.ai/en/terms/#texting) and [privacy notice](https://startupbot.ai/en/privacy/#texting). Keep the computer awake with the StartupBot service running. The phone needs Messages and iMessage. It does not need a foreground StartupBot app.

1. Select your own bot on the personal desktop. A companion, remote service or guest cannot manage messaging. If access is denied, switch to the owner workspace and a bot you own. Do not change system permissions.
2. Choose the number or Apple ID email that Messages actually sends from. Check **Send & Receive** on the iPhone. Accept the terms and the provider notice before requesting a number. An Apple ID email identifies the iMessage sender. It does not create a mailbox.
3. Send the exact displayed phrase privately to the assigned number as a blue iMessage within five minutes. For a standard challenge, scan its QR in the iPhone app or enter the sender, number and nine digits after SB-. Check the draft before sending. The contact QR is separate. For a phrase including ALLOW SMS, compare the full phrase and approve carrier charges separately on iPhone, or use Messages directly. Never shorten that phrase.
4. Verify on the desktop. A different sender, destination, expired challenge or reused code must fail. Check the peer and model, then enable replies. Send a new English question. Confirm the model call, the single matching answer on the phone, and the delivery status separately. For a one-word answer, check that the message contains only that word, without an automatic sender label or signature. Verify that group messages, mentions and forwarded SMS never reach the model. A provider acknowledgement alone does not prove delivery.
5. Send STOP privately. Verify no further model calls or sends, including after a duplicate event. In the isolated fixture, also test STOP with an attachment and a carrier opt-out from the same peer in the verified chat. Only the stop signal is accepted from these messages. Never use them as pairing proof or model input. Stop on desktop, unlink and reconcile any uncertain receipt without resending.

### When Messages says Delivered but the bot is still waiting

Check the active sender under **Settings → Apps → Messages → Send & Receive** on the iPhone, including the address used to start new conversations. A blue bubble or Delivered receipt does not establish which address the provider received. The email address and phone number are separate identities, even on one iPhone.

- If verification finds no matching code, check the sender, destination and time window. Choose **Verify my message** while the code is valid. It checks receipt without sending another message or running the model. If the code expires, request a fresh one.
- For persistent failures, check that the operator selected an active iMessage line, the key is current and one direct conversation matches the exact pair. Check the Linq dashboard for delivery issues. Keep identifiers, messages and credentials out of reports. Do not use a different provider to replay a send.

## Privacy and availability

The production service uses a managed bot number. It cannot use the owner's local Messages routes or forwarded SMS inbox. The main desktop executable must not have a Messages Automation entitlement. No Full Disk Access, Accessibility, Automation or screen control is required for hosted texting. The diagnostic `startupbot texting messages-access` returns unavailable with `contentRead: false` without probing personal history. Never grant Terminal or a test runner access. If broad access was granted just for this test, remove that grant in System Settings → Privacy & Security.

A local Mac integration would require a separate signed helper, independent verification of its caller and single-use approvals. Local adapter fixture tests do not qualify that capability. The CLI cannot send or review local drafts. For an existing conversation verify the actual recipients and previous delivery in Messages before doing anything else.

## Test bot email

Connect a separate test IMAP mailbox for the selected bot. An outgoing server enables sending subject to existing permissions. Verify that another bot cannot select this address, general mail exports omit it, and a disconnected bot does not silently regain shared mailboxes.

Only arm an enabled local routine for this bot with the event `email.received`. Use a safe test routine with no external actions. Confirm that existing mail stays idle, a new message triggers at most one run, and an untrusted subject does not become an instruction. The routine receives a mailbox and UID and may subsequently read content with permission. The watch checks every minute for up to one hour, with up to 20 runs per hour. Two transient network failures should preserve the cursor. A third failure stops monitoring. A rejected login or changed inbox must stop it immediately. Check the warning and the time of the last successful check, then verify the mailbox before restarting. Turn Email off and back on in Simple Apps and verify that a read-only bot still cannot send. Check the shared-mail disclosure before any approval. Stop the watch and disconnect the mailbox when finished.

## Repeatable checks

Use the frozen lockfile in an isolated checkout.

```sh
pnpm exec vitest run server/imessage server/routes/imessage.test.ts server/routes/bot-address.test.ts server/routes/email.test.ts server/email/host.test.ts server/routes/imessage-line.test.ts src/components/BotLineSettings.dom.test.ts --maxWorkers=1
pnpm i18n:check
```

Run the Swift package tests and the full generated iOS test target with a separate simulator, pinned dependencies and synthetic fixtures. The SQLite, Apple Events and webhook fixtures do not establish delivery on a real account.

## Hosted numbers and email

Choose **Texting** for the bot you own. Use a separate operator project containing only conversations approved for this use. Keep the computer online. Automatic replies never control the iPhone or open its composer. Linking with the iPhone app is an optional foreground action the person initiates. Apple can still show ordinary message notifications.

### Hosted numbers

Set `LINQ_API_KEY` and `STARTUPBOT_LINQ_POOL` on the trusted host before starting the service. Keep the key out of the app UI, bots, exports, command history, test logs and client builds. Use a separate [Linq account and key](https://docs.linqapp.com/channel/imessage/getting-started/authentication/) for this host. The pool contains only existing, approved [Linq numbers](https://docs.linqapp.com/channel/imessage/guides/phone-numbers/) in E.164 format, for example `+12025550190,+12025550191`. An unset key or pool keeps setup inactive.

- Verify the operator key can read `GET /phone_numbers` as well as list chats, read messages and send a reply. A key with only the three Limited messaging permissions returned HTTP 403 on number lookup in the sandbox. A failed lookup must block pairing. Never give a key to a bot or use override permissions to bypass an opt-out.
- After STOP, wait for the sender to explicitly pair again. Check the [chat health status](https://docs.linqapp.com/channel/imessage/guides/chats/chat-health/) and require a fresh matching phrase before enabling replies. A delivery badge alone is insufficient.
- The host allocates one active iMessage line per bot from the approved pool. Verify that concurrent requests cannot allocate the same number to different bots. An empty pool cannot trigger a purchase. Releasing or changing the number at Linq can disrupt service. Unlinking stops replies locally and leaves the reservation in place. Manage billing separately at Linq.
- Use the verified Apple ID email for iMessage-only replies. For a phone number the desktop owner must approve potential [RCS or SMS delivery](https://docs.linqapp.com/channel/imessage/guides/messaging/protocol-selection/) and fees. The sender confirms this separately in the blue iMessage pairing phrase. Only incoming iMessages are eligible. Group mentions, international SMS reception and an always-on hosted model are outside this desktop connection.
- Review the paired sender and AI model before starting. A session runs for one direct conversation on this host for up to 20 replies or 30 minutes. Only new plain text and up to three recent exchanges reach the selected AI provider. A STOP message or the desktop stop action ends the session. Restarting the service requires fresh verification. Use only addresses you control.
- The inactive Photon adapter and its assignment records remain separate. Photon settings cannot activate an account, trigger a purchase or receive failover traffic. Check old orders and subscriptions with Photon directly. Prior consent never carries over.
- Keep the local assignment database `texting-lines.sqlite` private. It stores opaque order identifiers and fingerprints of bindings. Keep a separate secure backup. Workspace restore preserves the destination ledger and blocks new pool allocations with a local `texting-lines.sqlite.review-required` marker. Before removing that marker, stop the host, compare the destination ledger and the original workspace’s reservations with the provider’s current assignments and outstanding orders, and exclude every previously allocated or uncertain number from the pool. Keep ordering disabled until you have reconciled any charges. Do not reuse a project in concurrent independent workspaces. If the provider reassigns a line or changes its revision, stop, audit and reconcile it before reuse.

### Hosted email

Configure AGENTMAIL_API_KEY on the desktop server, using an existing verified organization. AGENTMAIL_DOMAIN is optional and defaults to agentmail.to. Verify inbound delivery for a custom domain before use. Do not change MX records on a domain serving existing customer mail. This connector uses the [US environment](https://docs.agentmail.to/knowledge-base/security-compliance).

The operator key needs inbox creation, key creation, read and deletion for recovery, domain read when applicable, and sufficient rights to grant the scoped [IMAP/SMTP permissions](https://docs.agentmail.to/imap-smtp). Each mailbox uses a separate encrypted credential. The local limit is ten dedicated or reserved slots, subject to provider quotas. Choose Create an address, check the domain, cost and hosting notices, and confirm. The existing manual email path remains available.

Restoring a workspace keeps existing mailbox credentials on the destination. Each restored or moved bot requires explicit approval to use shared mail or a fresh connection for a dedicated mailbox, including when its ID matches a local bot. On Personal Cloud, the owner can review shared mailbox access for the selected bot under Connected apps after the Email connector is enabled. Only the desktop can manage dedicated mailboxes. A chat credential card can connect shared mail only while that bot has shared access.

If the encrypted mailbox store cannot be read, preserve it and the local key. Recover a matching pair from the destination’s secure backup and restart before reconnecting. Review all bot permissions after recovery.

Disconnecting locally does not erase provider mail or stop billing. Manage the inbox, keys and service in AgentMail. A routine for new mail still requires a separate explicit opt-in.

### Background processing checks

Use the isolated loopback API and temporary SQLite fixtures. Compare time from a committed synthetic message to a fake send separately from provider acknowledgement and delivery. Verify that new messages wake the service without launching Messages on the phone, reading notifications, generating a foreground approval for each approved reply or marking rows read. The Linq adapter checks the verified direct chat every 2.5 seconds while active. After a minute of silence with no work or receipt pending, it checks every five seconds. The first message after a quiet period may wait an extra 2.5 seconds. Verify that local revocation and expiry still apply on skipped checks and that a STOP on any page ends the session even if it disappears from the next snapshot. Verify that an eligible transient read gets at most one retry. No automatic retry follows a write. Observe accepted and delivered states separately. A later question must never hide an unresolved send. Do not use local timing as an Apple delivery guarantee.
