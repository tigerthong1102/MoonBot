import { homedir } from "node:os";
import { isIP } from "node:net";
import { z } from "zod";
import type { ZaloOaDesktopCredentials } from "../zalo-oa-desktop-credentials.ts";
import { createZaloOaConnectionManager } from "../zalo-oa-connection.ts";
import { createZaloOaRotationLedger } from "../zalo-oa-rotation-ledger.ts";
import { openZaloPrivateDatabase } from "../zalo-private-database.ts";
import { isZaloDesktopOwner } from "./zalo-official.ts";
import { PASS, type RouteHandler } from "./table.ts";

const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), appId: z.string().regex(/^[0-9]{1,32}$/),
    appSecret: z.string().min(1).max(4096), webhookSecret: z.string().min(1).max(4096), redirectUri: z.string().min(1).max(2048), startId: z.uuid().optional(), expectedAccountId: z.string().regex(/^[0-9]{1,32}$/).optional() }).strict(),
  z.object({ action: z.literal("prepare"), callback: z.string().min(1).max(8192) }).strict(),
  z.object({ action: z.literal("approve"), id: z.uuid(), accountId: z.string().regex(/^[0-9]{1,32}$/) }).strict(),
  z.object({ action: z.literal("refresh"), appId: z.string().regex(/^[0-9]{1,32}$/), accountId: z.string().regex(/^[0-9]{1,32}$/) }).strict(),
  z.object({ action: z.literal("disconnect"), appId: z.string().regex(/^[0-9]{1,32}$/), accountId: z.string().regex(/^[0-9]{1,32}$/), confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("cancel"), startId: z.uuid().optional() }).strict(),
]);

/** Experimental local-only connection; no OA event processing or sending is enabled here. */
export function createZaloOaConnectionRoutes(local: boolean, credentials?: ZaloOaDesktopCredentials, home = homedir,
  enabled = () => process.platform !== "win32" && process.env.STARTUPBOT_ZALO_OA_PILOT === "1",
  factory?: () => ReturnType<typeof createZaloOaConnectionManager>, onDisconnect?: (appId: string, accountId: string) => (() => void) | undefined,
  onRotated?: (appId: string, accountId: string, signal: AbortSignal) => Promise<void>, acquireCredentialMutation?: (appId: string, accountId: string) => { stop(): void; invalidate(): void; release(): void }) {
  let manager: ReturnType<typeof createZaloOaConnectionManager> | undefined;
  function getManager() {
    if (!credentials) throw Error("unavailable");
    if (!manager) {
      if (factory) return manager = factory();
      const db = openZaloPrivateDatabase(home(), "receipts.sqlite");
      try { manager = createZaloOaConnectionManager({ ledger: createZaloOaRotationLedger(db), credentials, allowed: enabled, acquireCredentialMutation }); }
      catch { db.close(); throw Error("unavailable"); }
    }
    return manager;
  }
  const route: RouteHandler = async ({ req, res, path, method, auth, readBody, json }) => {
    if (path !== "/api/zalo-oa/connection") return PASS;
    res.setHeader("Cache-Control", "no-store");
    if (!isZaloDesktopOwner(local, auth) || !enabled() || !credentials) return json(res, 403, { error: "pilot-unavailable" });
    if (method === "GET") {
      try {
        const result = await credentials.request("list", "0", "0");
        if (!enabled() || !result.connections) return json(res, 503, { error: "pilot-unavailable" });
        const sessions = result.connections.length ? getManager() : undefined;
        return json(res, 200, { available: true, connections: result.connections.map(connection => ({ ...connection,
          reauthorizeRequired: sessions?.needsReauthorization(connection.appId, connection.accountId) ?? false })) });
      } catch { return json(res, 503, { error: "pilot-unavailable" }); }
    }
    if (method !== "POST") return json(res, 405, { error: "method-not-allowed" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return json(res, 415, { error: "json-required" });
    const controller = new AbortController();
    let startId: string | undefined;
    const cancel = () => { controller.abort(); manager?.cancel("desktop-owner", startId); };
    res.once("close", cancel);
    try {
      const body: unknown = await readBody(req, 16_384), parsed = input.safeParse(body);
      if (body && typeof body === "object") for (const key of Object.keys(body)) delete (body as Record<string, unknown>)[key];
      if (!parsed.success) return json(res, 400, { error: "invalid-action" });
      if (!enabled() || res.destroyed) return;
      const sessions = getManager(), action = parsed.data, owner = "desktop-owner";
      if (action.action === "cancel") { sessions.cancel(owner, action.startId); return json(res, 200, { state: "cancelled" }); }
      if (action.action === "refresh") {
        const state = await sessions.refresh(owner, action.appId, action.accountId, controller.signal);
        if (state === "rotated" && !controller.signal.aborted) {
          try { await onRotated?.(action.appId, action.accountId, controller.signal); } catch { /* Rotation is already committed. */ }
        }
        if (!res.destroyed) return json(res, 200, { state });
        return;
      }
      if (action.action === "disconnect") {
        const release = onDisconnect?.(action.appId, action.accountId);
        if (onDisconnect && !release) return json(res, 503, { error: "oa-connection-unavailable" });
        try {
          const state = await sessions.disconnect(owner, action.appId, action.accountId);
          if (!res.destroyed) return json(res, 200, { state });
        } finally { release?.(); }
        return;
      }
      if (action.action === "start") {
        startId = action.startId;
        const redirect = URL.parse(action.redirectUri);
        if (!redirect || redirect.protocol !== "https:" || redirect.username || redirect.password || redirect.hash || redirect.search ||
          isIP(redirect.hostname) || !redirect.hostname.includes(".") || /\.(localhost|local|internal)\.?$/i.test(redirect.hostname)) {
          return json(res, 400, { error: "invalid-callback" });
        }
        const attempt = sessions.start(owner, action.appId, action.appSecret, action.webhookSecret, startId, action.expectedAccountId);
        const authorization = new URL("https://oauth.zaloapp.com/v4/oa/permission");
        authorization.search = new URLSearchParams({ app_id: action.appId, redirect_uri: redirect.href,
          state: attempt.state, code_challenge: attempt.challenge }).toString();
        return json(res, 200, { authorizationUrl: authorization.href, expires: attempt.expires });
      }
      const result = action.action === "prepare" ? await sessions.prepare(owner, new URLSearchParams(action.callback)) :
          await sessions.approve(owner, action.id, action.accountId);
      if (!res.destroyed && enabled()) return json(res, 200, result);
      sessions.cancel(owner);
    } catch { if (!res.destroyed) return json(res, 503, { error: "oa-connection-unavailable" }); }
    finally { res.off("close", cancel); }
  };
  return Object.assign(route, {
    async refreshScheduled(appId: string, accountId: string, signal: AbortSignal) {
      if (!local || !enabled() || !credentials || signal.aborted) return "unavailable";
      try { return await getManager().refresh("desktop-owner", appId, accountId, signal); }
      catch { return "unavailable"; }
    },
  });
}
