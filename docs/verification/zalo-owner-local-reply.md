# One local-model reply to an owner-bound Zalo Bot chat

This disabled-by-default desktop pilot sends one generated text reply for one selected, retained incoming message. It is not an automatic listener, does not create or connect a bot, and does not establish commercial readiness. The existing supervised webhook host and private-chat pairing must already be configured and receiving messages. A provider acknowledgement is not proof that a recipient saw the message.

An operator must independently verify the bot account, the owner's sender and chat IDs, the bot's applicable quota and that the requested provider operation has zero cost. The following environment settings enable this pilot for the local desktop server only:

```
STARTUPBOT_ZALO_OFFICIAL_PILOT=1
STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT=1
STARTUPBOT_ZALO_OFFICIAL_APPROVED_SEND_PILOT=1
STARTUPBOT_ZALO_OWNER_LOCAL_REPLY=1
STARTUPBOT_ZALO_OWNER_ZERO_COST_CONFIRMED=1
STARTUPBOT_ZALO_OFFICIAL_ACCOUNT_ID=<verified-bot-id>
STARTUPBOT_ZALO_OWNER_SENDER_ID=<verified-owner-sender-id>
STARTUPBOT_ZALO_OWNER_CHAT_ID=<verified-owner-private-chat-id>
STARTUPBOT_ZALO_OWNER_LOCAL_MODEL=<installed-ollama-model>
```

The account, sender and chat must match the active pairing. Set the zero-cost flag only after verifying the provider's current terms, plan and quota; it is an operator attestation, not proof of price. On macOS, the pilot verifies a private copy of the signed Ollama app and uses its local model runner through a user-owned socket. It uses only the standard model store and rejects a configured `OLLAMA_MODELS`. It accepts only a model manifest with a single model layer and optional license layers; models with adapters, templates or parameters are rejected because their configuration is not preserved by this runner. Other platforms fail closed. The selected incoming text is sent to that local process with no tools or other conversation history. The generated response is sent without a separate content review, so use this pilot only for a verified owner-only test chat. Configure the bot token in the desktop form for each use; it is not written to the inbox or sent to the model. Do not put a token in the environment, logs or chat.

An internal polling runner and durable owner-reply queue are exercised by `server/zalo-owner-poll-reply.integration.test.ts`. They are not connected to the application, cannot be activated from Settings, and do not establish real-account or commercial readiness. A polling response can be consumed before it is committed locally; the queue cannot recover such a loss. A pending item survives a local restart until processed, erased or revoked, and an uncertain send holds further replies. A message that exceeds the model context is retained as an oversized item and does not stop later messages; the application does not yet expose a way to inspect or retry that item. A real activation must separately establish the owner's identity and consent, protect the credential lifecycle, handle webhook status and provider quota, and expose stop and recovery controls.

Open Settings → Import → Zalo Bot → the paired private chat, read the source, check the displayed account and recipient, and choose **Generate and send once**. Verify the response in the actual Zalo chat. Stop and reconcile with the recipient if the result is unknown. The existing send ledger prevents retry after an uncertain provider outcome. Revoking a grant cannot recall a request already dispatched to the local model or provider.

Run `pnpm exec vitest run server/zalo-owner-local-reply.test.ts server/routes/zalo-owner-local-reply.test.ts src/components/ZaloApprovedReply.dom.test.ts` for isolated test evidence. Tests use synthetic accounts, an isolated database and fake providers. The current pilot has no QR onboarding, persistent credential store, background polling, automatic model dispatch, Windows ACL qualification or real-account acceptance evidence.
