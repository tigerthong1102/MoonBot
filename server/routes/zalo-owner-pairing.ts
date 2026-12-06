import { homedir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { createZaloOwnerDiscovery } from "../zalo-owner-discovery.ts";
import { createZaloOwnerPairing } from "../zalo-owner-pairing.ts";
import { createZaloInbox } from "../zalo-inbox.ts";
import { verifySupervisedZaloPairing, ZaloOfficialError } from "../zalo-official.ts";
import { claimZaloSendAccount } from "../zalo-send-receipts.ts";
import { zaloWrite } from "../zalo-write.ts";
import { openZaloPrivateDatabase } from "../zalo-private-database.ts";
import type { ZaloDesktopCredentials } from "../zalo-desktop-credentials.ts";
import { isZaloDesktopOwner, zaloOwnerDiscoveryEnabled } from "./zalo-official.ts";
import { PASS, type RouteHandler } from "./table.ts";

const identifier = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("begin"), connectionId: z.uuid(), accountId: identifier,
    dedicatedBot: z.literal(true), supervised: z.literal(true) }).strict(),
  z.object({ action: z.literal("check"), id: z.uuid() }).strict(),
  z.object({ action: z.literal("status"), id: z.uuid() }).strict(),
  z.object({ action: z.literal("approve"), id: z.uuid(), senderId: identifier, conversationId: identifier,
    retentionDays: z.number().int().min(1).max(365) }).strict(),
  z.object({ action: z.literal("cancel"), id: z.uuid() }).strict(),
  z.object({ action: z.literal("list"), cursor: identifier.optional() }).strict(),
  z.object({ action: z.literal("inspect"), accountId: identifier, connectionId: z.uuid().optional() }).strict(),
  z.object({ action: z.literal("revoke"), accountId: identifier, grantId: z.uuid() }).strict(),
]);

type Active = { id: string; db: DatabaseSync; pairing: ReturnType<typeof createZaloOwnerPairing>; timer: ReturnType<typeof setTimeout>;
  signal: AbortSignal; onSessionEnd: () => void; receiptDb: DatabaseSync; lease: NonNullable<ReturnType<typeof claimZaloSendAccount>>;
  connectionId: string; accountId: string };

