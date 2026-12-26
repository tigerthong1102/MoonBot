# Texting on Mac and iPhone

Open **Settings → Account → Texting** on a personal desktop with a bot selected. On iPhone open **Settings → Texting**. Phone number and Apple ID email identify the sender in Apple Messages. They do not authenticate a StartupBot account. **Email** connects a separate mailbox to the selected bot.

## Before testing

Use a dedicated macOS user and Apple Account for the bot. Use test identities and a consenting group. Keep the Mac awake with Messages and StartupBot running. Bring your own number or iMessage email address and mailbox. StartupBot does not provision phone numbers or domains. Carrier, mail and model charges are possible. Use the isolated fake engine for automated tests.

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
