import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { createZaloInbox } from "./zalo-inbox.ts";
import { createZaloSupervisedPairingReader, ZaloOfficialError } from "./zalo-official.ts";
import { zaloWrite } from "./zalo-write.ts";

const identifier = /^[A-Za-z0-9_.:-]{1,128}$/;
type Pair = { id: string; accountId: string; connectionId: string; token: string; lease: string;
  started: number; expires: number; digest: Buffer; attempts: number; pollDispatched?: boolean; senderId?: string; conversationId?: string };
const hash = (value: string) => createHash("sha256").update(value).digest();

export function createZaloOwnerPairing(options: {
  db: DatabaseSync;
  token: (connectionId: string, accountId: string) => string | undefined;
  sessionSignal: (connectionId: string, accountId: string) => AbortSignal | undefined;
  sessionExpires: (connectionId: string, accountId: string) => number | undefined;
  allowed: () => boolean;
  request?: typeof fetch;
  now?: () => number;
}) {
  const now = options.now ?? Date.now, inbox = createZaloInbox(options.db, now);
  let current: Pair | undefined, operation: AbortController | undefined, generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let removeSessionListener: (() => void) | undefined;
  let uncertainPoll = false;
  function valid(pair: Pair) {
    return options.allowed() && now() < pair.expires && options.token(pair.connectionId, pair.accountId) === pair.token &&
      !!options.db.prepare("SELECT 1 FROM zalo_poll_leases WHERE accountId=? AND lease=? AND until>?")
        .get(pair.accountId, pair.lease, now());
  }
  function clear() {
    generation++; operation?.abort(); operation = undefined;
    removeSessionListener?.(); removeSessionListener = undefined;
    if (timer) clearTimeout(timer); timer = undefined;
    const previous = current; current = undefined;
    if (previous?.pollDispatched) uncertainPoll = true;
    if (previous && !previous.pollDispatched && !options.db.isTransaction) {
      try { options.db.prepare("DELETE FROM zalo_poll_leases WHERE accountId=? AND lease=?").run(previous.accountId, previous.lease); }
      catch {}
    }
  }
  return {
    begin(connectionId: string, accountId: string, consent: { dedicatedBot: boolean; supervised: boolean }) {
      if (!consent?.dedicatedBot || !consent.supervised || !options.allowed() || !identifier.test(accountId) || options.db.isTransaction) return { state: "unavailable" } as const;
      const token = options.token(connectionId, accountId);
      const sessionSignal = options.sessionSignal(connectionId, accountId);
      const sessionExpires = options.sessionExpires(connectionId, accountId);
      if (!token || !sessionSignal || sessionSignal.aborted || !sessionExpires || now() >= sessionExpires) return { state: "unavailable" } as const;
      clear();
      try {
        const started = now(), expires = Math.min(started + 120_000, sessionExpires), lease = randomUUID(), id = randomUUID();
        if (!Number.isSafeInteger(started) || started < 0 || !Number.isSafeInteger(expires)) return { state: "unavailable" } as const;
        const acquired = zaloWrite(options.db, () => {
          if (!options.allowed() || options.token(connectionId, accountId) !== token ||
              options.db.prepare("SELECT 1 FROM zalo_grants WHERE adapter='official' AND accountId=?").get(accountId) ||
              options.db.prepare("SELECT 1 FROM zalo_webhook_endpoints WHERE accountId=?").get(accountId)) return false;
          return options.db.prepare(`INSERT INTO zalo_poll_leases(accountId,lease,grantedTo,started,until) VALUES(?,?,?,?,?)
            ON CONFLICT(accountId) DO UPDATE SET lease=excluded.lease,grantedTo=excluded.grantedTo,started=excluded.started,until=excluded.until
            WHERE zalo_poll_leases.until<=?`).run(accountId, lease, `pair:${id}`, started, expires, started).changes === 1;
        });
        if (!acquired) return { state: "unavailable" } as const;
        const code = `STARTUPBOT-${randomBytes(18).toString("base64url")}`;
        current = { id, accountId, connectionId, token, lease, started, expires, digest: hash(code), attempts: 0 };
        const onSessionEnd = () => clear();
        sessionSignal.addEventListener("abort", onSessionEnd, { once: true });
        removeSessionListener = () => sessionSignal.removeEventListener("abort", onSessionEnd);
        if (sessionSignal.aborted) { clear(); return { state: "unavailable" } as const; }
        timer = setTimeout(() => { if (current?.id === id) clear(); }, Math.max(0, expires - now())); timer.unref();
        return { state: "waiting", id, code, expires } as const;
      } catch { return { state: "unavailable" } as const; }
    },
    async check(id: string, signal: AbortSignal) {
      const pair = current;
      if (!pair || pair.id !== id || signal.aborted || options.db.isTransaction) return { state: "unavailable" } as const;
      if (!valid(pair)) { clear(); return { state: "unavailable" } as const; }
      if (pair.senderId && pair.conversationId) return { state: "candidate", id, accountId: pair.accountId,
        senderId: pair.senderId, conversationId: pair.conversationId, expires: pair.expires } as const;
      if (operation) return { state: "busy" } as const;
      if (pair.attempts >= 10) { clear(); return { state: "unavailable" } as const; }
      pair.attempts++;
      const version = generation, controller = new AbortController(); operation = controller;
      const combined = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(Math.max(1, pair.expires - now()))]);
      try {
        const read = createZaloSupervisedPairingReader(pair.accountId, pair.token, options.request);
        const result = await read(combined, () => generation === version && !options.db.isTransaction && valid(pair), () => {
          if (!valid(pair) || options.db.isTransaction || options.db.prepare("UPDATE zalo_poll_leases SET until=? WHERE accountId=? AND lease=?")
            .run(Math.max(pair.expires, now() + 180_000), pair.accountId, pair.lease).changes !== 1) throw new Error("lease-unavailable");
          pair.pollDispatched = true;
        });
        pair.pollDispatched = false;
        if (generation !== version || combined.aborted || !valid(pair)) return { state: "unavailable" } as const;
        if (result.state === "idle") return { state: "waiting" } as const;
        if (result.state !== "event" || result.event.timestamp < pair.started - 60_000 || result.event.timestamp > now() + 60_000 ||
            !timingSafeEqual(hash(result.event.text), pair.digest)) { clear(); return { state: "unexpected" } as const; }
        pair.senderId = result.event.senderId; pair.conversationId = result.event.conversationId;
        return { state: "candidate", id, accountId: pair.accountId, senderId: pair.senderId,
          conversationId: pair.conversationId, expires: pair.expires } as const;
      } catch (error) {
        if (generation === version) clear();
        return { state: error instanceof ZaloOfficialError && error.code === "receipt-unknown" ? "receipt-unknown" : "unavailable" } as const;
      }
      finally { if (operation === controller) operation = undefined; }
    },
    approve(id: string, senderId: string, conversationId: string, retentionDays: number) {
      const pair = current;
      if (!pair || pair.id !== id || pair.senderId !== senderId || pair.conversationId !== conversationId ||
          !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365 || options.db.isTransaction) return { state: "unavailable" } as const;
      try {
        const grantId = zaloWrite(options.db, () => {
          if (!valid(pair) || options.db.prepare("SELECT 1 FROM zalo_grants WHERE adapter='official' AND accountId=?").get(pair.accountId) ||
              options.db.prepare("SELECT 1 FROM zalo_webhook_endpoints WHERE accountId=?").get(pair.accountId)) return undefined;
          const grant = inbox.enroll({ adapter: "official", accountId: pair.accountId, senderId, conversationId,
            conversationType: "direct", retentionDays });
          options.db.prepare("DELETE FROM zalo_poll_leases WHERE accountId=? AND lease=?").run(pair.accountId, pair.lease);
          return grant;
        });
        if (!grantId) return { state: "unavailable" } as const;
        current = undefined; generation++; removeSessionListener?.(); removeSessionListener = undefined;
        if (timer) clearTimeout(timer); timer = undefined;
        return { state: "paired", grantId, accountId: pair.accountId } as const;
      } catch { return { state: "unavailable" } as const; }
    },
    cancel(id: string) { if (current?.id === id) clear(); },
    status(id: string) {
      const pair = current;
      if (!pair || pair.id !== id || options.db.isTransaction || !valid(pair)) return { state: "unavailable" } as const;
      return { state: pair.pollDispatched ? "listening" : "preparing", id } as const;
    },
    pollUncertain() { return uncertainPoll || current?.pollDispatched === true; },
  };
}
