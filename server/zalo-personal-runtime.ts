import type { DatabaseSync } from "node:sqlite";
import { createZaloInbox } from "./zalo-inbox.ts";
import { zaloWrite } from "./zalo-write.ts";
import { createZaloPersonalAuto } from "./zalo-personal-auto.ts";
import { createZaloOwnerDraft } from "./zalo-owner-local-text.ts";
import type { ZaloPersonalDesktopCredentials } from "./zalo-personal-desktop-credentials.ts";

interface Listener {
  on(event: string, callback: (...args: never[]) => void): unknown;
  off(event: string, callback: (...args: never[]) => void): unknown;
  start(options: { retryOnClose: boolean }): void;
  stop(): void;
}
interface PersonalApi { getOwnId(): string; listener: Listener; sendMessage?: (text: string, threadId: string, type: number) => Promise<unknown>;
  getAllFriends?: (count: number, page: number) => Promise<unknown>; getContext?: () => { loginInfo?: { send2me_id?: unknown } } }
type Client = { login(credentials: unknown): Promise<PersonalApi> };
type State = "starting" | "connecting" | "listening" | "coverage-unknown" | "stopped";
type Active = { accountId: string; grantId: string; state: State; controller: AbortController; db: DatabaseSync; release: () => void; listener?: Listener; api?: PersonalApi;
  auto?: ReturnType<typeof createZaloPersonalAuto>; selfScope?: boolean; sending?: boolean; sendingDone?: Promise<void>; pendingStop?: State; handlers: Map<string, (...args: never[]) => void> };
const id = /^[1-9][0-9]{0,31}$/;
const ignoreError = () => {};

