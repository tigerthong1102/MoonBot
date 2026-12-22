# Private conversations

## What the lock means

The updated Inbox offers end-to-end encryption by default when people create a direct chat or a group. The desktop sidebar also requests it for new conversations with people. The membership invitation travels separately. Someone with an invitation must sign in, accept and open the room before receiving private content.

Compare the whole security code and each person's devices over an independent, trusted channel. Include every participant in that check. Do not confirm unfamiliar devices even if the code is identical. Every sender must confirm the list on their own device. Changes to membership or devices pause sending until the list is verified again.

A lock beside a message means this device authenticated the sender's signing key against a previously verified device list and decrypted the message. Attachments are authenticated on download. A missing key or failed verification leaves a placeholder. No automatic plaintext retry is available.

The cloud chat label marks server-readable conversations, including existing rooms, direct Twin chats, bot rooms and older clients that never requested encryption. An eligible room owner can select the label to encrypt future messages permanently. This leaves old messages and existing copies as they were. Review active bots, Twin permissions, open transfers and pending tasks before upgrading. An upgrade never erases a record.

## Device access and AI

- The account holder can read on the original devices, search loaded messages locally, reply, copy, save files, delete messages under normal membership rules, forward to other verified rooms and export a readable chat transcript on the device. A saved copy leaves the protection of the chat. People who previously obtained a copy retain it.
- A new device gets future messages after verification. It cannot unlock prior messages addressed only to other keys. Keep the original devices and export important history before clearing app or browser storage. Logging out ends the device session. It does not erase its local keys.
- On desktop, choose **Draft with my AI Twin** on an individual verified text of up to 1,000 characters. A native review shows the exact text, model and destination. Only a loopback OpenAI-compatible provider on the owner's computer is eligible. Check the configuration of that provider, including any forwarding or logging it performs. The local service's existing Twin settings and approval checks still apply. The result appears as an editable draft. Only the user sends it.
- Private rooms have no automatic cloud Twin replies, hosted agents, skill execution or server-side content search. Blocking and spam reporting retain sender and timing controls. Identical-content filters cannot compare private texts. The server cannot scan private file contents. Clients apply file type and content checks before encryption and after decryption. These checks do not certify that files are safe. Configuring the server scanner disables private file transfers, including on configuration failure.

## Data flow and limitations

Each installation uses non-exportable Web Crypto P-256 keys in IndexedDB for each account. Only public keys are registered against live, verified sessions. The application uses the repository's pinned jose library for [JWE](https://www.rfc-editor.org/rfc/rfc7516.html), [JWS](https://www.rfc-editor.org/rfc/rfc7515.html) and [JWA](https://www.rfc-editor.org/rfc/rfc7518.html). Each message uses AES-256-GCM with a fresh content key wrapped via ECDH-ES+A256KW per verified device. ES256 authenticates the envelope, room, author, nonce, device list and part count. The Worker checks membership and the exact device list again in the write statement. Duplicate submissions reuse their original packet.

An attachment has its own random key carried inside the encrypted envelope along with the filename. Each 512 KiB part is a compact authenticated JWE with the delivery identifiers and part position in the protected header. The client keeps the pending encrypted batch on the sending device for recovery. A reload asks which parts have arrived. Incoming images and voice clips load near the viewport. Other files open on demand.

The service still handles account identifiers, public keys, membership, room titles, invitation addresses, delivery identifiers, timestamps, approximate sizes, device tokens, moderation data, ciphertext and operational logs. Never promise anonymity, absolute security, or an exemption from lawful requests. Handle authenticated requests according to applicable law, retention and preservation requirements with legal counsel. Disclose the technical limits of the data actually held.

This is an application protocol using standard components. It has no independent protocol audit, key transparency service, forward-secret message ratchet, key escrow or cross-device history recovery. A compromised device, malicious client update or altered web client can access plaintext. Independent review of key verification, session lifecycle, distribution trust, metadata and backup behavior is important before broad rollout.

## Operations and storage

Apply all Inbox D1 migrations through 0040 before uploading matching Worker and web assets. Test the new code with isolated accounts. Older clients cannot write to protected rooms. Preserve the encryption and deletion guards on rollback. Roll back to a compatible client or keep affected rooms read-only.

- The default stores each file once in D1, with the large ciphertext segment decoded to binary. Additional recipients require a wrapped key each. A 50,000,000-byte file has 96 parts and about 50 MB of payload plus headers, indexes and database overhead. Keeping the Base64 representation would use about 66.7 MB for the payload alone.
- To move large private parts to object storage, bind a private R2 Standard bucket as INBOX_MEDIA in the target worker environment. Keep public access off. Do not remove the binding while linked objects exist. Parts under 64 KiB and previously stored D1 data stay in D1. The migration does not create cloud resources. Compare [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) and [R2 pricing](https://developers.cloudflare.com/r2/pricing/) against actual storage and requests.
- Delivery requires active membership and a visible message. Deleting a message for everyone revokes reads and queues its object IDs for the scheduled sweep. Room expiry and abandoned uploads use the same cleanup path. Unpublished parts expire after one day. The normal history window is 30 days or the shorter room limit. A failed object deletion remains queued. Monitor scheduled runs and the size of inbox_sealed_cleanup. Physical deletion, backups and retention obligations have separate lifecycles.
- Each account can register up to six distinct active devices. Private uploads are limited to 480 part requests per account per day, including retries. The 50 MB per-file limit still applies. A completed part is reused on resume. The application checks room revisions before fetching the message page again.

Run pnpm inbox:assets, pnpm test and the TypeScript check from cloudflare/control-plane. Include the physical-device and two-account checks in the rollout review. Use only synthetic, non-sensitive files. Verify receipt after reopening, a changed participant list, rejected plaintext, a large interrupted transfer, removal of access on deletion and the configured scanner policy.
