import { homedir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { createZaloInbox } from "../zalo-inbox.ts";
import type { createZaloOwnerDiscovery } from "../zalo-owner-discovery.ts";
import { runZaloOwnerPoll } from "../zalo-owner-poll-runner.ts";
import { openZaloPrivateDatabase } from "../zalo-private-database.ts";
import { isZaloDesktopOwner, zaloOwnerDiscoveryEnabled, zaloOwnerLocalReplyEnabled } from "./zalo-official.ts";
import { PASS, type RouteHandler } from "./table.ts";

const identifier = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), connectionId: z.uuid(), accountId: identifier, grantId: z.uuid(), consent: z.literal(true) }).strict(),
  z.object({ action: z.literal("stop"), accountId: identifier }).strict(),
  z.object({ action: z.literal("status"), accountId: identifier }).strict(),
]);

type Active = { accountId: string; grantId: string; controller: AbortController; db: DatabaseSync; state: string; session: AbortSignal; onEnd: () => void };

/** Supervised pilot: the verified discovery session, local owner and grant must all remain valid. */
export function createZaloOwnerRuntimeRoutes(local: boolean, discovery: ReturnType<typeof createZaloOwnerDiscovery>,
  home = homedir, enabled = () => zaloOwnerDiscoveryEnabled() && zaloOwnerLocalReplyEnabled(),
  run = runZaloOwnerPoll): RouteHandler {
  let active: Active | undefined;
  let last: { accountId: string; state: string } | undefined;
  return async ({ req, res, path, method, auth, readBody, json }) => {
    if (path !== "/api/zalo-official/owner-runtime") return PASS;
    res.setHeader("Cache-Control", "no-store");
    if (!isZaloDesktopOwner(local, auth)) return json(res, 403, { error: "desktop-owner-required" });
    if (method !== "POST") return json(res, 405, { error: "method-not-allowed" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return json(res, 415, { error: "json-required" });
    const request = new AbortController(), disconnected = () => request.abort();
    res.once("close", disconnected);
    try {
      const body: unknown = await readBody(req, 1024), parsed = action.safeParse(body);
      if (body && typeof body === "object") for (const key of Object.keys(body)) delete (body as Record<string, unknown>)[key];
      if (!parsed.success) return json(res, 400, { error: "invalid-action" });
      if (request.signal.aborted) return;
      const input = parsed.data;
      if (input.action === "status") return json(res, 200, { state: active?.accountId === input.accountId ? active.state : last?.accountId === input.accountId ? last.state : "stopped" });
      if (input.action === "stop") {
        if (active?.accountId === input.accountId) { active.state = "stopping"; active.controller.abort(); }
        return json(res, 200, { state: active?.accountId === input.accountId ? "stopping" : "stopped" });
      }
      if (!enabled() || active) return json(res, 409, { state: active ? "busy" : "unavailable" });
      const token = discovery.token(input.connectionId, input.accountId), session = discovery.signal(input.connectionId, input.accountId);
      const model = process.env.STARTUPBOT_ZALO_OWNER_LOCAL_MODEL;
      if (!token || !session || session.aborted || !model || input.accountId !== process.env.STARTUPBOT_ZALO_OFFICIAL_ACCOUNT_ID)
        return json(res, 409, { state: "unavailable" });
      const db = openZaloPrivateDatabase(home(), "inbox.sqlite");
      try {
        const grant = createZaloInbox(db).grant(input.grantId);
        if (!grant || grant.adapter !== "official" || grant.accountId !== input.accountId || grant.conversationType !== "direct" ||
            grant.senderId !== process.env.STARTUPBOT_ZALO_OWNER_SENDER_ID || grant.conversationId !== process.env.STARTUPBOT_ZALO_OWNER_CHAT_ID) {
          db.close(); return json(res, 409, { state: "unavailable" });
        }
        const controller = new AbortController();
        const onEnd = () => controller.abort();
        const value: Active = { accountId: input.accountId, grantId: input.grantId, controller, db, state: "running", session, onEnd };
        session.addEventListener("abort", onEnd, { once: true });
        if (session.aborted) { session.removeEventListener("abort", onEnd); db.close(); return json(res, 409, { state: "unavailable" }); }
        active = value; last = undefined;
        const allowed = () => enabled() && discovery.token(input.connectionId, input.accountId) === token &&
          process.env.STARTUPBOT_ZALO_OWNER_LOCAL_MODEL === model && process.env.STARTUPBOT_ZALO_OFFICIAL_ACCOUNT_ID === input.accountId &&
          process.env.STARTUPBOT_ZALO_OWNER_SENDER_ID === grant.senderId && process.env.STARTUPBOT_ZALO_OWNER_CHAT_ID === grant.conversationId;
        void run({ db, accountId: input.accountId, grantId: input.grantId, owner: { senderId: grant.senderId, conversationId: grant.conversationId },
          token, model, allowed, signal: controller.signal }).then(result => { last = { accountId: value.accountId, state: result }; },
          () => { last = { accountId: value.accountId, state: "unavailable" }; }).finally(() => {
            value.session.removeEventListener("abort", value.onEnd); try { value.db.close(); } catch {} if (active === value) active = undefined;
          });
        return json(res, 200, { state: "running" });
      } catch { db.close(); throw new Error("runtime-unavailable"); }
    } catch (error) {
      if (request.signal.aborted) return;
      const status = (error as { status?: unknown })?.status;
      return json(res, status === 400 || status === 413 ? status : 503, { error: status === 400 || status === 413 ? "invalid-action" : "runtime-unavailable" });
    } finally { res.off("close", disconnected); }
  };
}
