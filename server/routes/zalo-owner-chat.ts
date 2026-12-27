import { homedir } from "node:os";
import { z } from "zod";
import { createZaloReplyStore } from "../zalo-approved-send.ts";
import type { ZaloDesktopCredentials } from "../zalo-desktop-credentials.ts";
import { createZaloInbox } from "../zalo-inbox.ts";
import { createZaloOfficialReader, receiveOfficialIntoInbox, verifyZaloWebhookAbsent, ZaloOfficialError } from "../zalo-official.ts";
import type { createZaloOwnerDiscovery } from "../zalo-owner-discovery.ts";
import { openZaloPrivateDatabase } from "../zalo-private-database.ts";
import { PASS, type RouteHandler } from "./table.ts";
import { isZaloDesktopOwner, zaloApprovedSendEnabled, zaloOwnerDiscoveryEnabled } from "./zalo-official.ts";
import type { createZaloOwnerRuntimeRoutes } from "./zalo-owner-runtime.ts";

const scope = { accountId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/), grantId: z.uuid() };
const connection = { connectionId: z.uuid().optional() };
const reply = { sourceId: z.string().min(1).max(128), text: z.string().min(1).max(2000) };
const schema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read"), ...scope }),
  z.strictObject({ action: z.literal("listen"), ...scope, ...connection, pollId: z.uuid() }),
  z.strictObject({ action: z.literal("status"), ...scope, pollId: z.uuid() }),
  z.strictObject({ action: z.literal("preview"), ...scope, ...reply }),
  z.strictObject({ action: z.literal("send"), ...scope, ...connection, ...reply, approvedByOwner: z.literal(true),
    actionId: z.uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/) }),
]);

export function createZaloOwnerChatRoutes(local: boolean, discovery: ReturnType<typeof createZaloOwnerDiscovery>,
  runtime: ReturnType<typeof createZaloOwnerRuntimeRoutes>, credentials?: ZaloDesktopCredentials,
  home = homedir, request: typeof fetch = fetch, enabled = zaloOwnerDiscoveryEnabled, canSend = zaloApprovedSendEnabled): RouteHandler {
  const listening = new Map<string, { pollId: string }>();
  return async ({ req, res, method, path, auth, readBody, json }) => {
    if (path !== "/api/zalo-official/owner-chat") return PASS;
    res.setHeader("Cache-Control", "no-store");
    if (!isZaloDesktopOwner(local, auth) || !enabled()) return json(res, 403, { error: "pilot-unavailable" });
    if (method !== "POST") return json(res, 405, { error: "method-not-allowed" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return json(res, 415, { error: "json-required" });
    const controller = new AbortController(), disconnect = () => controller.abort();
    res.once("close", disconnect);
    let db, release: (() => void) | undefined;
    try {
      const body: unknown = await readBody(req, 16384);
      const parsed = schema.safeParse(body);
      if (body && typeof body === "object") for (const field of Object.keys(body)) delete (body as Record<string, unknown>)[field];
      if (!parsed.success) return json(res, 400, { error: "invalid-action" });
      const input = parsed.data, { grantId, accountId } = input;
      const writing = input.action === "preview" || input.action === "send";
      const key = JSON.stringify([accountId, grantId]);
      if (controller.signal.aborted) return;
      if (!enabled() || (writing && !canSend())) return json(res, 403, { error: "pilot-unavailable" });
      if (input.action === "status") return json(res, 200, { listening: listening.get(key)?.pollId === input.pollId });
      release = runtime.watchGrant(accountId, grantId, controller);
      const session = "connectionId" in input && input.connectionId ? discovery.signal(input.connectionId, accountId) : undefined;
      const signal = session ? AbortSignal.any([controller.signal, session]) : controller.signal;
      db = openZaloPrivateDatabase(home(), "inbox.sqlite");
      const inbox = createZaloInbox(db);
      const webhook = db.prepare("SELECT 1 FROM zalo_webhook_endpoints WHERE accountId=?");
      const allowed = () => {
        if (signal.aborted || !enabled() || (writing && !canSend()) || runtime.isBlocked(accountId, grantId)) return false;
        const grant = inbox.grant(grantId);
        return grant?.adapter === "official" && grant.accountId === accountId && grant.conversationType === "direct" && !webhook.get(accountId);
      };
      if (!allowed()) return json(res, 409, { error: "unavailable" });
      const store = createZaloReplyStore(db, accountId, allowed, Date.now, grantId);
      if (input.action === "read") return json(res, 200, { source: store.source() ?? null });
      if (input.action === "preview") {
        const preview = store.preview(input, input.text);
        return preview ? json(res, 200, preview) : json(res, 409, { error: "source-or-text-unavailable" });
      }
      const token = input.connectionId ? discovery.token(input.connectionId, accountId) : await credentials?.request("get", accountId, grantId);
      if (!token || !allowed()) return json(res, 409, { error: "connection-unavailable" });
      if (input.action === "send") {
        const result = await store.send(input, token, signal, request, () => verifyZaloWebhookAbsent(token, signal, request));
        if (!res.destroyed) return json(res, 200, result);
        return;
      }
      let sourceId: string | undefined;
      const poll = { pollId: input.pollId };
      const reader = createZaloOfficialReader(accountId, token, request, () => listening.set(key, poll));
      try {
        const state = await receiveOfficialIntoInbox(reader, inbox, grantId, signal, event => { sourceId = event.messageId; }, allowed, true);
        const source = state === "persisted" && sourceId ? store.source({ grantId, sourceId }) : undefined;
        if (!res.destroyed) return json(res, 200, { state, source: source ?? null });
      } finally {
        if (listening.get(key) === poll) listening.delete(key);
      }
    } catch (error) {
      if (res.destroyed) return;
      const status = (error as { status?: unknown })?.status;
      if (status === 400 || status === 413) return json(res, status, { error: "invalid-action" });
      return json(res, 503, { error: error instanceof ZaloOfficialError ? error.code : "status-unavailable" });
    } finally {
      release?.();
      res.off("close", disconnect);
      db?.close();
    }
  };
}
