import { homedir } from "node:os";
import { isIP } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import { openZaloPrivateDatabase } from "./zalo-private-database.ts";
import { createZaloOaRuntime } from "./zalo-oa-runtime.ts";
import { createZaloOaApprovedReply } from "./zalo-oa-approved-reply.ts";
import { zaloSendLedger } from "./zalo-send-receipts.ts";
import type { IngressDoor } from "./webhook-ingress.ts";

function publicOrigin(input: string | undefined) {
  const url = input ? URL.parse(input) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password || url.href !== url.origin + "/" ||
    isIP(url.hostname) || !url.hostname.includes(".") || /\.(localhost|local|internal)\.?$/i.test(url.hostname)) return;
  return url.origin;
}

/** Runtime opens the private inbox only for an explicit local activation. */
export function createZaloOaRuntimeHost(options: { credentials: ZaloOaDesktopCredentials; enabled: () => boolean;
  publicBase?: string; home?: () => string; request?: typeof fetch; ingressAvailable?: () => boolean; replyEnabled?: () => boolean }) {
  let db: DatabaseSync | undefined, runtime: ReturnType<typeof createZaloOaRuntime> | undefined, closed = false;
  const starting = new Map<string, string>();
  const removing = new Set<string>();
  const mutating = new Map<string, string>();
  const blocked = (appId: string, accountId: string) => removing.has(appId) || mutating.get(appId) === accountId;
  function get(create: boolean) {
    if (closed) throw Error("unavailable");
    if (!runtime) {
      db = openZaloPrivateDatabase((options.home ?? homedir)(), "oa-inbox.sqlite", create);
      try {
        // OA has its own bounded database: reclaim free pages on deletion and cap allocation.
        db.exec("PRAGMA journal_mode=DELETE; PRAGMA auto_vacuum=FULL; PRAGMA journal_size_limit=1048576");
        const pageSize = (db.prepare("PRAGMA page_size").get() as { page_size: number }).page_size;
        if (!Number.isInteger(pageSize) || pageSize < 512 || pageSize > 65536) throw Error("unsafe-storage");
        const limit = Math.floor(128 * 1024 * 1024 / pageSize);
        db.exec(`PRAGMA max_page_count=${limit}`);
        const vacuum = db.prepare("PRAGMA auto_vacuum").get() as { auto_vacuum: number };
        const pages = db.prepare("PRAGMA max_page_count").get() as { max_page_count: number };
        const journal = db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
        if (vacuum.auto_vacuum !== 1 || pages.max_page_count > limit || journal.journal_mode !== "delete") throw Error("unsafe-storage");
        runtime = createZaloOaRuntime({ db, credentials: options.credentials, enabled: options.enabled, request: options.request });
      }
      catch { db.close(); db = undefined; throw Error("unavailable"); }
    }
    return runtime;
  }
  const door: IngressDoor = async (req, res, url) => runtime ? await runtime.door(req, res, url) : false;
  return {
    door,
    async activate(appId: string, accountId: string, signal: AbortSignal) {
      const origin = publicOrigin(options.publicBase);
      if (!options.enabled() || options.ingressAvailable?.() === false || !origin || signal.aborted || starting.has(appId) || blocked(appId, accountId)) return;
      starting.set(appId, accountId);
      const cancel = () => runtime?.invalidateAccount(appId, accountId);
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const binding = await get(true).activate(appId, accountId, signal);
        if (!options.enabled() || options.ingressAvailable?.() === false || signal.aborted || blocked(appId, accountId)) { if (binding) runtime?.stopAccount(appId, accountId); return; }
        return binding ? { url: origin + binding.path } : undefined;
      } catch { return; }
      finally { signal.removeEventListener("abort", cancel); starting.delete(appId); }
    },
    status(appId: string, accountId: string) {
      const status = runtime?.status(appId, accountId), origin = publicOrigin(options.publicBase);
      if (!status || !origin) return;
      const replyAvailable = options.replyEnabled?.() === true;
      return { ...status, url: origin + status.path, replyAvailable,
        replyHeld: replyAvailable && !!db && zaloSendLedger(db, accountId).held() };
    },
    approve: (appId: string, accountId: string, senderId: string, days: number) => runtime?.approve(appId, accountId, senderId, days),
    read: (appId: string, accountId: string, grantId: string, after?: { timestamp: number; messageId: string }) => runtime?.read(appId, accountId, grantId, after),
    revoke: (appId: string, accountId: string, grantId: string) => runtime?.revoke(appId, accountId, grantId) ?? false,
    async refreshActive(appId: string, accountId: string, signal: AbortSignal, expectedExpiresAt?: number) {
      if (!blocked(appId, accountId)) await runtime?.refreshActive(appId, accountId, signal, expectedExpiresAt);
    },
    previewReply(appId: string, accountId: string, grantId: string, sourceId: string, text: string) {
      if (!db || !runtime || !options.replyEnabled?.() || blocked(appId, accountId) || !runtime.status(appId, accountId)) return;
      const allowed = () => options.replyEnabled?.() === true && !blocked(appId, accountId) && !!runtime?.status(appId, accountId);
      return createZaloOaApprovedReply(db, appId, accountId, allowed).preview(grantId, sourceId, text);
    },
    async sendReply(appId: string, accountId: string, input: { grantId: string; sourceId: string; actionId: string; digest: string; text: string }, signal: AbortSignal) {
      if (!db || !runtime || !options.replyEnabled?.() || blocked(appId, accountId) || !runtime.status(appId, accountId) || signal.aborted) return { state: "changed" } as const;
      const receiverCurrent = runtime.receiverGuard(appId, accountId);
      let started = false;
      try {
        await options.credentials.request("fence", "0", "0");
        const credential = (await options.credentials.request("get", appId, accountId)).credential;
        if (!credential || credential.value.expiresAt <= Date.now() || signal.aborted || !db) return { state: "changed" } as const;
        const allowed = () => options.replyEnabled?.() === true && receiverCurrent() && credential.value.expiresAt > Date.now() &&
          !blocked(appId, accountId) && !!runtime?.status(appId, accountId);
        const store = createZaloOaApprovedReply(db, appId, accountId, allowed);
        started = true;
        return await store.send(input, credential.value.accessToken, signal, options.request);
      } catch { return started ? { state: "unknown" } as const : { state: "changed" } as const; }
    },
    stop: (appId: string) => { runtime?.stop(appId); },
    stopAccount: (appId: string, accountId: string) => { runtime?.stopAccount(appId, accountId); },
    beginCredentialMutation(appId: string, accountId: string) {
      if (removing.has(appId) || mutating.has(appId) || (starting.has(appId) && starting.get(appId) !== accountId)) throw Error("unavailable");
      mutating.set(appId, accountId);
      return { stop: () => runtime?.stopAccount(appId, accountId), invalidate: () => runtime?.invalidateAccount(appId, accountId), release: () => { mutating.delete(appId); } };
    },
    beginRemoval(appId: string, accountId: string) {
      if (removing.has(appId) || mutating.has(appId)) return;
      const pendingAccount = starting.get(appId);
      if (pendingAccount && pendingAccount !== accountId) return;
      removing.add(appId);
      if (pendingAccount) runtime?.stop(appId);
      try {
        if (!get(false).remove(appId, accountId)) { removing.delete(appId); return; }
      } catch (error) {
        if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") { removing.delete(appId); return; }
      }
      return () => { removing.delete(appId); };
    },
    close() { closed = true; runtime?.shutdown(); db?.close(); runtime = undefined; db = undefined; },
  };
}
