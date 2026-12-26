# Connect a dedicated Zalo Bot on a supervised Mac

## Scope

A local desktop owner can use a dedicated Zalo Bot Platform token, pair one private chat, receive one text at a time and review an exact reply without configuring a public URL, an Official Account (OA) or a model. This pilot is off by default. It is not a continuously available customer inbox. [Zalo recommends webhooks in production](https://bot.zapps.me/docs/apis/getUpdates/). Polling may consume a message before a local commit and can miss messages while the desktop is offline. Use a dedicated test bot with one intended sender and no other consumer.

The macOS desktop build must have the existing internal gates `STARTUPBOT_ZALO_OFFICIAL_PILOT=1` and `STARTUPBOT_ZALO_OWNER_DISCOVERY=1`. The existing approval gate also requires `STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT=1` and `STARTUPBOT_ZALO_OFFICIAL_APPROVED_SEND_PILOT=1` for manual replies. Those switches do not register a webhook. The local owner chat uses its own approved grant and needs no manually configured bot, chat or sender ID. Do not put tokens in command arguments, environment variables, logs or a chat.

## Entry points

Use **+ → Connect Zalo** or type **Hãy cài đặt StartupBot vào Zalo** in eligible personal chat. Where QR setup is available, review the identity and grant in the supervised desktop pilot. Other builds offer a clearly labelled simulation. The [Vietnamese shop guide](zalo-work-trial.md) covers the 100-order desk and account-chat experiment. The order desk has no access to the provider.

For a paired owner with approval turned on, the Vietnamese reply view offers a session price list. Enter one product name and integer price per line and an explicit flat delivery fee. A single matching source can suggest a draft or ask for missing details. The shop must verify availability. Using a draft still requires reviewing the exact text and explicitly approving the send.

## Walkthrough

1. In Settings → Import → Zalo Bot, paste the token from Zalo Bot Creator and choose **Connect Zalo Bot**. Check the verified identity. The field clears on submission. A configured webhook or an unverified webhook status stops pairing. The separate verification-only form never pairs a chat.
2. Confirm the dedicated test and secure storage on this Mac. Once StartupBot reports that it is listening, send the one-time code to this bot from your own private Zalo chat. Confirm the displayed sender and chat. The code alone cannot identify the intended person. New incoming messages have a seven-day retention limit. An existing pairing can reconnect to its original chat without creating a second grant.
3. Select **Wait for one message**. After the listening prompt, send one new text in that chat. Review the sender and source. With sending enabled, check plan and quota, compose the reply, review the final text and approve one send. Check the receiving device separately. The provider receipt only confirms acknowledgement. An uncertain send blocks further sends. Reconcile it with the recipient, never resend blindly.

The QR path is a separate ClawBot pilot. It checks for scan completion while visible. The short-lived credential stays on the server. The owner still confirms the bot and chat. See [the QR protocol and scope](zalo-owner-qr.md). Local model replies are a separate opt-in with their own checks. Pairing alone never starts automation.

## Recovery and shutdown

- If the provider reports an existing webhook, leave it intact and use a different dedicated bot. An API 404 during inspection is inconclusive.
- If the store is unavailable, the UI warns that the current verified session will expire. When a token is saved, the desktop can reopen the grant without another login. Revocation cancels local work, removes the saved grant credential and erases retained messages. Revocation cannot recall a request already dispatched to Zalo.
- A dropped poll can have consumed an update. Check the private chat before another attempt. The one-time challenge expires within two minutes and the discovery session within five. Do not paste a real token into a demo.
- Stop automation, revoke the grant, and remove the pilot environment settings before reverting to the previously qualified build. Rotating provider tokens is separate. The owner pilot never replaces or deletes a provider webhook.

## Offline verification

Use the [isolated fixture](README.md). Run `pnpm exec vitest run zalo src/lib/relay-server.test.ts`, `node --test electron/zalo*.node-test.mjs` and the Personal lab in [the qualification workflow](../../.github/workflows/zalo-qualification.yml). The owner-chat HTTP test uses a temporary home, a simulated IPC credential store and provider responses. It covers re-opening the routes, a mismatched sender, a duplicate message, simultaneous approvals, webhook change, lost receipt and revocation during a poll. The OA tests exercise a separate signed callback, sender grant, token lifecycle, review and send. Real Zalo authorization, operating-system credential recovery, billing, a signed release and device delivery remain separate gates.
