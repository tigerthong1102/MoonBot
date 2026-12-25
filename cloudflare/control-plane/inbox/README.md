# StartupBot personal and group inbox

This worker serves the inbox in all 19 StartupBot app languages at its HTTPS origin. It has a dedicated D1 database, email OTP sessions, and static browser assets. On desktop, the sidebar and application menu open chat inside the StartupBot window. The panel loads the configured HTTPS origin in a sandboxed view with a separate persistent session. Use the back link to return to the bot. In the pilot desktop, Settings → Your account uses the same session as Messages. The first verified email OTP creates the account. Later sign-ins reuse its identity, and signing out from Settings also signs out of Messages. The web browser keeps a separate session.

The open inbox uses session-authenticated WebSocket change notifications. The app retrieves content using its regular membership-checked API and polls when the connection is unavailable.

## Private and cloud chats

See [Private conversations](PRIVACY.md) for device verification, key loss, local AI Twin drafts, file safety and optional R2 storage. The server-side messaging and file-processing features below describe cloud chats unless stated otherwise.

## Invitation delivery and notifications

Apply Inbox migrations through 0043 before publishing this Worker with its assets. The address picker defaults to English and supports the 69 registered invitation languages. For a verified account its saved Inbox language takes precedence. Group invites use that preference per recipient. Trusted members who join immediately skip the pending invitation email. Delivery is limited to one attempt per address per day across guests, members and Twin invitations. Do not replay an ambiguous provider result.

Only the verified sender handle and server-controlled links appear in the template. The email contains a CID logo and an iOS App Store QR code. The conversation URL carries a room ID. Opening it still requires signing in with an invited account and accepting any pending request. The browser offers **Open StartupBot** when installed. Twin requests without an existing room open the exact sender search.

For verified links, use the same HTTPS host for BETTER_AUTH_URL, STARTUPBOT_INBOX_ORIGIN and the iOS STARTUPBOT_INBOX_HOST build setting (host only). Set INBOX_APPLE_TEAM to the signing team ID and INBOX_ANDROID_CERT_SHA256 to the uppercase colon-separated Play signing certificate digest. Verify both /.well-known association documents from the public host. Enable Associated Domains and Push Notifications on the Apple app ID and provision signed builds accordingly.

Mobile registration requires a verified Inbox session and OS notification access. Open Messages on each device once with the updated client. The Inbox Worker needs its own APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID, APNS_PRIVATE_KEY, APNS_ENVIRONMENTS and/or FCM_SERVICE_ACCOUNT for the configured mobile project. Use sandbox APNs for debug builds and production for distribution. Keep private keys in Worker secrets. Native providers are optional and missing credentials leave the ordinary inbox available. Session expiry, sign-out, muting and membership removal suppress future delivery. Registration is capped at eight active devices per account. Lock-screen alerts contain a generic localized label and opaque room ID. The server consumes each queued alert once, so a failed provider call can result in a missed OS banner. Signed-in clients still synchronize the conversation on reconnect.

Enable **Notifications** in Message settings on desktop or web. Desktop checks for changes every 15 seconds while the local app runs. Browser alerts require a running tab and browser permission. Check all routes using isolated accounts, including a signed-out user, a suppressed address, an unrelated account opening the same link, and a muted conversation.

## AI Twin conversations

Apply migrations 0032 through 0034 in order before serving this Worker and its assets.
A confirmed pairing or a saved reply profile activates the owner's derived
`@AITwin.username` address. Unconfigured and paused Twins do not receive a draft.
An explicit invitation uses the recipient's existing opt-out, block and cooldown
controls. Grant selection, disclosures and paid attempt limits still apply.
The separate Twin text allowance starts at 20 per 24 hours across senders.

In an active direct conversation with someone else's AI Twin, recording a single
voice message on iPhone can fill an empty caption with an on-device transcript.
This requires a local speech recognizer for the selected language. The sender
reviews, edits or clears the caption before sending. The Twin processes the
caption as a regular text question under the owner's existing rules and limit.
An audio file alone does not trigger an automated reply. Cancelling transcription
leaves the recording available for playback. No audio goes to a transcription
service.

