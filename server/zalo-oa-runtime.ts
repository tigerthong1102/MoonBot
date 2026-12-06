import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import { createZaloInbox } from "./zalo-inbox.ts";
import { verifyZaloOaIdentity } from "./zalo-oa-identity.ts";
import { createZaloOaWebhookDoor } from "./zalo-oa-webhook-door.ts";
import { zaloWrite } from "./zalo-write.ts";

type Binding = { appId: string; accountId: string; endpoint: string; secret: string; expiresAt: number; candidates: Map<string, number> };
const id = /^[0-9]{1,32}$/;

/** Supervised local receiver. It never configures or removes a provider webhook. */
export function createZaloOaRuntime(options: { db: DatabaseSync; credentials: ZaloOaDesktopCredentials; enabled: () => boolean;
  request?: typeof fetch; now?: () => number }) {
  const { db, credentials, enabled } = options, now = options.now ?? Date.now, inbox = createZaloInbox(db, now);
  const bindings = new Map<string, Binding>(), versions = new Map<string, number>(), pending = new Map<string, Promise<void>>();
  const accountVersions = new Map<string, number>();
  const accountKey = (appId: string, accountId: string) => JSON.stringify([appId, accountId]);
  const pendingAccounts = new Map<string, string>();
  function begin(appId: string, accountId: string) {
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    pending.set(appId, done); pendingAccounts.set(appId, accountId);
    return () => { if (pending.get(appId) === done) { pending.delete(appId); pendingAccounts.delete(appId); }
      if (![...bindings.values()].some(row => row.appId === appId && row.accountId === accountId)) accountVersions.delete(accountKey(appId, accountId)); finish(); };
  }
  db.exec(`CREATE TABLE IF NOT EXISTS zalo_oa_endpoints (
    appId TEXT PRIMARY KEY, accountId TEXT NOT NULL UNIQUE, endpoint TEXT NOT NULL UNIQUE
  )`);
  const stop = (appId: string) => {
    versions.set(appId, (versions.get(appId) ?? 0) + 1);
    for (const [endpoint, binding] of bindings) if (binding.appId === appId) bindings.delete(endpoint);
    for (const key of accountVersions.keys()) if (JSON.parse(key)[0] === appId && accountKey(appId, pendingAccounts.get(appId) ?? "") !== key) accountVersions.delete(key);
  };
  const invalidateAccount = (appId: string, accountId: string) => {
    if (pendingAccounts.get(appId) !== accountId && ![...bindings.values()].some(row => row.appId === appId && row.accountId === accountId)) return;
    const key = accountKey(appId, accountId);
    accountVersions.set(key, (accountVersions.get(key) ?? 0) + 1);
  };
  const stopAccount = (appId: string, accountId: string) => {
    invalidateAccount(appId, accountId);
    for (const [endpoint, binding] of bindings) if (binding.appId === appId && binding.accountId === accountId) bindings.delete(endpoint);
    if (pendingAccounts.get(appId) !== accountId) accountVersions.delete(accountKey(appId, accountId));
  };
  const resolve = (endpoint: string) => {
    const binding = bindings.get(endpoint);
    if (!binding) return;
    if (!enabled()) { stop(binding.appId); return; }
    if (binding.expiresAt <= now()) { stop(binding.appId); return; }
    return { appId: binding.appId, accountId: binding.accountId, secret: binding.secret, inbox,
      grantForSender(senderId: string) {
        if (!enabled() || bindings.get(endpoint) !== binding) return;
        const row = db.prepare("SELECT grantId FROM zalo_grants WHERE adapter='oa' AND accountId=? AND conversationId=? AND senderId=? AND conversationType='direct'")
          .get(binding.accountId, senderId, senderId) as { grantId: string } | undefined;
        if (row) return row.grantId;
        const time = now();
        for (const [sender, expires] of binding.candidates) if (expires <= time) binding.candidates.delete(sender);
        if (binding.candidates.size < 50) binding.candidates.set(senderId, time + 15 * 60_000);
        return;
      } };
  };
  return {
    door: createZaloOaWebhookDoor(resolve),
    async activate(appId: string, accountId: string, signal: AbortSignal) {
      if (!enabled() || !id.test(appId) || !id.test(accountId) || signal.aborted || pending.has(appId) || db.isTransaction) return;
      const finish = begin(appId, accountId);
      const version = versions.get(appId) ?? 0;
      const key = accountKey(appId, accountId), accountVersion = accountVersions.get(key) ?? 0;
      const current = () => enabled() && !signal.aborted && (versions.get(appId) ?? 0) === version && (accountVersions.get(key) ?? 0) === accountVersion;
      try {
        await credentials.request("fence", "0", "0");
        if (!current()) return;
        const stored = (await credentials.request("get", appId, accountId)).credential;
        if (!stored || !current() || stored.value.expiresAt <= now()) return;
        await verifyZaloOaIdentity(accountId, stored.value.accessToken, signal, options.request);
        if (!current()) return;
        const endpoint = zaloWrite(db, () => {
          if (!current()) return;
          const existing = db.prepare("SELECT accountId,endpoint FROM zalo_oa_endpoints WHERE appId=?").get(appId) as
            { accountId: string; endpoint: string } | undefined;
          if (existing) return existing.accountId === accountId ? existing.endpoint : undefined;
          const created = randomBytes(18).toString("base64url");
          db.prepare("INSERT INTO zalo_oa_endpoints(appId,accountId,endpoint) VALUES(?,?,?)").run(appId, accountId, created);
          return created;
        });
        if (!endpoint || !current()) return;
        stop(appId);
        bindings.set(endpoint, { appId, accountId, endpoint, secret: stored.value.webhookSecret, expiresAt: stored.value.expiresAt, candidates: new Map() });
        return { endpoint, path: `/hooks/zalo-oa/${endpoint}` };
      } catch { return; }
      finally { finish(); }
    },
    async refreshActive(appId: string, accountId: string, signal: AbortSignal, expectedExpiresAt?: number) {
      if (!enabled() || signal.aborted) return;
      const waiting = pending.get(appId);
      if (waiting) {
        let cancel!: () => void;
        const stopped = new Promise<void>(resolve => { cancel = resolve; signal.addEventListener("abort", cancel, { once: true }); });
        try { await Promise.race([waiting, stopped]); }
        finally { signal.removeEventListener("abort", cancel); }
      }
      const binding = [...bindings.values()].find(row => row.appId === appId && row.accountId === accountId);
      if (!binding || !enabled() || signal.aborted || pending.has(appId) || binding.expiresAt === expectedExpiresAt) return;
      const version = versions.get(appId) ?? 0;
      const key = accountKey(appId, accountId), accountVersion = accountVersions.get(key) ?? 0;
      const current = () => enabled() && !signal.aborted && (versions.get(appId) ?? 0) === version &&
        (accountVersions.get(key) ?? 0) === accountVersion && bindings.get(binding.endpoint) === binding;
      const finish = begin(appId, accountId);
      try {
        await credentials.request("fence", "0", "0");
        if (!current()) return;
        const stored = (await credentials.request("get", appId, accountId)).credential;
        if (!stored || !current() || stored.value.expiresAt <= now()) return;
        await verifyZaloOaIdentity(accountId, stored.value.accessToken, signal, options.request);
        if (!current()) return;
        binding.secret = stored.value.webhookSecret; binding.expiresAt = stored.value.expiresAt;
        accountVersions.set(key, (accountVersions.get(key) ?? 0) + 1);
      } catch { return; }
      finally { finish(); }
    },
    stop, stopAccount, invalidateAccount,
    receiverGuard(appId: string, accountId: string) {
      const binding = [...bindings.values()].find(row => row.appId === appId && row.accountId === accountId);
      const key = accountKey(appId, accountId), version = accountVersions.get(key) ?? 0;
      return () => !!binding && enabled() && bindings.get(binding.endpoint) === binding && binding.expiresAt > now() && (accountVersions.get(key) ?? 0) === version;
    },
    shutdown() {
      for (const appId of new Set([...pending.keys(), ...[...bindings.values()].map(row => row.appId)])) stop(appId);
    },
    status(appId: string, accountId: string) {
      if (!enabled()) { stop(appId); return; }
      const binding = [...bindings.values()].find(row => row.appId === appId && row.accountId === accountId);
      if (!binding || binding.expiresAt <= now()) return;
      const time = now();
      for (const [sender, expires] of binding.candidates) if (expires <= time) binding.candidates.delete(sender);
      const grants = db.prepare("SELECT grantId,senderId,retentionDays FROM zalo_grants WHERE adapter='oa' AND accountId=? ORDER BY since,grantId")
        .all(accountId) as { grantId: string; senderId: string; retentionDays: number }[];
      return { path: `/hooks/zalo-oa/${binding.endpoint}`, candidates: [...binding.candidates.keys()], grants };
    },
    read(appId: string, accountId: string, grantId: string, after?: { timestamp: number; messageId: string }) {
      const binding = [...bindings.values()].find(row => row.appId === appId && row.accountId === accountId);
      const grant = inbox.grant(grantId);
      if (!enabled() || !binding || binding.expiresAt <= now() || !grant || grant.adapter !== "oa" || grant.accountId !== accountId) return;
      return inbox.read(grantId, 100, after);
    },
    revoke(appId: string, accountId: string, grantId: string) {
      const binding = [...bindings.values()].find(row => row.appId === appId && row.accountId === accountId);
      const grant = inbox.grant(grantId);
      if (!enabled() || !binding || binding.expiresAt <= now() || !grant || grant.adapter !== "oa" || grant.accountId !== accountId) return false;
      return inbox.revoke(grantId);
    },
    candidates(appId: string) {
      if (!enabled()) return [];
      const binding = [...bindings.values()].find(row => row.appId === appId);
      if (!binding || binding.expiresAt <= now()) return [];
      const time = now();
      for (const [sender, expires] of binding.candidates) if (expires <= time) binding.candidates.delete(sender);
      return [...binding.candidates.keys()];
    },
    approve(appId: string, accountId: string, senderId: string, retentionDays: number) {
      if (!enabled() || !id.test(senderId) || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365 || db.isTransaction) return;
      const binding = [...bindings.values()].find(row => row.appId === appId && row.accountId === accountId);
      if (!binding || binding.expiresAt <= now() || (binding.candidates.get(senderId) ?? 0) <= now()) return;
      return zaloWrite(db, () => {
        if (!enabled() || bindings.get(binding.endpoint) !== binding || binding.expiresAt <= now() || (binding.candidates.get(senderId) ?? 0) <= now()) return;
        const grantId = inbox.enroll({ adapter: "oa", accountId, conversationId: senderId, senderId, conversationType: "direct", retentionDays });
        binding.candidates.delete(senderId);
        return grantId;
      });
    },
    remove(appId: string, accountId: string) {
      const owner = db.prepare("SELECT appId FROM zalo_oa_endpoints WHERE accountId=?").get(accountId) as { appId: string } | undefined;
      if (!owner) return !db.prepare("SELECT 1 FROM zalo_grants WHERE adapter='oa' AND accountId=?").get(accountId);
      // A different app's authorization does not own this receiver or its grants.
      if (owner.appId !== appId) return true;
      stop(appId);
      return zaloWrite(db, () => {
        if (!db.prepare("SELECT 1 FROM zalo_oa_endpoints WHERE appId=? AND accountId=?").get(appId, accountId)) return false;
        inbox.revokeAccount("oa", accountId);
        db.prepare("DELETE FROM zalo_oa_endpoints WHERE appId=? AND accountId=?").run(appId, accountId);
        return true;
      });
    },
  };
}
