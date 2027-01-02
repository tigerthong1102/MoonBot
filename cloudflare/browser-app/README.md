# StartupBot browser workspace

The web build at app.startupbot.ai uses the desktop React components for chat. The default build keeps its native pairing and desktop provider flows. Build from the repository root with Node 26 and the workspace dependencies.

```sh
node_modules/.bin/tsc --noEmit
node --test cloudflare/browser-app/*.test.mjs
VITE_STARTUPBOT_BROWSER_APP=1 node_modules/.bin/vite build
```

Use the web app Worker configuration in this directory. Verify the account service binding, the SQLite Durable Object class and the destination before release. Keep WEB_SECRET in the Worker secret store and preserve its 32 random bytes in base64 across releases. Never put an API key or a session secret into a Vite variable. For rollback, restore the previous Worker version with the corresponding assets. Keep the v1 workspace storage.

## Login and chat

Test in English in a fresh browser context. Focus alone leaves the dialog closed. Typing or pasting opens email and the same nine main AI choices as desktop. Confirm See more expands the list. Cancel, check the original draft, and reopen with Send and Enter. Confirm no draft text appears in outgoing requests. On a mobile IME, wait for composition end. Check both narrow and wide screens.

* Email uses the account service's verified device flow. Until approval, the user cannot access an account or its history. A provider is selected after sign-in.
* A direct key or OpenRouter connection creates an isolated browser workspace. Encrypted cookies last 180 days and renew on session checks after 30 days of use. Signing out invalidates the login generation. Clearing cookies, issuer revocation or inactivity can require authentication again. No email identity is inferred from a key. The Worker schedules automatic cleanup of temporary storage. An email account has a different workspace even if the same person uses both.
* The provider names refer to model families. Web access uses a separate API credential. The UI discloses the API service and model before connection. The desktop CLI and subscription OAuth flows are not implemented here.
* Keys are encrypted in Secure HttpOnly cookies. The server decrypts the chosen key for provider calls. The account token and key must never be in a workspace export or an application log. The browser session ID binds writes. Verify sign-out and that private reads then return 401.
* Chat supports text. Check persistence after a reload, provider errors, an account switch, and replay of a send ID. Device control, external integrations and running schedules still require the desktop or another runtime.

## Web dictation

In a signed-in chat, tap the microphone once. Dictation starts with TinyASR for a supported language. Wait for the listening indicator before speaking. The default follows the app language. Open the gear before speaking to stop capture and choose a different language or service. The spoken language is saved in this browser and applies to dictation and turn-taking. The menu reads the packaged catalog, including regional variants and languages handled by the browser. Local speech runs in a dedicated worker. First use fetches the selected model from the pinned upstream host, which sees the IP address and requested file. Verify the model before use even on cache hits. Private browsing and quota limits may require another download.

For a language listed as system-only, dictation uses browser speech when available. The browser may process speech online. A failed model download, catalog error or denied permission must leave the choice to retry or switch services with the user. The paid OpenAI action always needs a separate click. Live calls retain their existing connection. Only confirmed recognition goes into the editable draft. A cancel, hidden page, account change or a late permission response must leave the original draft alone.

Check the hosted Vite build against public/tinyasr, including the runtime, catalog, worker, notices and both licenses. Test with the app Content Security Policy on desktop Chrome and mobile WebKit using a synthetic account. Check a first download, a cached run, denied access, a mid-utterance cancel and the language fallback. The local path must not call a voice API or send a chat message. See [verification and refresh instructions](../../docs/verification/tinyasr.md).

## Moving the service

The workspace core uses SQL and a transaction callback. The Worker adapter handles issuer verification, sockets, rate limits and temporary expiry. The portable JSON v1 snapshot is available from the signed-in Account settings. Treat the export as private conversation history. Restore a verified user's export offline into a new SQLite file with the expected owner digest from the trusted session.

```sh
node cloudflare/browser-app/sqlite.mjs snapshot.json restored.sqlite "$EXPECTED_OWNER"
```

The import checks owner, version, an empty destination and equality inside a transaction. Test a restore before any migration. A production provider change would still require the replacement runtime and account adapter, synchronizing all writes, verifying the last revision per owner, draining old requests and retaining the previous route for rollback. Export and restore alone do not provide live replication.

## Subscription availability and smoke tests