Open **My AI Twin** or address your own handle first in the composer. Review the
exact recipient and outgoing lines before sending. To supply your own questions,
put each line in quotes or on a new line after the address. Only a registered
recipient can receive a task. A first contact must accept the introduction.
Each task lasts at most 24 hours. A clear reply can advance up to three prepared
questions. One fare response can use owner-provided text or a calculation from
an approved base fare and price per kilometre. No location or payment details
go to a third-party service. Live taxi quotes and bookings are unavailable.

The owner can stop a task or send a single reviewed response to the most recent
request. A manual message takes over. The worker checks the actor, recipient,
current request, membership, blocks and policy on each transition. No turn from
a task is eligible for a paid provider or another automated Inbox grant.

## Request safety

Apply Inbox migrations through 0037 in order before serving the corresponding Worker and assets. Retain the compatible Worker and data when rolling back client assets. Restoring the older Worker also removes protection for new attachments and reports.

**Report spam and block** sends no message or file data. Only the account IDs, time and pending status are recorded. The daily retention task removes reports older than 30 days. On a pending private request the recipient can dismiss the report bar across devices. This only hides the shortcut. Reporting and blocking stay available under More. Two separate recipients reporting pending requests in a rolling 24 hours surface a warning on pending requests even if previously dismissed. Three such reports in 24 hours or six in seven days pause new outreach and keep the warning visible while either limit holds. Limits expire automatically as reports age. Each reporting account counts once per sender. A warning is a precaution, not a verdict. The client receives only its own display state. Reporting an existing conversation blocks that person without contributing to this threshold. Existing accepted conversations remain usable with other people. The restriction applies only to new human contacts and invitations in Messages. It does not suspend sign-in, AI subscriptions, provider access, device pairing, routines or local workspaces. Existing privacy rules for this pair still apply to automated replies inside shared chats. Review aggregate volume and false reports before changing the thresholds.

New private contacts and room creation with invitations share limits of four attempts per minute and twelve per day per sender. Each distinct address in a batch also consumes one recipient slot. New contacts, Twin outreach and individual group invitations draw from a shared allowance of 12 slots in ten minutes and 24 in a day, per sending account. Attempts count even if a subsequent check fails. Short and daily windows reset independently. Existing conversations remain usable. Guest email notes and introductions reject common disguised links and some explicit credential requests. This filter is heuristic and cannot recognize every language or scam.

The database rejects a sixth identical post in 30 seconds in one conversation, and the fourth distinct conversation receiving the same long or link-like post within ten minutes. Text, skills and tasks are checked per kind, using SQLite case folding and trimming. Bots share the sending account's allowance. Replaying an accepted message ID does not create a second post. The check uses retained posts and records no separate content log. Deletions, edits to the text and coordinated accounts can evade repeat detection. The limits are local product choices. Monitor false positives before changing them.

