import type { DatabaseSync } from "node:sqlite";
import { createZaloInbox } from "./zalo-inbox.ts";
import { zaloWrite } from "./zalo-write.ts";
import type { ZaloPersonalDesktopCredentials } from "./zalo-personal-desktop-credentials.ts";

interface Listener {
  on(event: string, callback: (...args: never[]) => void): unknown;
  off(event: string, callback: (...args: never[]) => void): unknown;
  start(options: { retryOnClose: boolean }): void;
  stop(): void;
}
interface PersonalApi { getOwnId(): string; listener: Listener }
type Client = { login(credentials: unknown): Promise<PersonalApi> };
type State = "starting" | "connecting" | "listening" | "coverage-unknown" | "stopped";
type Active = { accountId: string; grantId: string; state: State; controller: AbortController; db: DatabaseSync; release: () => void; listener?: Listener; handlers: Map<string, (...args: never[]) => void> };
const id = /^[1-9][0-9]{0,31}$/;
const ignoreError = () => {};

export function createZaloPersonalRuntime(options: { enabled: () => boolean; credentials: ZaloPersonalDesktopCredentials;
  openDatabase: () => DatabaseSync; acquireLease: (accountId: string) => () => void; client?: () => Client; now?: () => number }) {
  let active: Active | undefined, last: { accountId: string; state: State } | undefined;
  const blocked = new Set<string>();
  const now = options.now ?? Date.now;
  function stop(accountId?: string, result: State = "stopped") {
    const session = active;
    if (!session || (accountId && session.accountId !== accountId)) return;
    active = undefined; last = { accountId: session.accountId, state: result };
    session.controller.abort();
    if (session.listener) {
      for (const [event, handler] of session.handlers) session.listener.off(event, handler);
      session.listener.on("error", ignoreError);
      try { session.listener.stop(); } catch {}
    }
    try { session.db.close(); } finally { session.release(); }
  }
  async function start(accountId: string, grantId: string, signal?: AbortSignal) {
    if (!options.enabled() || active || blocked.has(accountId) || !id.test(accountId)) throw Error("unavailable");
    const release = options.acquireLease(accountId);
    let db: DatabaseSync;
    try { db = options.openDatabase(); } catch { release(); throw Error("unavailable"); }
    let session: Active | undefined;
    const cancel = () => { if (session && active === session) stop(accountId); };
    try {
      const inbox = createZaloInbox(db, now), grant = inbox.grant(grantId);
      if (!grant || grant.adapter !== "personal" || grant.accountId !== accountId) throw Error("unavailable");
      session = { accountId, grantId, state: "starting", controller: new AbortController(), db, release, handlers: new Map() }; active = session; last = { accountId, state: "starting" };
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
      const current = () => active === session && options.enabled() && !blocked.has(accountId);
      if (!current()) throw Error("unavailable");
      const saved = await options.credentials.request("get", accountId);
      if (!current() || !saved.credential) throw Error("unavailable");
      const credentials: unknown = JSON.parse(saved.credential);
      const sdkSignal = session.controller.signal;
      const client = options.client?.() ?? new (await import("zca-js")).Zalo({ logging: false, selfListen: false, checkUpdate: false,
        polyfill: (input, init) => fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([sdkSignal, init.signal]) : sdkSignal }) }) as unknown as Client;
      if (!current()) throw Error("unavailable");
      const api = await client.login(credentials);
      if (!current() || api.getOwnId() !== accountId) throw Error("unavailable");
      const listener = api.listener; session.listener = listener;
      const on = (event: string, handler: (...args: never[]) => void) => { session!.handlers.set(event, handler); listener.on(event, handler); };
      on("connected", () => { if (current()) { session!.state = "listening"; last = { accountId, state: "listening" }; } });
      on("closed", () => { if (current()) stop(accountId, "coverage-unknown"); });
      on("error", () => { if (current()) stop(accountId, "coverage-unknown"); });
      on("message", ((message: unknown) => {
        if (!current() || session!.state !== "listening" || !message || typeof message !== "object") return;
        const incoming = message as { type?: unknown; threadId?: unknown; isSelf?: unknown; data?: unknown };
        if (incoming.isSelf !== false || incoming.threadId !== grant.conversationId ||
          incoming.type !== (grant.conversationType === "direct" ? 0 : 1) || !incoming.data || typeof incoming.data !== "object") return;
        const data = incoming.data as Record<string, unknown>;
        if (data.uidFrom !== grant.senderId || data.msgType !== "webchat" || typeof data.msgId !== "string" || !id.test(data.msgId) ||
          (grant.conversationType === "direct" ? data.uidFrom !== incoming.threadId || data.idTo !== accountId : data.idTo !== incoming.threadId) ||
          typeof data.ts !== "string" || !/^\d{13}$/.test(data.ts) || typeof data.content !== "string" || !data.content.trim() || data.content.length > 8000) return;
        try {
          const accepted = zaloWrite(db, () => {
            inbox.purgeExpired();
            const duplicate = db.prepare("SELECT 1 FROM zalo_events WHERE adapter='personal' AND accountId=? AND conversationId=? AND conversationType=? AND messageId=?")
              .get(accountId, grant.conversationId, grant.conversationType, data.msgId as string);
            if (duplicate) return true;
            const total = db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(text AS BLOB))), 0) AS bytes FROM zalo_events WHERE grantId=?")
              .get(grantId) as { count: number; bytes: number };
            const global = db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(text AS BLOB))), 0) AS bytes FROM zalo_events WHERE adapter='personal'")
              .get() as { count: number; bytes: number };
            const bytes = Buffer.byteLength(data.content as string, "utf8");
            if (total.count >= 2000 || total.bytes + bytes > 10_000_000 || global.count >= 10000 || global.bytes + bytes > 50_000_000) return false;
            inbox.accept({ adapter: "personal", accountId, conversationId: grant.conversationId, conversationType: grant.conversationType,
              senderId: grant.senderId, messageId: data.msgId as string, timestamp: Number(data.ts), text: data.content as string, direction: "incoming" }, grantId);
            return true;
          });
          if (!accepted) stop(accountId, "coverage-unknown");
        }
        catch { stop(accountId, "coverage-unknown"); }
      }) as (...args: never[]) => void);
      session.state = "connecting"; last = { accountId, state: "connecting" }; listener.start({ retryOnClose: false });
      return true;
    } catch {
      if (session && active === session) stop(accountId, "coverage-unknown");
      else if (!session) { try { db.close(); } finally { release(); } }
      throw Error("unavailable");
    } finally { signal?.removeEventListener("abort", cancel); }
  }
  function status(accountId: string) {
    if (!options.enabled()) { stop(); return "stopped"; }
    return active?.accountId === accountId ? active.state : last?.accountId === accountId ? last.state : "stopped";
  }
  function blockAccount(accountId: string) {
    if (blocked.has(accountId)) throw Error("unavailable");
    blocked.add(accountId); stop(accountId);
    return () => blocked.delete(accountId);
  }
  function activeGrantId(accountId: string) { return active?.accountId === accountId ? active.grantId : undefined; }
  return { start, stop, status, blockAccount, activeGrantId };
}
