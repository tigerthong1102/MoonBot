# Messages attachment scanning

The Messages Worker runs a content policy before publication. It checks the name and file prefix, inspects decoded PDF and Office bytes across part boundaries and requires the declared length. It rejects recognizable active PDF objects, macro and embedded-object markers, and ZIP containers with unexpected names or missing common Office entries. This is a conservative filter. The policy does not fully parse or decompress Office containers, interpret PDF objects or guarantee that content is safe. Ordinary documents with matching markers can be rejected.

## Private antivirus deployment

Apply the Inbox migrations through `0037_inbox_security.sql` before the Worker. The migration adds receipt and quarantine fields to both storage formats. Existing attachments are checked lazily when first requested. No third-party submission API is used.

With **all three** scan settings absent, only the built-in policy runs. In particular, a fresh install without a scanner has no signature-based detection. Configure the following together to require a scan.

| Worker setting | Value |
| --- | --- |
| `INBOX_SCAN_MODE` | `required` |
| `INBOX_SCAN_URL` | A static HTTPS URL ending in `/scan` on the operator's private service |
| `INBOX_SCAN_TOKEN` | A secret shared with the bridge. Generate at least 32 random bytes and encode as hex. |

The URL is deployment configuration. Keep it independent of user input. Any incomplete configuration rejects new scans. The Worker sends decoded bytes, length, a random request ID and bearer authentication. It does not forward the name, conversation ID, sender, cookies or caption. The service sees the file contents. Restrict operator access, disable body and authorization logging, and assess retention and data residency before enabling the service.

1. Run a supported ClamAV and FreshClam in a restricted environment with memory, CPU, disk and network limits. Keep the bridge and daemon on the same host and timezone. Use an owner-only Unix socket. Never expose the clamd port. Restrict temporary files to the scanner and leave sample submission disabled.
2. Set `StreamMaxLength 105M`, `MaxFileSize 105M` and `MaxScanSize 150M` or larger for the 100,000,000 byte upload limit. Enable archive, PDF and Office inspection, `AlertExceedsMax yes`, `AlertEncrypted yes` and `AlertOLE2Macros yes`. Validate these settings on the installed version. The bridge cannot detect that an operator disabled an engine feature. Use automatic signed updates, reload clamd and monitor the database timestamp.
3. Inject `CLAMD_SOCKET` and `INBOX_SCAN_TOKEN` into a dedicated unprivileged Node 24 process and run `node inbox/scanner/server.mjs` from the control-plane directory. It listens on loopback port 8789 by default. Expose only POST /scan through a trusted authenticated HTTPS proxy. Restrict ingress to the Worker, disable buffering to disk and caching, preserve request headers, support streaming up to the upload limit and allow a 45-second Worker deadline. Never use a public sample-sharing endpoint.
4. In an isolated staging environment, verify a clean transfer, the harmless EICAR test file, encrypted archives, an unavailable daemon and an expired database before enabling required mode. Test a real 100 MB transfer against the chosen proxy and the Worker's CPU and subrequest limits. Monitor aggregate status counts, latency, queue saturation and signature freshness. Scale capacity before rollout. The reference bridge admits two concurrent scans and returns 503 on overload.

## Verdicts and recovery

A clean verdict requires a complete byte stream, a matching request ID and HTTP 204. A detection returns 422 from the bridge and 415 to the sender. Staged multipart objects and previously stored attachments with definitive denials stay quarantined. Single-request denials create no post. A timeout, redirect, unknown verdict, mismatched ID, stale database (over 72 hours) or authentication error fails closed with 503. Restore the service and retry with the same upload identity. Keep required mode set through outages. Removing all three settings disables antivirus for subsequent scans.

Positive antivirus receipts are reusable for 24 hours for the same immutable attachment. Local policy receipts never count as antivirus results. Downloads, inline previews, stickers and audio playback use the same gate. The Worker checks access on every stored page. Deleting a post removes its retained attachment. The existing daily cleanup also removes incomplete uploads older than an hour.

Inline skills are inspected at submission, when saved and on SKILL.md download. Existing text records, files already downloaded by a client, and content copied to other services cannot be recalled by these checks. A clean scan does not authorize a bot to execute instructions, install plugins, reveal credentials or spend money. Keep agent permission checks and explicit installation controls independent.

Run `pnpm control-plane:test` from the repository root for bridge protocol and Worker regressions. The automated tests use a temporary local socket and synthetic data. They require no production credentials or antivirus installation.

## Design references

- [OWASP file upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) covers layered validation, authorization, size controls and private scanning.
- [ClamAV daemon protocol](https://docs.clamav.net/manual/Usage/ClamdProtocol.html) describes INSTREAM and VERSION. [Signature management](https://docs.clamav.net/manual/Usage/SignatureManagement.html) covers database updates.
