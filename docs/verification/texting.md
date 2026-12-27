# Texting on Mac and iPhone

Open **Settings → Your account → Texting** on a personal desktop with a bot selected. On iPhone open **Settings → Texting**. Phone number and Apple ID email identify the sender in Apple Messages. They do not authenticate a StartupBot account. **Email** connects a separate mailbox to the selected bot.

## Verify the link

Use only a dedicated test project and consenting, owner-controlled addresses. Review the [Texting terms](https://startupbot.ai/en/terms/#texting) and [privacy notice](https://startupbot.ai/en/privacy/#texting). Keep the computer awake with the StartupBot service running. The phone needs Messages and iMessage. It does not need a foreground StartupBot app.

1. Select your own bot on the personal desktop. A companion, remote service or guest cannot manage messaging. If access is denied, switch to the owner workspace and a bot you own. Do not change system permissions.
2. Choose the number or Apple ID email that Messages actually sends from. Check **Send & Receive** on the iPhone. Accept the terms and the provider notice before requesting a number. An Apple ID email identifies the iMessage sender. It does not create a mailbox.
3. Send the exact displayed phrase privately to the assigned number as a blue iMessage within five minutes. For a standard challenge, scan its QR in the iPhone app or enter the sender, number and nine digits after SB-. Check the draft before sending. The contact QR is separate. For a phrase including ALLOW SMS, review carrier charges and use Messages directly. Never shorten that phrase.
4. Verify on the desktop. A different sender, destination, expired challenge or reused code must fail. Check the peer and model, then enable replies. Send a new English question. Confirm the model call, the single matching answer on the phone, and the delivery status separately. For a one-word answer, check that the message contains only that word, without an automatic sender label or signature. Check the same format for permitted group replies. Keep the incoming @StartupBot mention requirement. A provider acknowledgement alone does not prove delivery.
5. Send STOP privately. Verify no further model calls or sends, including after a duplicate event. Stop on desktop, unlink and reconcile any uncertain receipt without resending.

### When Messages says Delivered but the bot is still waiting

Check the active sender under **Settings → Apps → Messages → Send & Receive** on the iPhone, including the address used to start new conversations. A blue bubble or Delivered receipt does not establish which address the provider received. The email address and phone number are separate identities, even on one iPhone.

- **Waiting for the first iMessage** means Photon still reports a pending invitation for the exact shared assignment. No conversation history was queried. Confirm the sender and destination before continuing.
- **No matching code** means verification found no eligible, unexpired proof. Use **Verify my message** again while the code is valid. This only checks for receipt. It never resends, orders a number or starts the model.
- If the code expires, request a new one for the same sender and use it only with the displayed assignment. Never treat an old message or a successful WebSocket connection as proof. If receipt is still missing, check the provider's assignment status before changing plans.

## Privacy and availability

The production service uses a managed bot number. It cannot use the owner's local Messages routes or forwarded SMS inbox. The main desktop executable must not have a Messages Automation entitlement. No Full Disk Access, Accessibility, Automation or screen control is required for hosted texting. The diagnostic `startupbot texting messages-access` returns unavailable with `contentRead: false` without probing personal history. Never grant Terminal or a test runner access. If broad access was granted just for this test, remove that grant in System Settings → Privacy & Security.

A local Mac integration would require a separate signed helper, independent verification of its caller and single-use approvals. Local adapter fixture tests do not qualify that capability. The CLI cannot send or review local drafts. For an existing conversation verify the actual recipients and previous delivery in Messages before doing anything else.

## Test bot email

Connect a separate test IMAP mailbox for the selected bot. An outgoing server enables sending subject to existing permissions. Verify that another bot cannot select this address, general mail exports omit it, and a disconnected bot does not silently regain shared mailboxes.

Only arm an enabled local routine for this bot with the event `email.received`. Use a safe test routine with no external actions. Confirm that existing mail stays idle, a new message triggers at most one run, and an untrusted subject does not become an instruction. The routine receives a mailbox and UID and may subsequently read content with permission. The watch checks every minute for up to one hour, with up to 20 runs per hour. Stop the watch and disconnect the mailbox when finished.

## Repeatable checks

Use the frozen lockfile in an isolated checkout.

```sh
pnpm exec vitest run server/imessage server/routes/imessage.test.ts server/routes/bot-address.test.ts server/routes/email.test.ts server/email/host.test.ts server/routes/imessage-line.test.ts src/components/BotLineSettings.dom.test.ts --maxWorkers=1
pnpm i18n:check
```

Run the Swift package tests and the full generated iOS test target with a separate simulator, pinned dependencies and synthetic fixtures. The SQLite, Apple Events and webhook fixtures do not establish delivery on a real account.

## Hosted numbers and email

Choose **Settings → Your account → Texting** on a personal desktop. Use a separate operator project containing only conversations approved for this use. Keep the computer online. Automatic replies never control the iPhone or open its composer. Linking with the iPhone app is an optional foreground action the person initiates. Apple can still show ordinary message notifications.

### Hosted numbers

Set PHOTON_PROJECT_ID and PHOTON_API_KEY in the trusted server environment before launch. Use a restricted project key with the [required Photon access](https://photon.codes/docs/beta/messaging/imessage). Never include provider credentials in web builds, bot prompts, logs, repository files or QR codes. Review availability, country coverage, carrier conditions, acceptable use and fees for this project.

- **Shared testing.** Enter your full phone number with country code or Apple ID email. Choose the shared assignment, accept the terms and the provider notice, then request the bot number. Only that invited sender can reach the bot this way. Photon may supply the same number to other people. A sender can have only one such assignment within this project. Do not publish this as an exclusive number.
- **Existing dedicated lines.** Set STARTUPBOT_PHOTON_INVENTORY to a comma-separated mapping of bot IDs to distinct, active, project-owned lines. An example with fictional numbers is `bot123=+12025550187,bot456=+12025550188`. The service checks the number, resource and revision before use. No order is placed for inventory.
- **Automatic allocation from owned lines.** Set `STARTUPBOT_PHOTON_POOL` to an explicit comma-separated list of project-owned numbers such as `+12025550190,+12025550191`. Keep manually assigned numbers out of this list. On pairing, the registry reserves one available active line per bot inside a SQLite transaction. An empty or exhausted pool cannot start a purchase. An earlier paid order must be reconciled separately. Back up the registry and use one workspace per project.
- **New dedicated line.** An operator on an eligible plan may set STARTUPBOT_PHOTON_ORDER_FOR to one exact bot ID. The desktop owner must also choose a dedicated line and approve recurring charges. Do this only for a real purchase. Check the operator dashboard for the actual price, capacity and contracts. An order can finish later. Rechecking a pending order reads its original operation. An uncertain submission uses the same permanent key on reconciliation. Never use a fresh bot ID as a retry. Disable new ordering after purchase. Work with the provider to cancel a pending order or release a number.
- Text the displayed phrase as a direct blue iMessage within five minutes, then check it on the desktop. Use Apple ID email or a shared assignment for iMessage-only replies. Dedicated line replies to phone numbers may [fall back to RCS/SMS](https://photon.codes/docs/beta/messaging/imessage/rcs-sms-fallback). This path requires the operator's separate confirmation and the sender's exact phrase containing ALLOW SMS. Incoming SMS cannot start a turn.
- Review the peer and model and choose whether to allow automatic replies. A session is for one direct conversation and is limited to 20 replies or 30 minutes. Send STOP by itself via iMessage or stop on the desktop. Unlink to clear a local pairing. Stopping and unlinking do not cancel external subscriptions. Re-pair after restarting the service. Shared assignments do not support groups. Do not send to groups or claim group delivery without a verified dedicated-line implementation and participant consent.
- Keep the local assignment database `texting-lines.sqlite` private. It stores opaque order identifiers and fingerprints of bindings. Keep a separate secure backup. Workspace restore preserves the destination ledger and blocks new pool allocations with a local `texting-lines.sqlite.review-required` marker. Before removing that marker, stop the host, compare the destination ledger and the original workspace’s reservations with the provider’s current assignments and outstanding orders, and exclude every previously allocated or uncertain number from the pool. Keep ordering disabled until you have reconciled any charges. Do not reuse a project in concurrent independent workspaces. If the provider reassigns a line or changes its revision, stop, audit and reconcile it before reuse.

### Hosted email

Configure AGENTMAIL_API_KEY on the desktop server, using an existing verified organization. AGENTMAIL_DOMAIN is optional and defaults to agentmail.to. Verify inbound delivery for a custom domain before use. Do not change MX records on a domain serving existing customer mail. This connector uses the [US environment](https://docs.agentmail.to/knowledge-base/security-compliance).

The operator key needs inbox creation, key creation, read and deletion for recovery, domain read when applicable, and sufficient rights to grant the scoped [IMAP/SMTP permissions](https://docs.agentmail.to/imap-smtp). Each mailbox uses a separate encrypted credential. The local limit is ten dedicated or reserved slots, subject to provider quotas. Choose Create an address, check the domain, cost and hosting notices, and confirm. The existing manual email path remains available.

Restoring a workspace keeps existing mailbox credentials on the destination. Each restored or moved bot requires explicit approval to use shared mail or a fresh connection for a dedicated mailbox, including when its ID matches a local bot. On Personal Cloud, the owner can review shared mailbox access for the selected bot under Connected apps after the Email connector is enabled. Only the desktop can manage dedicated mailboxes. A chat credential card can connect shared mail only while that bot has shared access.

If the encrypted mailbox store cannot be read, preserve it and the local key. Recover a matching pair from the destination’s secure backup and restart before reconnecting. Review all bot permissions after recovery.

Disconnecting locally does not erase provider mail or stop billing. Manage the inbox, keys and service in AgentMail. A routine for new mail still requires a separate explicit opt-in.

### Background processing checks

Use the isolated loopback API and temporary SQLite fixtures. Compare time from a committed synthetic message to a fake send separately from provider acknowledgement and delivery. Verify that new messages wake the service without launching Messages on the phone, reading notifications, generating a foreground approval for each approved reply or marking rows read. Photon uses a project-wide WebSocket with local filtering and a fresh server lookup in the verified chat. Recovery polling remains available. Do not use local timing as an Apple delivery guarantee.
