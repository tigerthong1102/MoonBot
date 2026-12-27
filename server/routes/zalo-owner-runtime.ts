import { homedir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { createZaloInbox } from "../zalo-inbox.ts";
import type { createZaloOwnerDiscovery } from "../zalo-owner-discovery.ts";
import { runZaloOwnerPoll } from "../zalo-owner-poll-runner.ts";
import { openZaloPrivateDatabase } from "../zalo-private-database.ts";
import type { ZaloDesktopCredentials } from "../zalo-desktop-credentials.ts";
import { isZaloDesktopOwner, zaloOwnerRuntimeEnabled } from "./zalo-official.ts";
import { PASS, type RouteHandler } from "./table.ts";

const identifier = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), connectionId: z.uuid().optional(), accountId: identifier, grantId: z.uuid(), consent: z.literal(true) }).strict(),
  z.object({ action: z.literal("stop"), accountId: identifier }).strict(),
  z.object({ action: z.literal("status"), accountId: identifier }).strict(),
]);

type Active = { accountId: string; grantId: string; controller: AbortController; db: DatabaseSync; state: string; session: AbortSignal; onEnd: () => void };

/** Supervised pilot: the verified discovery session, local owner and grant must all remain valid. */
export function createZaloOwnerRuntimeRoutes(local: boolean, discovery: ReturnType<typeof createZaloOwnerDiscovery>,
  home = homedir, enabled = zaloOwnerRuntimeEnabled,
  run = runZaloOwnerPoll, credentials?: ZaloDesktopCredentials): RouteHandler & {
    shutdown(): void;
    watchGrant(accountId: string, grantId: string, controller: AbortController): () => void;
    blockGrant(accountId: string, grantId: string): () => void; isBlocked(accountId: string, grantId: string): boolean;
  } {
  let active: Active | undefined;
  let last: { accountId: string; state: string } | undefined;
  const pending = new Set<{ accountId: string; grantId: string; cancelled: boolean }>();
  const watchers = new Map<AbortController, string>();
  const blocked = new Map<string, number>();
  const key = (accountId: string, grantId: string) => JSON.stringify([accountId, grantId]);
  const isBlocked = (accountId: string, grantId: string) => blocked.has(key(accountId, grantId));
  const route: RouteHandler = async ({ req, res, path, method, auth, readBody, json }) => {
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
        for (const start of pending) if (start.accountId === input.accountId) start.cancelled = true;
        if (active?.accountId === input.accountId) { active.state = "stopping"; active.controller.abort(); }
        return json(res, 200, { state: active?.accountId === input.accountId ? "stopping" : "stopped" });
      }
      if (!enabled() || active || isBlocked(input.accountId, input.grantId)) return json(res, 409, { state: active ? "busy" : "unavailable" });
      const start = { accountId: input.accountId, grantId: input.grantId, cancelled: false };
      pending.add(start);
      let token: string | undefined;
      try { token = input.connectionId ? discovery.token(input.connectionId, input.accountId) : await credentials?.request("get", input.accountId, input.grantId); }
      finally { pending.delete(start); }
      const session = input.connectionId ? discovery.signal(input.connectionId, input.accountId) : undefined;
      const model = process.env.STARTUPBOT_ZALO_OWNER_LOCAL_MODEL;
      if (request.signal.aborted) return;
      if (start.cancelled || active || isBlocked(input.accountId, input.grantId) || !enabled() || !token || (input.connectionId && (!session || session.aborted)) || !model)
        return json(res, 409, { state: "unavailable" });
      const db = openZaloPrivateDatabase(home(), "inbox.sqlite");
      try {
        const grant = createZaloInbox(db).grant(input.grantId);
        if (!grant || grant.adapter !== "official" || grant.accountId !== input.accountId || grant.conversationType !== "direct") {
          db.close(); return json(res, 409, { state: "unavailable" });
        }
        const controller = new AbortController();
        const onEnd = () => controller.abort();
        const lifetime = session ?? controller.signal;
        const value: Active = { accountId: input.accountId, grantId: input.grantId, controller, db, state: "running", session: lifetime, onEnd };
        if (session) session.addEventListener("abort", onEnd, { once: true });
        if (session?.aborted) { session.removeEventListener("abort", onEnd); db.close(); return json(res, 409, { state: "unavailable" }); }
        active = value; last = undefined;
        const allowed = () => !isBlocked(input.accountId, input.grantId) && enabled() && (!input.connectionId || discovery.token(input.connectionId, input.accountId) === token) &&
          process.env.STARTUPBOT_ZALO_OWNER_LOCAL_MODEL === model;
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
  return Object.assign(route, { isBlocked, shutdown() {
    for (const start of pending) start.cancelled = true;
    for (const controller of watchers.keys()) controller.abort();
    active?.controller.abort();
  }, watchGrant(accountId: string, grantId: string, controller: AbortController) {
    if (isBlocked(accountId, grantId)) controller.abort();
    else watchers.set(controller, key(accountId, grantId));
    return () => { watchers.delete(controller); };
  }, blockGrant(accountId: string, grantId: string) {
    const id = key(accountId, grantId); blocked.set(id, (blocked.get(id) ?? 0) + 1);
    for (const [controller, scope] of watchers) if (scope === id) controller.abort();
    for (const start of pending) if (start.accountId === accountId && start.grantId === grantId) start.cancelled = true;
    if (active?.accountId === accountId && active.grantId === grantId) { active.state = "stopping"; active.controller.abort(); }
    let released = false;
    return () => { if (released) return; released = true; const remaining = (blocked.get(id) ?? 1) - 1;
      if (remaining) blocked.set(id, remaining); else blocked.delete(id); };
  } });
}
