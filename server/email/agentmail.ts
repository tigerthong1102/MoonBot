import { z } from "zod";
import type { AGENTMAIL_CONSENT } from "../../shared/email.ts";
import type { TEXTING_TERMS } from "../../shared/imessage.ts";
import { HELD_SECRET_MASK } from "../redact.ts";
import { secretForms } from "../vault-store.ts";
import type { EmailService } from "./service.ts";

const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const permissions = {
  inbox_read: true, message_read: true, message_send: true, message_update: true,
  label_spam_read: true, label_trash_read: true, label_blocked_read: true, label_unauthenticated_read: true,
};
const keyId = z.string().regex(/^[a-zA-Z0-9][\w-]{0,199}$/u);
const safeKey = z.object({
  api_key: z.string().min(1).max(4096), api_key_id: keyId, client_id: z.string(), inbox_id: z.string(),
  permissions: z.record(z.string(), z.boolean()),
});
const inbox = z.object({ client_id: z.string(), inbox_id: z.string(), email: z.string(), aliases: z.array(z.string()), status: z.string().optional() });
const customDomain = z.object({ domain: z.string(), status: z.string(), inbound_enabled: z.boolean().optional(), subdomains_enabled: z.boolean().optional() });
const keys = z.object({
  api_keys: z.array(z.object({ type: z.string(), api_key_id: keyId, client_id: z.string().optional(), inbox_id: z.string().optional() })),
  next_page_token: z.string().max(2048).nullish(),
});
type Claim = { id: string; domain: string; address: string };
const unavailable = () => new Error("AgentMail setup unavailable");

async function jsonBody(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw unavailable();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    bytes += part.value.byteLength;
    if (bytes > 131_072) { await reader.cancel(); throw unavailable(); }
    chunks.push(part.value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function accepted(response: Response) {
  if (!response.ok) { await response.body?.cancel(); throw unavailable(); }
  return jsonBody(response);
}

export function createAgentMailProvider(operatorKey: string | undefined, rawDomain = "agentmail.to", request: typeof fetch = fetch) {
  const domain = rawDomain.trim().toLowerCase();
  if (!operatorKey || operatorKey.trim() !== operatorKey || domain.length > 229 || !domainPattern.test(domain)) return;
  const api = (current: () => boolean) => async (path: string, method: string, body?: unknown) => {
    if (!current()) throw unavailable();
    const response = await request("https://api.agentmail.to/v0" + path, {
      method, redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { Authorization: "Bearer " + operatorKey, ...(body !== undefined && { "Content-Type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (!current()) { await response.body?.cancel(); throw unavailable(); }
    return response;
  };
  return {
    domain,
    async checkDomain(selected: string, current: () => boolean) {
      if (selected === "agentmail.to") return;
      const call = api(current);
      const labels = selected.split(".");
      for (let i = 0; i < labels.length - 1; i++) {
        const candidate = labels.slice(i).join(".");
        const response = await call("/domains/" + encodeURIComponent(candidate), "GET");
        if (response.status === 404) { await response.body?.cancel(); continue; }
        const configured = customDomain.parse(await accepted(response));
        if (configured.domain === candidate && configured.status === "VERIFIED" && configured.inbound_enabled !== false &&
            (i === 0 || configured.subdomains_enabled === true)) return;
        break;
      }
      throw unavailable();
    },
    async issue(claim: Claim, current: () => boolean) {
      const call = api(current);
      const inboxId = "startupbot-inbox-" + claim.id;
      const expected = claim.address;
      const created = inbox.parse(await accepted(await call("/inboxes", "POST", {
        domain: claim.domain, username: expected.split("@")[0], client_id: inboxId,
      })));
      if (created.client_id !== inboxId || created.inbox_id !== expected || created.email !== expected ||
          created.aliases.length || created.status === "deactivated") throw unavailable();
      const path = "/inboxes/" + encodeURIComponent(expected) + "/api-keys";
      const credentialId = "startupbot-imap-" + claim.id;
      const issue = () => call(path, "POST", { name: "StartupBot IMAP and SMTP", client_id: credentialId, permissions });
      let response = await issue();
      if (response.status === 409) {
        // A bearer secret is shown only once. An interrupted claim may have created our key without saving it.
        if (z.object({ code: z.string() }).parse(await jsonBody(response)).code !== "idempotency_conflict") throw unavailable();
        let token: string | undefined;
        let orphan: string | undefined;
        for (let page = 0; page < 8; page++) {
          const query = new URLSearchParams({ limit: "25", ...(token && { page_token: token }) });
          const listed = keys.parse(await accepted(await call(path + "?" + query, "GET")));
          orphan = listed.api_keys.find(key => key.type === "bearer" && key.client_id === credentialId && key.inbox_id === expected)?.api_key_id;
          if (orphan || !listed.next_page_token) break;
          token = listed.next_page_token;
        }
        if (!orphan) throw unavailable();
        const removed = await call(path + "/" + encodeURIComponent(orphan), "DELETE");
        await removed.body?.cancel();
        if (!removed.ok) throw unavailable();
        response = await issue();
      }
      const key = safeKey.parse(await accepted(response));
      if (!current() || key.api_key === operatorKey || key.client_id !== credentialId || key.inbox_id !== expected ||
          Object.keys(permissions).some(name => !key.permissions[name]) ||
          Object.entries(key.permissions).some(([name, enabled]) => enabled && !Object.hasOwn(permissions, name))) throw unavailable();
      return key.api_key;
    },
  };
}

export type AgentMailProvider = NonNullable<ReturnType<typeof createAgentMailProvider>>;
// Child processes inherit the server environment. Keep the operator credential in this server-only closure.
export const serverAgentMail = createAgentMailProvider(process.env.AGENTMAIL_API_KEY, process.env.AGENTMAIL_DOMAIN);
const operatorForms = process.env.AGENTMAIL_API_KEY ? secretForms(process.env.AGENTMAIL_API_KEY) : [];
delete process.env.AGENTMAIL_API_KEY;

export function scrubAgentMail(text: string): string {
  return operatorForms.reduce((safe, form) => safe.includes(form) ? safe.split(form).join(HELD_SECRET_MASK) : safe, text);
}

export async function claimAgentMail(
  service: EmailService, provider: AgentMailProvider, botId: string, domain: string,
  accept: typeof TEXTING_TERMS, consent: typeof AGENTMAIL_CONSENT, valid: () => boolean,
) {
  const approved = service.store.setupGuard(botId, valid);
  if (!approved() || service.status().state === "unavailable" || (service.store.managed(botId)?.domain ?? provider.domain) !== domain) return false;
  if (service.store.managedConnected(botId)) return true;
  if (!service.store.canClaimManaged(botId)) return false;
  await provider.checkDomain(domain, approved);
  if (!approved()) return false;
  const claim = service.store.reserveManaged(botId, domain, accept, consent);
  if (!claim || !service.store.disconnectedRevision(botId)) return false;
  // The reservation itself starts a new quarantine. No later quarantine can authorize this claim.
  const current = service.store.setupGuard(botId, () => valid() && service.store.managed(botId)?.id === claim.id && !service.store.dedicated(botId));
  const password = await provider.issue(claim, current);
  if (!current()) return false;
  const account = {
    address: claim.address, username: claim.address, password, connectedAt: Date.now(),
    imap: { host: "imap.agentmail.to", port: 993, secure: true }, smtp: { host: "smtp.agentmail.to", port: 465, secure: true },
  };
  await service.verifyManaged(account, current);
  return current() && service.store.assign(botId, account, accept, claim.id);
}