export function createZaloPersonalRuntime(options: { enabled: () => boolean; credentials: ZaloPersonalDesktopCredentials;
  openDatabase: () => DatabaseSync; acquireLease: (accountId: string) => () => void; client?: (selfListen: boolean) => Client; now?: () => number; sendTimeoutMs?: number;
  autoConfig?: () => string | undefined; createDraft?: typeof createZaloOwnerDraft }) {
  let active: Active | undefined, last: { accountId: string; state: State } | undefined;
  let draftCleanup: Promise<void> = Promise.resolve();
  const blocked = new Set<string>();
  const directories = new Set<AbortController>();
  const now = options.now ?? Date.now;
  function stop(accountId?: string, result: State = "stopped", force = false): boolean {
    const session = active;
    if (!session || (accountId && session.accountId !== accountId)) return true;
    if (session.sending && !force) { session.pendingStop = result; return false; }
    active = undefined; last = { accountId: session.accountId, state: result };
    session.auto?.stop();
    session.controller.abort();
    if (session.listener) {
      for (const [event, handler] of session.handlers) session.listener.off(event, handler);
      session.listener.on("error", ignoreError);
      try { session.listener.stop(); } catch {}
    }
    try { session.db.close(); } finally { session.release(); }
    return true;
  }
  async function start(accountId: string, grantId: string, automatic = false, signal?: AbortSignal) {
    if (!options.enabled() || active || blocked.has(accountId) || !id.test(accountId)) throw Error("unavailable");
    const model = automatic ? options.autoConfig?.() : undefined;
    if (automatic && !model) throw Error("unavailable");
    const release = options.acquireLease(accountId);
    let db: DatabaseSync;
    try { db = options.openDatabase(); } catch { release(); throw Error("unavailable"); }
    let session: Active | undefined;
    const cancel = () => { if (session && active === session) stop(accountId); };
    try {
      const inbox = createZaloInbox(db, now), grant = inbox.grant(grantId);
      if (!grant || grant.adapter !== "personal" || grant.accountId !== accountId) throw Error("unavailable");
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_send_receipts'").get())
        db.exec("CREATE INDEX IF NOT EXISTS zalo_personal_unknown_receipts ON zalo_personal_send_receipts(accountId) WHERE state='unknown'");
      const selfScope = grant.conversationType === "direct" && grant.senderId === accountId;
      session = { accountId, grantId, selfScope, state: "starting", controller: new AbortController(), db, release, handlers: new Map() }; active = session; last = { accountId, state: "starting" };
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
      const current = () => active === session && options.enabled() && !blocked.has(accountId) && !session?.pendingStop;
      if (!current()) throw Error("unavailable");
      const draft = model ? (options.createDraft ?? createZaloOwnerDraft)(model) : undefined;
      if (model && draft) session.auto = createZaloPersonalAuto({ db, accountId, grantId, now,
        allowed: () => {
          if (!current() || session?.state !== "listening" || options.autoConfig?.() !== model) return false;
          const scope = inbox.grant(grantId);
          return !!scope && scope.adapter === "personal" && scope.accountId === accountId && scope.senderId === grant.senderId &&
            scope.conversationId === grant.conversationId && scope.conversationType === grant.conversationType;
        },
        draft: async (text, draftSignal, beforePrompt) => {
          const previous = draftCleanup;
          let releaseDraft!: () => void;
          draftCleanup = new Promise<void>(resolve => { releaseDraft = resolve; });
          try {
            await previous;
            if (draftSignal.aborted || !beforePrompt()) return undefined;
            const result = await draft(text, draftSignal, beforePrompt);
            if (!selfScope || typeof result !== "string" || result.length <= 1988) return result;
            return `${result.slice(0, 1987).replace(/[\uD800-\uDBFF]$/, "")}…`;
          } finally { releaseDraft(); }
        }, pendingSend: () => session?.sendingDone,
        send: (sourceId, text) => send(accountId, grantId, sourceId, text) });
      const saved = await options.credentials.request("get", accountId);
      if (!current() || !saved.credential) throw Error("unavailable");
      const credentials: unknown = JSON.parse(saved.credential);
      const sdkSignal = session.controller.signal;
      const client = options.client?.(selfScope) ?? new (await import("zca-js")).Zalo({ logging: false, selfListen: selfScope, checkUpdate: false,
        polyfill: (input, init) => fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([sdkSignal, init.signal]) : sdkSignal }) }) as unknown as Client;
      if (!current()) throw Error("unavailable");
      const api = await client.login(credentials);
      if (!current() || api.getOwnId() !== accountId || (selfScope && api.getContext?.().loginInfo?.send2me_id !== grant.conversationId)) throw Error("unavailable");
      const listener = api.listener; session.listener = listener; session.api = api;
      const on = (event: string, handler: (...args: never[]) => void) => { session!.handlers.set(event, handler); listener.on(event, handler); };
      on("connected", () => { if (current()) { session!.state = "listening"; last = { accountId, state: "listening" }; session!.auto?.kick(); } });
      on("closed", () => { if (current()) stop(accountId, "coverage-unknown"); });
      on("error", () => { if (current()) stop(accountId, "coverage-unknown"); });
      on("message", ((message: unknown) => {
        if (!current() || session!.state !== "listening" || !message || typeof message !== "object") return;
        const incoming = message as { type?: unknown; threadId?: unknown; isSelf?: unknown; data?: unknown };
        if (incoming.isSelf !== selfScope || incoming.threadId !== grant.conversationId ||
          incoming.type !== (grant.conversationType === "direct" ? 0 : 1) || !incoming.data || typeof incoming.data !== "object") return;
        const data = incoming.data as Record<string, unknown>;
        if (data.uidFrom !== grant.senderId || data.msgType !== "webchat" || typeof data.msgId !== "string" || !id.test(data.msgId) ||
          (selfScope ? data.idTo !== grant.conversationId : grant.conversationType === "direct" ? data.uidFrom !== incoming.threadId || data.idTo !== accountId : data.idTo !== incoming.threadId) ||
          typeof data.ts !== "string" || !/^\d{13}$/.test(data.ts) || typeof data.content !== "string" || !data.content.trim() || data.content.length > 8000) return;
        if (selfScope && (!data.content.startsWith("/startupbot ") || !data.content.slice(12).trim())) return;
        const text = selfScope ? data.content.slice(12).trim() : data.content;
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
            const bytes = Buffer.byteLength(text, "utf8");
            if (total.count >= 2000 || total.bytes + bytes > 10_000_000 || global.count >= 10000 || global.bytes + bytes > 50_000_000) return false;
            const receipt = inbox.accept({ adapter: "personal", accountId, conversationId: grant.conversationId, conversationType: grant.conversationType,
              senderId: grant.senderId, messageId: data.msgId as string, timestamp: Number(data.ts), text, direction: "incoming" }, grantId);
            if (receipt === "persisted" && session?.auto && !session.auto.enqueue(data.msgId as string)) throw Error("queue-unavailable");
            return true;
          });
          if (!accepted) stop(accountId, "coverage-unknown");
          else session?.auto?.kick();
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
    if (!options.enabled()) return stop() ? "stopped" : "stopping";
    return active?.accountId === accountId ? active.pendingStop ? "stopping" : active.sending ? "sending" : active.state : last?.accountId === accountId ? last.state : "stopped";
  }
  function blockAccount(accountId: string) {
    if (blocked.has(accountId) || (active?.accountId === accountId && active.sending)) throw Error("unavailable");
    blocked.add(accountId); stop(accountId);
    return () => blocked.delete(accountId);
  }
  function blockIdleAccount(accountId: string) {
    if (active || blocked.has(accountId)) throw Error("unavailable");
    blocked.add(accountId);
    return () => blocked.delete(accountId);
  }
  async function send(accountId: string, grantId: string, sourceId: string, text: string) {
    const session = active;
    if (!session || session.accountId !== accountId || session.grantId !== grantId || session.state !== "listening" || session.sending ||
      session.pendingStop || !options.enabled() || blocked.has(accountId) || !id.test(sourceId) || typeof text !== "string" ||
      !text.trim() || text.length > 2000 || !session.api?.sendMessage) throw Error("unavailable");
    const { db } = session, inbox = createZaloInbox(db, now), grant = inbox.grant(grantId);
    if (!grant || grant.adapter !== "personal" || grant.accountId !== accountId) throw Error("unavailable");
    const outgoing = session.selfScope ? `StartupBot: ${text}` : text;
    if (outgoing.length > 2000) throw Error("unavailable");
    db.exec(`CREATE TABLE IF NOT EXISTS zalo_personal_send_receipts (
      accountId TEXT NOT NULL, grantId TEXT NOT NULL REFERENCES zalo_grants ON DELETE CASCADE,
      sourceId TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY(accountId,grantId,sourceId));
      CREATE INDEX IF NOT EXISTS zalo_personal_unknown_receipts ON zalo_personal_send_receipts(accountId) WHERE state='unknown';
      CREATE TABLE IF NOT EXISTS zalo_personal_account_holds(accountId TEXT PRIMARY KEY)`);
    const claimed = zaloWrite(db, () => {
      const source = db.prepare("SELECT 1 FROM zalo_events WHERE grantId=? AND messageId=? AND direction='incoming' AND expires>?").get(grantId, sourceId, now());
      if (!source || !inbox.grant(grantId)) return "unavailable";
      if (db.prepare("SELECT 1 FROM zalo_personal_account_holds WHERE accountId=?").get(accountId)) return "held";
      const prior = db.prepare("SELECT state FROM zalo_personal_send_receipts WHERE accountId=? AND grantId=? AND sourceId=?").get(accountId, grantId, sourceId) as { state: string } | undefined;
      if (prior) return prior.state === "sent" ? "already-sent" : "unknown";
      if (db.prepare("SELECT 1 FROM zalo_personal_send_receipts WHERE accountId=? AND state='unknown' LIMIT 1").get(accountId)) return "held";
      db.prepare("INSERT INTO zalo_personal_send_receipts VALUES(?,?,?,'unknown',?)").run(accountId, grantId, sourceId, now());
      return "dispatch";
    });
    if (claimed !== "dispatch") return claimed;
    session.sending = true;
    let completeSend!: () => void;
    session.sendingDone = new Promise<void>(resolve => { completeSend = resolve; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error("timeout")), options.sendTimeoutMs ?? 30000); timer.unref(); });
      const response = await Promise.race([session.api.sendMessage(outgoing, grant.conversationId, grant.conversationType === "direct" ? 0 : 1), timeout]);
      const row = response && typeof response === "object" ? response as { msgId?: unknown; message?: { msgId?: unknown } } : undefined;
      const messageId = row?.msgId ?? row?.message?.msgId;
      if ((typeof messageId !== "string" && typeof messageId !== "number") || !/^[1-9][0-9]{0,31}$/.test(String(messageId))) return "unknown";
      if (active !== session || !options.enabled() || blocked.has(accountId)) return "unknown";
      const saved = db.prepare("UPDATE zalo_personal_send_receipts SET state='sent' WHERE accountId=? AND grantId=? AND sourceId=? AND state='unknown'")
        .run(accountId, grantId, sourceId);
      return saved.changes === 1 ? "sent" : "unknown";
    } catch { return "unknown"; }
    finally {
      if (timer) clearTimeout(timer);
      session.sending = false;
      session.sendingDone = undefined; completeSend();
      if (session.pendingStop && active === session) stop(accountId, session.pendingStop);
    }
  }
  function shutdown() { for (const controller of directories) controller.abort(); stop(undefined, "stopped", true); }
  async function inspect<T>(accountId: string, signal: AbortSignal, inspectApi: (api: PersonalApi, signal: AbortSignal) => Promise<T>) {
    if (!options.enabled() || active || blocked.has(accountId) || !id.test(accountId) || signal.aborted) throw Error("unavailable");
    blocked.add(accountId);
    let release: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController(), cancel = () => controller.abort();
    directories.add(controller);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      release = options.acquireLease(accountId);
      timer = setTimeout(cancel, 30000); timer.unref();
      const wait = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(Error("unavailable")), { once: true }));
      const work = (async () => {
        const saved = await options.credentials.request("get", accountId);
        if (controller.signal.aborted || !options.enabled() || !saved.credential) throw Error("unavailable");
        const client = options.client?.(false) ?? new (await import("zca-js")).Zalo({ logging: false, selfListen: false, checkUpdate: false,
          polyfill: (input, init) => fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal }) }) as unknown as Client;
        if (controller.signal.aborted || !options.enabled()) throw Error("unavailable");
        const api = await client.login(JSON.parse(saved.credential) as unknown);
        if (controller.signal.aborted || !options.enabled() || api.getOwnId() !== accountId) throw Error("unavailable");
        const result = await inspectApi(api, controller.signal);
        if (controller.signal.aborted || !options.enabled()) throw Error("unavailable");
        return result;
      })();
      return await Promise.race([work, wait]);
    } finally {
      controller.abort(); if (timer) clearTimeout(timer); signal.removeEventListener("abort", cancel);
      directories.delete(controller);
      try { release?.(); } finally { blocked.delete(accountId); }
    }
  }
  async function selfConversation(accountId: string, signal: AbortSignal) {
    return inspect(accountId, signal, async api => {
      const value = api.getContext?.().loginInfo?.send2me_id;
      if (typeof value !== "string" || !id.test(value)) throw Error("unavailable");
      return value;
    });
  }
  async function directory(accountId: string, page: number, signal: AbortSignal) {
    if (!Number.isInteger(page) || page < 1 || page > 200) throw Error("unavailable");
    return inspect(accountId, signal, async (api, signal) => {
        if (!api.getAllFriends) throw Error("unavailable");
        const raw = await api.getAllFriends(100, page);
        if (signal.aborted || !options.enabled() || !Array.isArray(raw) || raw.length > 100) throw Error("unavailable");
        const friends: { id: string; name: string }[] = [], seen = new Set<string>();
        for (const value of raw) {
          if (!value || typeof value !== "object") continue;
          const row = value as Record<string, unknown>, friendId = row.userId;
          if (typeof friendId !== "string" || !id.test(friendId) || friendId === accountId || seen.has(friendId)) continue;
          const label = [row.displayName, row.zaloName, row.username].find(name => typeof name === "string" && !!name.trim());
          const name = typeof label === "string" ? label.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, "").trim().slice(0, 128) : friendId;
          friends.push({ id: friendId, name: name || friendId }); seen.add(friendId);
        }
        return { friends, hasMore: raw.length === 100 };
    });
  }
  function autoStatus(accountId: string) { return active?.accountId === accountId ? active.auto?.status() : undefined; }
  function oversizedCount(accountId: string) {
    const session = active;
    if (!session || session.accountId !== accountId || !session.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_oversized'").get()) return 0;
    return (session.db.prepare(`SELECT count(*) AS count FROM zalo_personal_oversized o JOIN zalo_events e ON e.grantId=o.grantId AND e.messageId=o.sourceId
      WHERE o.grantId=? AND e.expires>? AND NOT EXISTS
      (SELECT 1 FROM zalo_personal_send_receipts r WHERE r.accountId=? AND r.grantId=o.grantId AND r.sourceId=o.sourceId)`).get(session.grantId, now(), accountId) as { count: number }).count;
  }
  function manualCount(accountId: string) {
    const session = active;
    if (!session || session.accountId !== accountId || !session.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_overflow'").get()) return oversizedCount(accountId);
    return (session.db.prepare(`SELECT count(*) AS count FROM (SELECT grantId,sourceId FROM zalo_personal_oversized UNION SELECT grantId,sourceId FROM zalo_personal_overflow) o
      JOIN zalo_events e ON e.grantId=o.grantId AND e.messageId=o.sourceId WHERE o.grantId=? AND e.expires>? AND NOT EXISTS
      (SELECT 1 FROM zalo_personal_send_receipts r WHERE r.accountId=? AND r.grantId=o.grantId AND r.sourceId=o.sourceId)`).get(session.grantId, now(), accountId) as { count: number }).count;
  }
  function activeScope(accountId: string) { return active?.accountId === accountId ? { grantId: active.grantId, automatic: !!active.auto } : undefined; }
  function sendHeld(accountId: string) {
    const session = active;
    if (session?.accountId === accountId && session.sending) return false;
    const db = session?.accountId === accountId ? session.db : options.openDatabase();
    try {
      const holds = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_account_holds'").get();
      return (!!holds && !!db.prepare("SELECT 1 FROM zalo_personal_account_holds WHERE accountId=?").get(accountId)) ||
        (!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_send_receipts'").get() &&
        !!db.prepare("SELECT 1 FROM zalo_personal_send_receipts WHERE accountId=? AND state='unknown' LIMIT 1").get(accountId));
    }
    finally { if (db !== session?.db) db.close(); }
  }
  function autoAvailable() { return options.enabled() && !!options.autoConfig?.(); }
  function activeGrantId(accountId: string) { return active?.accountId === accountId ? active.grantId : undefined; }
  return { start, stop, status, blockAccount, blockIdleAccount, send, shutdown, autoStatus, autoAvailable, activeScope, oversizedCount, manualCount, sendHeld, activeGrantId, directory, selfConversation };
}
