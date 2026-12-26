# Texting on Mac and iPhone

Open **Settings → Account → Texting** on a personal desktop with a bot selected. On iPhone open **Settings → Texting**. Phone number and Apple ID email identify the sender in Apple Messages. They do not authenticate a StartupBot account. **Email** connects a separate mailbox to the selected bot.

## Before testing

Use a dedicated macOS user and Apple Account for the bot. Use test identities and a consenting group. Keep the Mac awake with Messages and StartupBot running. Bring your own number or iMessage email address and mailbox. The manual route does not provision phone numbers or domains. For optional provider-managed addresses see below. Carrier, mail and model charges are possible. Use the isolated fake engine for automated tests.

Messages uses a private, version-dependent local database. Full Disk Access exposes files outside Messages. Only grant it to an approved build on the dedicated Mac user. Automation for Messages is also required for sending. Disable SMS fallback for testing and cancel any green message.

Read the [Texting terms](https://startupbot.ai/en/terms/#texting) and [privacy notice](https://startupbot.ai/en/privacy/#texting). Identify the operator and AI service to everyone in a group before adding the bot. Obtain their permission. Stop immediately if anyone objects.

## Verify the link

1. On iPhone choose a number with country code or switch to the Apple ID email. In Messages, check the sending address under Send & Receive. Enter the bot’s iMessage address. Read the notice and accept the terms. Check the draft and send **START** in a private blue iMessage.
2. On the Mac select the same bot, enter the bot and sender addresses, accept the terms and choose **Send code**. Check the native recipient prompt. Cancel must send nothing. For an approved test, enter the nine digits from Messages on the Mac within five minutes. A code must not work twice. Use another START for a new request. A number and email may both be linked to the same bot destination.
3. For the QR alternative, show a new challenge on the Mac, scan it from Texting on the iPhone, check the destination and send the prefilled code privately. Verify on the Mac. Changing the sender, destination, code, bot or conversation must prevent verification. The contact card QR is separate from this challenge.
4. The link lasts only for the local service session. Unlinking or removing the bot clears it. Missing or ambiguous message records must prevent sending.

## Test a conversation

Show recent chats, check the full audience, inspect recent text, search and check response times. For a one-off send, review the draft and confirm in the native prompt. Check actual delivery in Messages. Never repeat a send whose result is uncertain.

For automatic replies, select a linked chat, review the provider, model and participants and confirm on the Mac. Only one automatic conversation runs at a time. Send a direct question, then test a group separately. An ordinary group message must be ignored. New text starting with **@StartupBot** can receive a reply visible to the group. Check that old private messages, reactions and link codes are absent from the provider request. The text model can receive up to three previous exchanges in this session. It has no chat tools.

Send **STOP** alone or stop on the Mac. Check cancellation during generation, changed participants, switched models and revoked access. Automatic replies end after 20 turns or 30 minutes, whichever comes first. Stopping cannot recall content already submitted to Apple or a provider.

## Test bot email

Connect a separate test IMAP mailbox for the selected bot. An outgoing server enables sending subject to existing permissions. Verify that another bot cannot select this address, general mail exports omit it, and a disconnected bot does not silently regain shared mailboxes.

Only arm an enabled local routine for this bot with the event `email.received`. Use a safe test routine with no external actions. Confirm that existing mail stays idle, a new message triggers at most one run, and an untrusted subject does not become an instruction. The routine receives a mailbox and UID and may subsequently read content with permission. The watch checks every minute for up to one hour, with up to 20 runs per hour. Stop the watch and disconnect the mailbox when finished.

## Repeatable checks

Use the frozen lockfile in an isolated checkout.

```sh
pnpm exec vitest run server/imessage server/routes/imessage.test.ts server/routes/bot-address.test.ts server/routes/email.test.ts server/email/host.test.ts src/components/IMessageSettings.dom.test.ts --maxWorkers=1
pnpm i18n:check
```

Run the Swift package tests and the full generated iOS test target with a separate simulator, pinned dependencies and synthetic fixtures. The SQLite, Apple Events and webhook fixtures do not establish delivery on a real account.

## Optional hosted numbers and email

Choose **Settings → Account → Texting** on a personal desktop. Use a separate operator project containing only conversations approved for this use. Keep the computer online. Automatic replies never control the iPhone or open its composer. Linking with the iPhone app is an optional foreground action the person initiates. Apple can still show ordinary message notifications.

### Hosted numbers

Set PHOTON_PROJECT_ID and PHOTON_API_KEY in the trusted server environment before launch. Use a restricted project key with the [required Photon access](https://photon.codes/docs/beta/messaging/imessage). Never include provider credentials in web builds, bot prompts, logs, repository files or QR codes. Review availability, country coverage, carrier conditions, acceptable use and fees for this project.

- **Shared testing.** Enter your full phone number with country code or Apple ID email. Choose the shared assignment, accept the terms and the provider notice, then request the bot number. Only that invited sender can reach the bot this way. Photon may supply the same number to other people. A sender can have only one such assignment within this project. Do not publish this as an exclusive number.
- **Existing dedicated lines.** Set STARTUPBOT_PHOTON_INVENTORY to a comma-separated mapping of bot IDs to distinct, active, project-owned lines. An example with fictional numbers is `bot123=+12025550187,bot456=+12025550188`. The service checks the number, resource and revision before use. No order is placed for inventory.
- **Automatic allocation from owned lines.** Set `STARTUPBOT_PHOTON_POOL` to an explicit comma-separated list of project-owned numbers such as `+12025550190,+12025550191`. Keep manually assigned numbers out of this list. On pairing, the registry reserves one available active line per bot inside a SQLite transaction. An empty or exhausted pool cannot start a purchase. An earlier paid order must be reconciled separately. Back up the registry and use one workspace per project.
- **New dedicated line.** An operator on an eligible plan may set STARTUPBOT_PHOTON_ORDER_FOR to one exact bot ID. The desktop owner must also choose a dedicated line and approve recurring charges. Do this only for a real purchase. Check the operator dashboard for the actual price, capacity and contracts. An order can finish later. Rechecking a pending order reads its original operation. An uncertain submission uses the same permanent key on reconciliation. Never use a fresh bot ID as a retry. Disable new ordering after purchase. Work with the provider to cancel a pending order or release a number.
- Text the displayed phrase as a direct blue iMessage within five minutes, then check it on the desktop. Use Apple ID email or a shared assignment for iMessage-only replies. Dedicated line replies to phone numbers may [fall back to RCS/SMS](https://photon.codes/docs/beta/messaging/imessage/rcs-sms-fallback). This path requires the operator's separate confirmation and the sender's exact phrase containing ALLOW SMS. Incoming SMS cannot start a turn.
- Review the peer and model and choose whether to allow automatic replies. A session is for one direct conversation and is limited to 20 replies or 30 minutes. Send STOP by itself via iMessage or stop on the desktop. Unlink to clear a local pairing. Stopping and unlinking do not cancel external subscriptions. Re-pair after restarting the service. Group replies use the local Mac path.
- Keep the local assignment database `texting-lines.sqlite` private. It stores opaque order identifiers and fingerprints of bindings. Back it up with the workspace. Do not reuse a project in concurrent independent workspaces. If the provider reassigns a line or changes its revision, stop, audit and reconcile it before reuse.

### Hosted email

Configure AGENTMAIL_API_KEY on the desktop server, using an existing verified organization. AGENTMAIL_DOMAIN is optional and defaults to agentmail.to. Verify inbound delivery for a custom domain before use. Do not change MX records on a domain serving existing customer mail. This connector uses the [US environment](https://docs.agentmail.to/knowledge-base/security-compliance).

The operator key needs inbox creation, key creation, read and deletion for recovery, domain read when applicable, and sufficient rights to grant the scoped [IMAP/SMTP permissions](https://docs.agentmail.to/imap-smtp). Each mailbox uses a separate encrypted credential. The local limit is ten dedicated or reserved slots, subject to provider quotas. Choose Create an address, check the domain, cost and hosting notices, and confirm. The existing manual email path remains available.

Disconnecting locally does not erase provider mail or stop billing. Manage the inbox, keys and service in AgentMail. A routine for new mail still requires a separate explicit opt-in.

### Background processing checks

Use the isolated loopback API and temporary SQLite fixtures. Compare time from a committed synthetic message to a fake send separately from provider acknowledgement and delivery. Verify that new messages wake the service without launching Messages on the phone, reading notifications, generating a foreground approval for each approved reply or marking rows read. The desktop watches the Mac SQLite write-ahead log. Photon uses a project-wide WebSocket with local filtering and a fresh server lookup in the verified chat. Recovery polling remains available. Do not use either local timing as an Apple delivery guarantee.

### Check the owner, host and sender before sending

1. Open the installed StartupBot desktop app in the bot owner's personal workspace. A guest, remote service, companion or shared workspace cannot manage these conversations. Select a bot you own. Changing disk permissions cannot fix an ownership denial.
2. For local iMessage, sign in to Messages with the dedicated bot account. In StartupBot, open the iMessage settings and choose **Check Messages access**. This checks the database schema without reading message content. An unavailable result in a shell applies to that process only. Do not grant a terminal, an editor or a test runner access to personal messages.
3. If the approved app cannot read Messages, check that app in System Settings → Privacy & Security → Full Disk Access, quit it fully, reopen and check again. This permission also covers other private files. For sending, approve only the requested Messages automation for StartupBot. The hosted adapter works without this Mac database permission.
4. For a shared number, compare the exact sender in Messages with the invited address before sending a pairing phrase. A phone number and iCloud email on the same iPhone are separate senders. If they differ, stop and use the assignment for the actual sender. Never forward a pairing phrase to a group.
5. A local submission and a hosted acceptance do not confirm delivery. Check Messages or the current provider receipt. Only an explicit delivery receipt shows delivery. While the hosted session is active, idle polls recheck the latest unconfirmed reply up to four times against the verified conversation. A newer reply replaces that check. A delivery receipt does not establish that the recipient read the message. A transient read may be repeated once within the original deadline. Never repeat a send or order because its result is unknown.

### First outgoing iMessage from a Mac

For a new one-to-one conversation, the local StartupBot CLI can submit one owner-reviewed message through Apple Messages without opening the iPhone. This command runs only on a Mac. It requires Automation and Accessibility access for the invoking application, a connected iMessage account and a supported Messages window layout. It does not edit the sender setting or type into either device.

1. Check the recipient's permission. In Messages settings on the Mac, select the exact phone number for starting new conversations and leave the iMessage pane open. Prepare a new, empty iMessage addressed only to the intended number. After the number resolves, focus the empty message body so the recipient picker closes. Leave both windows open. Stop if the transport or recipient is ambiguous.
2. Use a private JSON file with exactly three fields, `from` and `to` as international numbers starting with +, and `text` as the final message. Do not put the contents on the command line. Run `startupbot imessage review < message.json` and compare both number suffixes against the full numbers in Messages. The review expires after five minutes.
3. Only after approving the exact file, run `startupbot imessage send --review UUID < message.json` once using the returned review ID. The program checks the current account, address, empty iMessage composer and selected source again. Apple chooses the actual sending address based on its settings. This command cannot override the sender at the protocol level.
4. Submitted means Messages accepted the command. Check the matching outgoing message and delivery status. If the outcome is uncertain, do not create another review or repeat the send. Restore any test-specific settings and remove private test files. Independent reviews of the same destination on an account share a first-contact claim, even if a response is lost. Use the existing conversation flow for a follow-up. StartupBot stores review digests and single-use claims under the user's Application Support folder. Never use a different review to replay an earlier submission.

Existing chats use the desktop preview and send flow. Ordinary linked replies continue to use background events without needing these two windows.

### Receive international SMS on a personal Mac

Use **Check Messages access** in the desktop app to check the database and required columns without fetching a single message. On a Mac the local command `startupbot texting messages-access` tests only the invoking process. A development shell result cannot establish access for the installed app. Grant access only to the intended signed application. A successful check still requires a real carrier message to verify forwarding.

In **Settings → Account → Texting**, open the SMS inbox for the selected bot. This uses the SMS line on the operator's iPhone. It is independent of the hosted iMessage line. [Text Message Forwarding or Messages in iCloud](https://support.apple.com/en-us/102545) needs to make the texts available on the Mac. Use a dedicated Mac user and grant access to Messages only to a trusted desktop build. Carriers determine which countries can reach the receiving number and what they charge.

1. Enter the receiving number and up to 12 exact, consenting senders. Check the full international numbers before starting. For shared calling codes and special national prefixes, paste the complete number beginning with +. A country picker is not a coverage guarantee.
2. Give each sender their own JOIN phrase privately. They send it once within five minutes by ordinary SMS to the specified line. Verify the sender appears as ready. Send a short English test message. An iMessage or RCS message cannot complete this step.
3. Check that only new direct texts reach the local inbox. The most recent 50 eligible texts are held in memory for up to 30 minutes. Codes, suspect secrets, attachments, groups, ambiguous receiving lines and outgoing echoes are excluded. Filtering cannot detect every secret. Do not send sensitive information. SMS is unsuitable for authenticating users or authorizing actions.
4. Send STOP from one invited number and verify that its messages disappear while the other senders remain. Stop the session on the desktop to clear all of it. Apple Messages and backups can retain their own copies. No SMS replies, remote access, AI calls or model tools are enabled by this inbox.

For a real carrier test, record the sending and receiving countries, carrier, device versions and arrival timestamps separately. Report forwarding failure if Messages omits the destination number. Never guess the receiving SIM. Use synthetic fixtures for automated tests. Keep the user's phone free while receiving.