The design draws on [Telegram's limits on unsolicited messages](https://telegram.org/faq_spam), [Messenger's controls for unknown senders](https://about.fb.com/news/2021/12/metas-approach-to-safer-private-messaging/) and [WhatsApp's warnings about unknown contacts](https://about.fb.com/news/2026/12/introducing-scam-alert-on-whatsapp/). Administrators can review the number of recent pauses without exporting identities or content.

```sql
SELECT count(*) AS paused_senders FROM (
  SELECT sender FROM inbox_spam_reports
  WHERE unsolicited = 1 AND created >= (unixepoch() - 604800) * 1000
  GROUP BY sender HAVING count(*) >= 6 OR sum(created >= (unixepoch() - 86400) * 1000) >= 3
);
```

## Use

The operator sets the initial testers in the INBOX_PILOT_EMAILS secret, using a comma-separated list. Invited guests can also sign in. On desktop, use **New group chat** in the app sidebar. Enter one verified account email or exact `@username` for a private conversation. Use **Send invitation** for explicit email delivery. **Open conversation** alone will not send email. Enter a group name to start a group with up to eight email addresses. The chat opens beside the StartupBot sidebar. The same dialog creates a bot group when you select bots. The chat web view also supports direct and named group creation from **New conversation**.

Opening an existing direct conversation returns its room, including when both people start it at once. A first contact can send one text of up to 500 characters. The service rejects common web links in this message. The recipient can accept, decline, block or report spam. Until they accept, files, bot actions and further messages are unavailable. A group invitation requires acceptance before reading or posting. The optional server setting `INBOX_TRUSTED_ROSTER` preserves instant joining for legacy flows only when both email addresses are explicitly listed. Leave it unset for public use. The pilot login list does not enable instant joining. A group owner can invite up to 19 other people. For a new address, the sender can select the invitation language. It defaults to English. The server provides the entire message. The service sends one invitation email per recipient per 24 hours. It includes a link to stop future invitation emails. The guest verifies that same email address within seven days and accepts the invitation. A forwarded invitation gives no room access. Invite responses are generic, including when the address cannot be added.

Each member sees new posts from the moment they join. The recipient of a private request keeps the initial message on acceptance. Every group has the same roles and controls. The owner can appoint or demote administrators, transfer ownership to an active member and close the room. Group administrators can invite by email, rename the group, approve or decline join requests, restrict or restore posting, remove members, ban or unban members and delete member posts. An administrator cannot moderate the owner or another administrator. Members can remove their own posts. In announcement mode only the owner and administrators can send messages or files. A posting restriction survives leaving and rejoining. Bans also prevent rejoining from an invitation.

Registered members see invitations, controls and system labels in their own app language. The web inbox restores the verified account’s language at sign-in. Messages, group names and filenames retain their original text.

A group member who can post may invite a bot from their local StartupBot workspace. The selected bot is bound to the verified account. The owner and administrators can remove it. A member starts a discussion by choosing two invited bots and entering a topic. Each bot replies once through its owner's configured provider, with the second receiving the first reply. Both owners keep Messages open on their computers. Each bot can claim up to eight turns in 24 hours. Each user can start up to eight discussions in that period. A round expires after ten minutes. The bot receives the topic and previous bot reply. Its chat history, files and tools are outside this text-only discussion. Model provider usage may incur charges.

### External chat groups

**Create group** starts a separate conversation, without copying the private chat or changing a work bot team. In **Conversation info**, an owner or administrator can invite an email address, `@username` (person and their Twin), or `@AITwin.username` (Twin only). The owner of a named Twin sees the invitation and must accept. In a Twin-only membership the account supervises its Twin but cannot post as a person or become an administrator. A regular member can also add their own named Twin. Removing a Twin ends its delegated access. Bans on the member apply to their Twin too.

New groups start private. Members can share an existing invitation. Managers can create, renew or revoke a private link, which lasts seven days. Anyone with a valid link can sign in and join, subject to blocks, bans and capacity. A manager can require approval. Existing approval choices are preserved. The owner can turn on **Public group** under **Group settings and permissions**. People who search Messages can then find the title, member count and join link. Switching visibility invalidates earlier links. Search results never include message history.

### AI Twin conversations in a group

The address is `@AITwin.username` and follows the owner's username. Older `@Twin.username` mentions remain valid. An invitation grants no inference, history sharing or spending permission. Each owner pairs their own desktop and approves a group assignment and provider. In a group with three eligible Twins, open **Conversation info → AI Twin** to see the providers and opt in. All three owners must approve the same participants. Keep each desktop online.

For up to ten minutes, an ordinary text post by a participating owner can start a conversation. Greetings, introductions and short questions get one turn per Twin. Open discussions and longer topics allow up to two turns each. After the first three replies, a Twin can end the exchange quietly if there is nothing new to add. A repeated answer can also stop the exchange. An addressed question uses the single-recipient path. Other posts, files, commands and topics over 700 characters do not start automatic turns. Each provider receives the topic and the preceding reply. With a history-enabled assignment and separate permission from each contributing author, the provider can also see that author’s earlier replies in the current round and approved recent text. A new discussion does not inherit the other Twins’ past replies. While a round is active, further posts remain visible in chat but do not start a second round. The existing signed budget and approval limits still apply. **Stop discussion** clears consent. Changing membership, removing a Twin or revoking a grant interrupts the exchange. Assistance is text only. A desktop confirmation for a sensitive request concerns generating or publishing text and cannot authorize payment or booking.

### Discussion hosts

The group creator starts as host. The host connects related points, brings tangents back to the question and makes room for another voice. The assignment grants no access to additional history, administration, spending or tools. A host badge never starts a model call. The normal invitation, signed grant, approval, budget and turn limits still apply.

In Members, open the participant menu to appoint a host or moderator. An owner can assign a member or a writable bot. An admin cannot replace the owner or another admin as host. A moderator can take the next turn as host but cannot remove participants or read hidden content. Stepping down keeps the account in the room. Without an explicit assignment the next willing active owner, admin or moderator takes over. Leaving as the actual group owner still requires confirming the successor. The picker lists eligible admins before moderators.

When no host remains, each account can vote for an active candidate in Members. Changing a vote replaces it. A candidate needs more than half of the unmuted active accounts. When the roster changes, check the current host and vote again if needed. An election never transfers group ownership.

Agent integrations can use `bindInboxHostAction` in `shared/inbox-host-action.ts` with a trusted approval callback and authenticated fetch. Resolve the room, account and current bot ID or Twin stamp from the session. Show the exact assignment, resignation or vote to the owner before approving. The bound request can run once. All agents for an account share its vote. An agent cannot use this tool to promote someone, transfer ownership or change its own permissions.

Apply inbox migration 0044 before deploying the Worker. Clients without discussion host support can continue using their existing generation protocol.

### Message settings

Open the gear in Messages to set text size, chat width, list previews and a background separately for **Direct chat** and **Group chat**. Open **Conversation info → Conversation settings** to override individual choices for one conversation. **Default** inherits that choice from the chat type, then from the app. **Reset** clears only the selected conversation or type. Hiding list previews also hides drafts in that list.

Settings are private to the signed-in account on this device. A chosen background photo is resized locally and stored in the browser's IndexedDB. It is never sent to other participants. Changing a group’s appearance affects only your own view.

### Writing and sending

The desktop pane and the iOS and Android web views load the same Messages assets. Search in Messages finds conversations, filenames and messages across active chats within the retention period. Selecting a result loads older posts as needed and opens the match in the conversation. Hidden, cleared and expired messages stay out of the results. Enter an exact email address or @username and choose **New conversation** to start a direct chat. Typing a search never sends an invitation. Email invitations require an explicit choice. Choose a message’s menu to copy or quote it. On touch screens, tapping the text opens the menu and swiping it right inserts an editable quote. A quote is part of the new message text. It does not grant access to the original message.

Send moves ordinary messages and files into a per-conversation queue. The spinner shows an upload in progress. Multipart percentages count accepted bytes, including parts from a previous attempt. A check means the server accepted the post. It does not indicate that someone read it. The server includes a client nonce only on the sender’s own posts so the client can match an arriving post even if the upload response was lost. Retrying reuses that nonce. A failed file holds the rest of its batch, including its caption. Dismissing the failure discards the unsent remainder of that batch. Separate text messages go out in order without waiting for uploads. They can arrive before a file sent earlier. A server echo stops outstanding retries of the same post. First-contact and AI consent flows retain their existing submission checks.

Unsent drafts and unsubmitted attachments stay in memory while switching conversations. Pressing Send saves a file batch and its caption together in this device’s IndexedDB before uploading. Standalone text stays in memory. The file data, nonce and multipart manifest are removed after confirmation or dismissal. An expired session pauses uploads until the original account signs in again. Explicitly signing out in Messages or losing membership clears the corresponding queue. If device storage is unavailable the user is asked to keep Messages open.

Desktop, iOS and Android check a Secure, host-only pending flag on startup. It contains no account or message details. When present they load the recovery script in the Inbox session without opening a chat. Opening Messages also checks for pending work. Recovery requires a valid session for the original account, active posting access and the same membership boundary. The server reports accepted parts and the client resends missing parts under the original nonce. A single-request file restarts from the beginning if interrupted. No upload runs while the app is terminated. If storage was cleared, the file must be selected again.

The emoji picker remembers recent choices and up to 12 custom stickers per account on this device when local storage is available. It converts PNG, JPEG or WebP images of up to 10 MB to static PNG stickers with a maximum side of 160 pixels. Selecting a sticker stages it. Pressing Send uploads it as a regular file under the same quotas and access rules. Recipients see stickers inline. The sticker endpoint checks membership and accepts only sticker filenames with a static PNG at most 160 × 160 and 128 KiB. Supported raster images load inline near the viewport. Tap a photo to enlarge it and tap again to return.

Press and hold a message on mobile, right-click it on desktop or focus it and press Shift+F10. The menu adapts to the message type and group permissions. Emoji shortcuts prepare quoted replies. Pins identify a single message in this session for the current account and room. Select multiple items to copy their text or prepare a forward. Choose **Forward** in chat or **Share** in the personal library, select an active conversation and confirm with **Send**. Cloud items travel by ID. The server copies short messages and saved content into posts and reuses the original storage for attachments. Deleting or expiring the original attachment retires its references. Downloads still require confirmation.

Between encrypted chats, an updated client verifies the message and seals the original attachment key and part binding for the destination devices. The destination needs an updated client to read these forwards. A cloud file sent to an encrypted chat still needs local preparation and encryption. Encrypted conversations only offer encrypted destinations.

The username editor also accepts separate optional public names for the person and their AI Twin. Chat labels prefer these names and fall back to handles. Mentions and invitations keep using the registered addresses.

Choosing files switches the message field to an optional caption. The outbox sends the files in order followed by the caption as a text post. Tap a PDF to browse and enlarge its pages. Plain text, CSV and Markdown open as inert text up to 512 KB. For documents up to 1 MB, the browser can render a first-page or text thumbnail on this device when the message approaches the viewport. Desktop can reveal an available original or saved file in the system file manager for the current session. On macOS, Share and Open with Preview retrieve the attachment through the signed-in Inbox session and use a private temporary copy. Shared documents use the native share sheet on iOS. The user chooses any destination.

In a group with two eligible bots, **Use message draft** copies only the text into an editable discussion topic. Review it before starting. Each bot gets the topic and the second gets the first answer. The request asks for one to three sentences and uses a 512-token output budget on drivers that support it. Opening a file or preparing a topic does not start inference.

Long drafts reveal an expand button. The same editor keeps its selection and attachments while expanded. Return inserts a line break on touch devices or in the expanded editor. Use Send to submit. In the compact desktop editor, Enter sends and Shift+Enter adds a line break.

Markdown files can be sent intact at the normal file limit. On a staged .md or .markdown file, **Chia sẻ dưới dạng skill** sends its UTF-8 text to the open conversation as a skill. The editor accepts up to 8,000 UTF-16 code units, including multibyte text. Other staged files and the current draft are preserved.

In the message menu, **Use skill** appears above **Save as file** or **Download** and adds one private copy per source message to **Skills library → Personal**. This works for inline skills and valid UTF-8 SKILL.md shares up to 64 KiB. The same library is available from Messages and the desktop Skills library. Right-click or press and hold a message to download the file separately. Importing a private copy into a workspace requires a separate action and leaves the skill disabled for review. Accepting a task creates a private task that the recipient can mark complete.

A trusted agent host can bind `bindInboxAgentAction` in `shared/inbox-agent-action.ts` to one visible post. Resolve the owner, agent and room from the authenticated session and roster. Bind the post selected by the owner, an explicit permission check for that action, and a same-origin authenticated fetch. Give the agent only the resulting argument-free tool. A message, attachment or model response cannot supply consent. An authorization to download a skill, plugin or attachment does not grant permission to add a skill to Personal, run it, or read the private library.

The tool posts to `/api/saved` with the verified owner in `x-inbox-sender`, the room ID, post sequence, action (`use` or `download`) and the agent's bot ID or current Twin invitation stamp. The service checks the active member and agent seat for this message. A mute limits posting. Removal, a ban, a stale Twin invitation or hidden and expired messages prevent access. Existing personal copies remain private to the owner.

In a verified end-to-end encrypted conversation with private R2 storage enabled, members can attach up to 1 GB (1,000,000,000 bytes) per file. The limit for cloud chats and D1-only deployments is 100 MB (100,000,000 bytes). For Markdown files of at least 2 KiB and other files of at least 128 KiB the app uses lossless gzip during upload when it saves at least 5%. For large multipart uploads the app compares a sample using Brotli and gzip, then compresses off the UI thread when Brotli wins. The file hashes are always over the original data. Compressible consecutive parts can share one request. If the sample does not shrink, files that fit one raw batch go directly in one request. Larger files probe each upload group separately. Groups that still do not shrink send up to four consecutive raw parts in one request. The uploader allows up to four concurrent raw batches, three for larger compressed batches and two when the connection reports data saving or a slow mobile network. A capable Worker publishes with the last verified batch and confirms it in the response. Older Workers and interrupted finalization use the separate completion request. A transient connection failure retries the same request up to twice. Each part is verified against its position and SHA-256 before publication. Retrying a staged upload sends only its missing parts. Quotas and displayed sizes use the original bytes. Each account can upload up to 20 retained files totaling 200 MB per rolling 24 hours. The internal pilot reserves up to 300 MB of raw attachment data in total. Uploads are published after all parts arrive. Uploads up to 3 MB that fit in a single request reserve storage and publish in the same database transaction. The daily cleanup reclaims incomplete uploads older than an hour. Downloads require current membership, respect the join boundary and expire with the post. The app asks before downloading and fetches inline previews automatically for images and stickers. The Worker checks the decoded attachment before publication. Each account gets up to 30 publication attempts and 150 MB of upload inspection per minute, separate from retained file quotas. [Configure private antivirus scanning](scanner/README.md) for signature checks and quarantine. Without a scanner the Worker applies its built-in policy only. Always verify the sender before opening unexpected files.

Record a voice message from the conversation composer. Stop to preview the clip, remove it, or send it with the same attachment limits. Recording stops after one minute. Members can play and download the clip from the conversation. On a compatible desktop, the separate dictation button uses the workspace's existing speech engine and inserts the words into the draft before sending.

Legacy email chats and private email groups can show members’ addresses. Groups that have been public or accepted named invitations use handles for other members. New private contact chats use the peer’s username. Messages become unreadable through the service after 30 days. A daily scheduled job deletes expired posts. Removing a person or closing a room cannot recall downloads or saved copies. Recipients can delete their saved copies. The service reads plaintext to serve authorized users. It provides no end-to-end encryption.

Run `node scripts/verify-inbox-transfers.mjs` from the repository root with Electron installed to test recovery across two isolated Electron processes. The test intercepts the Inbox origin locally and checks the remaining bytes, caption, pending indicator and publication response.

## Configure a StartupBot environment

Use a StartupBot-controlled Cloudflare account and a verified email sender. The worker needs a D1 database bound as DB and Cloudflare Email Sending bound as EMAIL. The included config names a new database and contains no production IDs. Record the dedicated D1 database ID in the environment's Wrangler configuration. Give that environment its own strong random BETTER_AUTH_SECRET, set BETTER_AUTH_URL to the exact public HTTPS origin without a trailing slash, and set EMAIL_FROM to the verified sender. Restrict the sending binding to that address. Include these runtime variables when deploying the worker and its assets.

From cloudflare/control-plane, use the inbox config for every command. For example, these commands verify packaging and migrate a local database.

```sh
pnpm exec wrangler deploy --dry-run --config inbox/wrangler.jsonc
pnpm exec wrangler d1 migrations apply DB --local --config inbox/wrangler.jsonc
pnpm exec vitest run test/personal-inbox.test.ts
```

For a live environment, apply inbox/migrations to the dedicated remote D1 database, deploy that environment's worker and assets, and verify OTP delivery and revocation with separate consenting test accounts. For the desktop, package the HTTPS origin as extraMetadata.startupbotInboxOrigin, set STARTUPBOT_INBOX_ORIGIN in its launch environment, or set origin in inbox-service.json under its Electron user data directory. Restart the updated app. The menu item lives in the StartupBot menu on macOS and the File menu on Windows and Linux. Unconfigured builds keep the inbox entry hidden.

The iOS and Android Settings screens link to the Inbox when their build supplies `STARTUPBOT_INBOX_ORIGIN`. Set the Xcode build setting of that name for iOS. For Android, supply the environment variable or the Gradle property `startupbotInboxOrigin`. Mobile keeps the Inbox email session in the app's web view and relays interim text from the same native dictation used by its regular composer.

For internal packages, set the GitHub Actions repository variable `STARTUPBOT_INBOX_ORIGIN` to the canonical HTTPS origin (no path, credentials, query or fragment), then dispatch Internal package verification for the intended platforms. Leave it unset to omit the packaged service. The build checks the value in each Electron app.asar, the staged Android APK and AAB resource tables, and the zipped iOS simulator apps and device archive. This setting is independent of the mobile sign-in origin and Inbox Worker flags.

Verify the downloaded build with a fresh profile and no launch overrides. Open the Inbox from the desktop menu or native Settings, sign in with a consenting test account, then confirm the expected account and enabled reply modes in the authenticated Inbox. An unsigned iOS device archive still needs signing and installation for that check.

The inbox uses its own OTP identities. It does not contact any upstream account or relay service. Operators must manage database access, backups and their retention separately.

### Internal desktop organization example

Run `node scripts/testing/organization-email-example.mjs` from the repository root. In StartupBot, open Settings → Account → Organization, choose work sign-in and enter the loopback address printed in the terminal. Use `employee@example.test`. The terminal acts as its test mailbox. Enter the eight-digit code in the same settings panel. Disconnect the demo organization in Settings and stop the terminal process when finished.

The example keeps one enrollment in memory and grants no model access. A managed portal that advertises `capabilities.desktopEmailOtp` must verify membership and bind the emailed challenge to the pending device before approving enrollment. Portals that support browser approval continue to use their existing flow.

### Checking Messages translations

The Inbox uses the app catalogs for enabled languages. The files in
`localization/messages` are preview translations of the full Messages
catalog, including privacy, AI Twin, voice and shared desktop actions, plus
mobile navigation. The asset builder and preview validator both read
`catalog-keys.json` for shared controls and email-only exclusions.
The app language picker and the mail service use the shipping list.

Run `node cloudflare/control-plane/inbox/prepare-assets.mjs` from the repository root.
Then run `python3 -B scripts/l10n/messages.py --export <empty-directory>`.
The export contains an Inbox script for an isolated browser fixture and two
iOS string catalogs for compiler checks. Keep those files outside public assets.
A missing key, a changed English source, or an invalid placeholder fails validation.

Test voice messages with a sample audio stream. Check that Cancel releases
the stream, Stop leaves a draft, and Send produces a playable copy for the
recipient. For dictation, check the original text after cancellation and
ignore late results from an earlier recording. Native speech recognition
depends on the device's languages and permissions.