export function createZaloOwnerPairingRoutes(local: boolean, discovery: ReturnType<typeof createZaloOwnerDiscovery>,
  home = homedir, request: typeof fetch = fetch, enabled: () => boolean = zaloOwnerDiscoveryEnabled,
  credentials?: ZaloDesktopCredentials, runtime?: { blockGrant(accountId: string, grantId: string): () => void;
    isBlocked(accountId: string, grantId: string): boolean }): RouteHandler {
  let active: Active | undefined;
  let preflight = false;
  function end(expected: Active) {
    if (active !== expected) return;
    active = undefined; clearTimeout(expected.timer); expected.signal.removeEventListener("abort", expected.onSessionEnd);
    const uncertain = expected.pairing.pollUncertain();
    expected.pairing.cancel(expected.id);
    try { if (!uncertain) expected.lease.release(); } catch {}
    try { expected.receiptDb.close(); } catch {}
    try { expected.db.close(); } catch {}
  }
  return async ({ req, res, path, method, auth, readBody, json }) => {
    if (path !== "/api/zalo-official/owner-pairing") return PASS;
    res.setHeader("Cache-Control", "no-store");
    if (!isZaloDesktopOwner(local, auth) || !enabled()) return json(res, 403, { error: "pilot-unavailable" });
    if (method !== "POST") return json(res, 405, { error: "method-not-allowed" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return json(res, 415, { error: "json-required" });
    const controller = new AbortController(), disconnect = () => controller.abort();
    res.once("close", disconnect);
    try {
      const body: unknown = await readBody(req, 2048), parsed = action.safeParse(body);
      if (body && typeof body === "object") for (const key of Object.keys(body)) delete (body as Record<string, unknown>)[key];
      if (!parsed.success) return json(res, 400, { error: "invalid-action" });
      if (controller.signal.aborted) return;
      if (!enabled()) return json(res, 403, { error: "pilot-unavailable" });
      const input = parsed.data;
      if (input.action === "list") {
        let db: DatabaseSync;
        try { db = openZaloPrivateDatabase(home(), "inbox.sqlite"); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return json(res, 200, { state: "list", items: [] });
          throw error;
        }
        try {
          createZaloInbox(db);
          const rows = db.prepare("SELECT accountId,grantId,senderId,conversationId FROM zalo_grants g WHERE adapter='official' AND accountId>? AND NOT EXISTS (SELECT 1 FROM zalo_webhook_endpoints w WHERE w.accountId=g.accountId) ORDER BY accountId LIMIT 51").all(input.cursor ?? "");
          const items = rows.slice(0, 50), next = rows.length > 50 ? items.at(-1)?.accountId : undefined;
          return json(res, 200, { state: "list", items, ...(typeof next === "string" ? { next } : {}) });
        } finally { db.close(); }
      }
      if (input.action === "inspect" || input.action === "revoke") {
        let db: DatabaseSync;
        try { db = openZaloPrivateDatabase(home(), "inbox.sqlite"); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT" && input.action === "inspect") return json(res, 200, { state: "unconfigured" });
          throw error;
        }
        try {
          const inbox = createZaloInbox(db);
          const inspect = () => zaloWrite(db, () => {
            if (!enabled()) return { state: "unavailable" } as const;
            if (db.prepare("SELECT 1 FROM zalo_webhook_endpoints WHERE accountId=?").get(input.accountId))
              return { state: "webhook-managed" } as const;
            const grant = db.prepare("SELECT grantId,senderId,conversationId,retentionDays FROM zalo_grants WHERE adapter='official' AND accountId=? AND NOT EXISTS (SELECT 1 FROM zalo_webhook_endpoints WHERE accountId=?)")
              .get(input.accountId, input.accountId);
            if (!grant) return { state: "unconfigured" } as const;
            return { state: "paired", ...grant } as const;
          });
          let result = inspect();
          if (input.action === "revoke") {
            const currentGrant = (result as { grantId?: unknown }).grantId;
            if (result.state !== "unconfigured" && (result.state !== "paired" || currentGrant !== input.grantId)) return json(res, 409, { state: "unavailable" });
            const release = runtime?.blockGrant(input.accountId, input.grantId);
            try {
              if (credentials) await credentials.request("delete", input.accountId, input.grantId);
              result = zaloWrite(db, () => {
                if (!enabled() || db.prepare("SELECT 1 FROM zalo_webhook_endpoints WHERE accountId=?").get(input.accountId)) return { state: "unavailable" } as const;
                const current = db.prepare("SELECT grantId FROM zalo_grants WHERE adapter='official' AND accountId=?").get(input.accountId);
                if (current && current.grantId !== input.grantId) return { state: "unavailable" } as const;
                if (current) inbox.revoke(input.grantId);
                return { state: "unconfigured" } as const;
              });
              return json(res, result.state === "unconfigured" ? 200 : 409, result);
            } finally { release?.(); }
          }
          const existingGrantId = (result as { grantId?: unknown }).grantId;
          if (input.action === "inspect" && input.connectionId && result.state === "paired" && credentials && typeof existingGrantId === "string") {
            const token = discovery.token(input.connectionId, input.accountId);
            if (token && !controller.signal.aborted && !runtime?.isBlocked(input.accountId, existingGrantId)) {
              try { await credentials.request("put", input.accountId, existingGrantId, token); return json(res, 200, { ...result, credentialStored: true }); }
              catch { return json(res, 200, { ...result, credentialStored: false }); }
            }
          }
          return json(res, 200, result);
        } finally { db.close(); }
      }
      if (input.action === "begin") {
        if (active || preflight) return json(res, 409, { error: "pairing-busy" });
        const token = discovery.token(input.connectionId, input.accountId), session = discovery.signal(input.connectionId, input.accountId);
        if (!token || !session || session.aborted) return json(res, 409, { state: "unavailable" });
        preflight = true;
        try {
          if (!await verifySupervisedZaloPairing(input.accountId, token, AbortSignal.any([controller.signal, session]), request))
            return json(res, 409, { state: "unavailable" });
        } catch (error) {
          if (error instanceof ZaloOfficialError && error.code === "webhook-not-found" && !controller.signal.aborted)
            return json(res, 200, { state: "webhook-unknown" });
          throw error;
        } finally { preflight = false; }
        if (active || !enabled() || controller.signal.aborted || discovery.token(input.connectionId, input.accountId) !== token)
          return json(res, 409, { state: "unavailable" });
        const db = openZaloPrivateDatabase(home(), "inbox.sqlite", true);
        let adopted = false;
        let receiptDb: DatabaseSync | undefined;
        let lease: ReturnType<typeof claimZaloSendAccount>;
        try {
          receiptDb = openZaloPrivateDatabase(home(), "receipts.sqlite", true);
          const time = Date.now();
          lease = claimZaloSendAccount(receiptDb, input.accountId, time, time + 300_000);
          if (!lease) return json(res, 409, { state: "unavailable" });
          const pairing = createZaloOwnerPairing({ db, token: discovery.token, sessionSignal: discovery.signal,
            sessionExpires: discovery.expires, allowed: enabled, request });
          const result = pairing.begin(input.connectionId, input.accountId, input);
          if (result.state !== "waiting") return json(res, 409, result);
          const signal = discovery.signal(input.connectionId, input.accountId);
          if (!signal || signal.aborted) { pairing.cancel(result.id); return json(res, 409, { state: "unavailable" }); }
          let value: Active;
          const timer = setTimeout(() => end(value), Math.max(0, result.expires - Date.now()));
          const onSessionEnd = () => end(value);
          value = { id: result.id, db, pairing, timer, signal, onSessionEnd, receiptDb, lease, connectionId: input.connectionId, accountId: input.accountId };
          timer.unref(); active = value; adopted = true; signal.addEventListener("abort", onSessionEnd, { once: true });
          return json(res, 200, result);
        } finally { if (!adopted) { lease?.release(); receiptDb?.close(); db.close(); } }
      }
      const pair = active;
      if (!pair || pair.id !== input.id) return json(res, 409, { state: "unavailable" });
      if (input.action === "cancel") { end(pair); return json(res, 200, { state: "cancelled" }); }
      if (input.action === "status") return json(res, 200, pair.pairing.status(input.id));
      const result = input.action === "check" ? await pair.pairing.check(input.id, controller.signal) :
        pair.pairing.approve(input.id, input.senderId, input.conversationId, input.retentionDays);
      let credentialStored = false;
      if (result.state === "paired" && credentials) {
        const token = discovery.token(pair.connectionId, pair.accountId);
        if (token && !pair.signal.aborted && !controller.signal.aborted) {
          try { await credentials.request("put", pair.accountId, result.grantId, token); credentialStored = true; } catch {}
        }
      }
      if (active === pair && (result.state === "paired" || result.state === "unexpected" || result.state === "receipt-unknown" ||
          (result.state === "unavailable" && input.action === "check"))) end(pair);
      if (!controller.signal.aborted) return json(res, 200, result.state === "paired" ? { ...result, credentialStored } : result);
    } catch (error) {
      if (!controller.signal.aborted) {
        const status = (error as { status?: unknown })?.status;
        return json(res, status === 400 || status === 413 ? status : 503, { error: status === 400 || status === 413 ? "invalid-action" : "status-unavailable" });
      }
    }
    finally { res.off("close", disconnect); }
  };
}