The ChatGPT, Claude, Gemini (Antigravity) and Grok choices show the desktop plan route first. The API form requires an explicit selection. No provider key is read from the host, and failure to use a plan must never start a metered request. The desktop link opens the official download page. See `signin.smoke.mjs` for a read-only Playwright check covering the guest, password field, cancelled choices and unsent draft.

`openai-plan.mjs` is a server-side preparation module only. The Worker has no ChatGPT callback route or production plan credentials. For the hosted app, obtain a commercial [OpenAI registration](https://developers.openai.com/siwc/request-client-id) and explicit Responses access. Register the exact URL `https://app.startupbot.ai/auth/openai/callback`. Confirm discovery, scopes, the allowed usage endpoint and authentication method with the partner team. The preparation module supports confidential clients using client_secret_post only. Disable it for any other configuration.

Before enabling a web plan, supply a one-time server transaction store, a session binding across the provider redirect, and a revocable, encrypted server token store. Check the returned subject on reconnect. Keep authorization codes out of logs and strip callback parameters immediately. Implement usage and disconnect controls, model selection and the approved plan inference path independently of the API key implementation. Require a real request on an approved plan, cancellation, expiry, quota exhaustion, sign-out, session isolation and a test that no billable API fallback occurs. See [Sign in with ChatGPT for websites](https://developers.openai.com/siwc/website) and [Grok Build partner OAuth](https://docs.grok.com/build/agents-window/security/oauth-applications). A provider identity alone does not authorize plan usage.

## Hosted workspace checks

Run `node cloudflare/browser-app/build-catalog.mjs` from the repository root before starting a local Worker. Wrangler runs this step at deploy time. It checks the repository's approved SKILL.md hashes and bundles the instructions and notices. Do not commit the generated catalog or any credentials.

- Verify a new browser session with a project that exposes two chat models. Switch in the chat header, send once, inspect the model and token counts under spending, and refresh. Switch providers and verify the original choice is never sent to another provider. A retrieved model ID does not guarantee project access or billing.
- In the bot's settings, filter the skills list, enable a skill for only that bot and check a second bot. Reload, disable it, and check that the server refuses an unassigned command. The web runtime applies reviewed text instructions for a single turn. It does not execute native helpers, scripts or local binaries.
- Check a new bot, group chat, department, Unicode search, model choice, pin, fork, edit, regenerate, select an earlier answer, reset context, memory and JSON export. Export contains private text. Keep it local. A context reset keeps the transcript and the bot's persistent notes.
- Usage is computed from replies still stored in this workspace. Copies in forks are not counted twice. The provider's invoice remains authoritative. Deleting history removes those usage rows.
- Run login layout checks in light and dark modes at 360, 820 and 1440 CSS pixels. The browser-only beta packs can fall back to English. An absence of visual overflow is not a translation audit.
- Keep testing of simulated providers separate from tests against paid accounts. On a live run, use an isolated session, one explicit short prompt, no unapproved changes to customer data, and confirm logout prevents subsequent reads.

### Manual conversation summaries on the web

An explicit Compact context action after at least three chat exchanges uses the selected model once. Check the model and cost prompt and try cancelling first. Requests must match the current leaf, model and provider. No automatic summarization or fallback model is enabled. The browser retains the transcript. The summary covers the older part of up to 200 recent messages on this branch, keeping the two newest exchanges intact. The next turn uses the last summary as quoted conversation data and up to 60 recent messages after folding. Start fresh drops this context but preserves chat history and bot notes.

In an isolated workspace, test a failed summarization, a second click while a summary is pending, concurrent profile changes, a fork, a fresh start, switching models and editing a message on a previous page. Verify that the first answer remains visible without desktop onboarding or team promotions. Check the Context menu at narrow widths. Web measurement shows the last request's reported input count, not a guess at the model capacity. Summaries count as provider calls in usage.


## Personal model access

Qwen uses Alibaba Cloud Model Studio in Singapore. MiniMax uses the international platform and GLM uses the Z.ai general API. These services require their own keys. The app checks the selected key with that service’s model list before allowing a chat. A previously connected OpenRouter key remains scoped to OpenRouter. No provider error or declined plan starts a chargeable chat.

OpenRouter supports both a manual key and [OAuth with S256 PKCE](https://openrouter.ai/docs/guides/overview/auth/oauth). The web callback is https://app.startupbot.ai/auth/openrouter/callback. The originating window must remain open. The session-bound verifier expires after ten minutes. The isolated callback page returns only the authorization code to the requesting tab, which submits it to the Worker for exchange. The Worker checks the issued key and stores it in the same encrypted session cookie as manual entry. Disconnecting clears the local connection. Users can revoke the grant in [OpenRouter keys](https://openrouter.ai/settings/keys).

The native desktop entry in the OpenRouter key row uses a temporary IPv4 loopback listener and saves through the existing desktop credential store. Neither the key nor the verifier is returned to the renderer. The [Antigravity runtime](https://antigravity.google/docs/faq/) handles Google login on desktop. Do not relay desktop credentials to the web app or advertise [Google AI Ultra access](https://ai.dev/connect) without approval.

## Web AI settings

The hosted provider rows and the desktop engines share ProviderSettingsRow. The hosted setup form uses the same key validation and OpenRouter OAuth as the login screen. Only web-capable APIs can be connected here. The subscription and local CLI routes still require a supported desktop runtime.

Settings can keep up to three validated credentials per provider in a browser session. One is active across all bots using that provider. Adding a key keeps the active one in place. Only an explicit switch or replacement changes which credential is billed. A key change rotates the session binding. Extra encrypted cookies are bound to that session, discarded on sign-out and never part of a workspace backup. The first connected service supplies the initial default. Selecting an additional service requires an explicit model selection. Provider and model IDs, never keys, are persisted with a bot or thread. Check both the default and a thread override after reloading. Switching to a different model in another tab must invalidate a stale send. Never fall back to another provider to retry a failed request.

For a release, check both temporary and email sessions, scoped model search, key replacement and removal, refreshed models, chat and logout. Run cloudflare/browser-app/settings.test.mjs with the full browser worker suite.

### Browser-specific checks

- In Simple and Advanced modes, inspect the matching desktop and hosted settings pages. Exercise thread tabs and the Skills library, toggle both back, and reload. Verify search takes you to visible sections.
- A desktop row opens on hover or click, and on touch. Check its close control, the relevant OS installer names and their final download headers. A phone, tablet or unknown platform should offer the desktop downloads page. Never infer CPU architecture from the OS.
- Image and video orders require a confirmed prompt and an active session credential. The server accepts only the provider and model pairs in shared/browser-media.json. Polling a video must never start another order. Leave redirects disabled, never send provider headers to signed clip URLs and keep media out of chat history and backups. Test with fixtures before any explicitly authorized billable order.
- Generated media lives in the current tab. Save results before changing credentials or reloading. The chat usage table does not include media charges.
- Transfers export a workspace snapshot. Import restores a single text conversation as a new thread. Verify limits, ownership, deduplication and preservation of the existing conversation.

## Browser connections

Open Connect apps in the sidebar (on phones open the bot list, then Tools
and Apps). Use the Composio sign-in button or a personal or project key.
A project key uses a dedicated user scoped to the StartupBot workspace.
A personal login uses the selected organization's Composio For You user.
A temporary workspace has a new identity on every new login.

Only the Composio approval page receives the short-lived login URL. The
verifier and scoped account stay in separate encrypted HttpOnly cookies,
bound to the StartupBot login. The link expires in at most ten minutes.
The connector session lasts at most eight hours. Signing out here clears
the browser session. Disconnecting a named account explicitly revokes
that authorization at Composio, including other clients using that account.

To use an app, type @ and its name in a private chat or select Use an app.
Choose an account and describe one operation. Preview shares the request
with Composio for tool discovery and uses the session's default AI model
to propose arguments. Review the exact account, tool and arguments before
confirming. Confirmation lasts five minutes and is consumed before execution.
A timeout can mean an operation already ran. Check the provider first.
Results stay in the panel unless copied. Local MCP processes, native sign-in
helpers and desktop background triggers are separate from this workflow.

## Web conversation parity checks

- Visit as a guest on phone and desktop. Ken has the CEO role. Guest artwork comes from the desktop starter collection. A network address is used transiently for the preview only. It is never a workspace key. Sign in from another network and verify the saved bot ID, title, custom avatar and mascot survive.
- Sign into the same account from two independent browser profiles with separate session IDs. Send a photo in each direction, a mixed photo and PDF batch, and a room photo. Reload, open a thumbnail and fork a conversation. Only explicitly selected photos belong in the gallery. An API-only temporary workspace has no cross-device identity. Old sends without a stored image stay local.
- Verify the shared attachment storage control in Data. Protect recent uploads, clear old attachments on confirmation, and verify another user cannot retrieve a picture. A fork shares the original picture until the last reference goes away. Text export and the portable text snapshot do not transfer the images.
- In a private conversation and a group, reply to an earlier line, pin, react, reload and jump back. Fork a thread and verify the reference points within the fork. Reactions on the web are visible feedback only and never approve an action or spend provider credit.
- On a wide display, open a group in the shared desktop room feed. Start two threads, reply to one, then reload and pin a photo reply. The room's main thread and the second thread must not change. With the first panel open, send another line from a second signed-in device and verify both replies and the photo stay in that panel. On narrow displays check the compact group composer. Hosted personal workspaces do not offer team ownership assignment.

## Browser attachments

On Chrome and mobile WebKit, paste an image and select a PDF, workbook and document. Check that previews share the composer, dismissing a preview restores focus and each remove button affects only its own file. Scans belong to their PDF. Open the photo preview to request OCR. Check the outgoing provider request and reload the conversation. The history cards use the extracted text already retained with the message. They do not keep the original document or scanned pages. A message over the existing history threshold retains its compact size marker.

## Account conversation history

The signed-in clients can read the other workspace on demand. Each service retains ownership of its history, including retention and deletion. Access uses the verified account ID. A guest, a paired computer session and a review account cannot use this bridge. Local-only conversations stay on the device. The native clients open the original browser chat using a fragment containing only a thread ID. The browser resolves it against the signed-in workspace after hydration. Its AI connection must be available on that browser.

For a saved standalone account chat, the web history view accepts a text reply on its latest page after explicit consent to charge StartupBot credits. The named binding delegates to the same account gateway, which checks issuer, membership, history generation and latest turn inside the normal send path. A transient session is removed without signing out other devices. Reuse the send ID on an uncertain result. Threads pinned to a personal phone credential remain on that phone. Never copy provider secrets or restart a running turn.

Deploy the two named service bindings in `account-history.bindings.json` in stages. The keys identify the **calling** Worker. Each value is a service binding for that Worker's existing configuration.

1. Deploy the web Worker with its existing workspace namespace and the exported `BrowserTranscripts` entrypoint. Leave the mobile binding out for this step.
2. On the owned mobile scheduler, bundle `mobile-transcripts.mjs` and export `MobileTranscripts`. The owned gateway's `readAccountTranscript(owner, query)` must reject review instances and any issuer other than the web account issuer before calling `readAccountTranscript(this.ledger, owner, query)`. Bind `BROWSER_HISTORY` and provide it to the mobile service as `settings.browserTranscripts` only for that same issuer. Preserve the review gateway's isolation.
   Expose the private gateway method `replyAccountTranscript(identity,input)` only for the same owned issuer. Delegate to `replyAccountTranscript(this.ledger, mobileOrigin, request => this.fetch(request), identity, input)` from the bundle. Keep the `expectedLast` check in the gateway send transaction. Do not expose either RPC on the review gateway.
   For Business profiles, bundle [createCompanyGateway](../../apps/ai-pilot/opc-gateway.mjs) with the scheduler's SQLite adapter and the verified account client. Instantiate it once per owned ledger as `createCompanyGateway(ledger, settings, GatewayFault, accounts)`. Expose its `companyProfile(identity, input)` on the owned issuer object for `MobileTranscripts.company`. Set `settings.businessProfiles` to `verified-owners` to enable profile management for verified accounts. Keep paid work admission separate. Call `sweep()` from the existing cleanup alarm.
   Before making Settings available, confirm that `discover` returns the account's current history generation and profile capability. Test the profile form and both exports as a verified free user and after paid access ends. Verify that switching accounts or erasing account history invalidates open edits. Keep the binding private and preserve the existing review gateway.
3. Verify the companion endpoint with two isolated accounts. Bind `MOBILE_HISTORY` to the web Worker. The web client displays the history control when this binding and a verified account are available. Release compatible native clients only after both directions pass.
4. Verify photo bytes, a refused request from another account, session revocation during a read, deletion and pagination. Use synthetic documents and isolated traffic. Restore the earlier client and Worker versions in reverse order to roll back. No database migration or workspace deletion is required.

## Account services for the hosted app

The live configuration also requires the StartupBot Accounts service to export
`ReferralPortal` and serve `/account/referrals`. Check these before deployment.
Keep the existing Accounts deployment when updating the web client. A checkout
without those routes cannot replace Accounts. Verify sign-in, sign-out and
referral navigation with a separate QA account after promotion.
