import { randomUUID } from "node:crypto";
import { createZaloOaAuthorizationAttempts } from "./zalo-oa-pkce.ts";
import { createZaloOaCodeExchange } from "./zalo-oa-token.ts";
import type { createZaloOaRotationLedger } from "./zalo-oa-rotation-ledger.ts";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import { verifyZaloOaIdentity } from "./zalo-oa-identity.ts";
import { refreshZaloOaCredential } from "./zalo-oa-refresh.ts";

type Identity = Awaited<ReturnType<typeof verifyZaloOaIdentity>>;
type Tokens = { accessToken: string; refreshToken: string; expiresIn: number };
type Session = { appId: string; appSecret: string; webhookSecret: string; expires: number; controller: AbortController;
  phase: "authorizing" | "exchanging" | "ready" | "saving" | "uncertain"; cancelled: boolean; timer: ReturnType<typeof setTimeout>;
  startId?: string; id?: string; identity?: Identity; tokens?: Tokens; tokensExpireAt?: number };

/** The caller authenticates the local owner and accepts secrets through a protected desktop channel. */
export function createZaloOaConnectionManager(options: { ledger: ReturnType<typeof createZaloOaRotationLedger>;
  credentials: ZaloOaDesktopCredentials; now?: () => number; request?: typeof fetch; allowed?: () => boolean }) {
  const now = options.now ?? Date.now, request = options.request ?? fetch, allowed = options.allowed ?? (() => true);
  const attempts = createZaloOaAuthorizationAttempts(now), sessions = new Map<string, Session>(), operating = new Set<string>();
  const discard = (owner: string, session: Session) => {
    if (sessions.get(owner) !== session) return;
    clearTimeout(session.timer); attempts.cancel(owner); session.controller.abort(); sessions.delete(owner);
    session.tokens = undefined; session.appSecret = ""; session.webhookSecret = "";
  };
  const cancel = (owner: string, startId?: string) => {
    const session = sessions.get(owner);
    if (!session || (startId !== undefined && session.startId !== startId)) return;
    session.cancelled = true; session.controller.abort(); attempts.cancel(owner);
    if (session.phase !== "saving") discard(owner, session);
  };
  return {
    needsReauthorization(appId: string, accountId: string) {
      return !!(options.ledger.quarantined(appId, accountId) || options.ledger.pending(appId, accountId) || options.ledger.pendingReauthorization(appId, accountId) ||
        options.ledger.pendingRotationRecovery(appId, accountId));
    },
    start(owner: string, appId: string, appSecret: string, webhookSecret: string, startId?: string) {
      if (!allowed() || !owner || owner.length > 256 || !/^[0-9]{1,32}$/.test(appId) ||
        !/^[\x21-\x7e]{1,4096}$/.test(appSecret) || !/^[\x21-\x7e]{1,4096}$/.test(webhookSecret) ||
        sessions.has(owner) || sessions.size >= 64 || operating.size > 0) throw Error("oa-connection-unavailable");
      const attempt = attempts.start(owner), controller = new AbortController();
      const session: Session = { appId, appSecret, webhookSecret, startId, expires: attempt.expires, controller,
        phase: "authorizing", cancelled: false, timer: setTimeout(() => cancel(owner, startId), 600_000) };
      session.timer.unref(); sessions.set(owner, session);
      return { state: attempt.state, challenge: attempt.challenge, expires: attempt.expires };
    },
    async prepare(owner: string, params: URLSearchParams) {
      const session = sessions.get(owner);
      if (!allowed() || !session || session.phase !== "authorizing" || session.cancelled || now() >= session.expires) throw Error("oa-connection-unavailable");
      const callback = attempts.consume(owner, params);
      if (!callback) throw Error("oa-connection-unavailable");
      session.phase = "exchanging";
      try {
        const exchangeStartedAt = now();
        const exchange = createZaloOaCodeExchange({ appId: session.appId, secretKey: session.appSecret,
          code: callback.code, verifier: callback.verifier }, options.ledger, request);
        const tokens = await exchange(session.controller.signal);
        const tokensExpireAt = exchangeStartedAt + tokens.expiresIn * 1000;
        if (!Number.isSafeInteger(tokensExpireAt) || tokensExpireAt <= now()) throw Error();
        const identity = await verifyZaloOaIdentity(callback.accountId, tokens.accessToken, session.controller.signal, request);
        if (!allowed() || session.cancelled || sessions.get(owner) !== session || now() >= session.expires || now() >= tokensExpireAt) throw Error();
        session.tokens = tokens; session.tokensExpireAt = tokensExpireAt; session.identity = identity; session.id = randomUUID(); session.phase = "ready";
        return { id: session.id, identity, expires: session.expires };
      } catch { discard(owner, session); throw Error("oa-connection-unavailable"); }
    },
    async approve(owner: string, id: string, accountId: string) {
      const session = sessions.get(owner);
      if (!allowed() || !session || session.phase !== "ready" || session.cancelled || session.id !== id ||
        session.identity?.accountId !== accountId || !session.tokens || now() >= session.expires) throw Error("oa-connection-unavailable");
      const expiresAt = session.tokensExpireAt;
      if (expiresAt === undefined || now() >= expiresAt) { discard(owner, session); throw Error("oa-connection-unavailable"); }
      session.phase = "saving";
      let storedRevision: string | undefined;
      try {
        await options.credentials.request("fence", "0", "0");
        const previous = await options.credentials.request("get", session.appId, accountId);
        if (!allowed() || session.cancelled || now() >= expiresAt || previous.credential) throw Error();
        const generation = options.ledger.currentGeneration(session.appId, accountId);
        const pending = options.ledger.pendingReauthorization(session.appId, accountId);
        const rotation = options.ledger.pending(session.appId, accountId);
        const recovery = options.ledger.pendingRotationRecovery(session.appId, accountId);
        const receipt = rotation ? (recovery ? options.ledger.supersedeRotationRecovery(session.appId, accountId, recovery, { status: "empty" }, session.tokens.refreshToken) :
          options.ledger.beginRotationRecovery(session.appId, accountId, rotation, session.tokens.refreshToken)) :
          pending ? options.ledger.supersedeReauthorization(session.appId, accountId, pending, undefined, session.tokens.refreshToken) :
            generation ? options.ledger.beginReauthorizationAfterLoss(session.appId, accountId, generation, session.tokens.refreshToken) :
              options.ledger.beginReauthorization(session.appId, accountId, undefined, session.tokens.refreshToken);
        if (!receipt) throw Error();
        const saved = await options.credentials.request("put", session.appId, accountId, null, {
          accessToken: session.tokens.accessToken, refreshToken: session.tokens.refreshToken,
          appSecret: session.appSecret, webhookSecret: session.webhookSecret, expiresAt,
        });
        storedRevision = saved.revision;
        if (!storedRevision) throw Error();
        if (!allowed() || session.cancelled || now() >= expiresAt) {
          await options.credentials.request("delete", session.appId, accountId, storedRevision);
          discard(owner, session); throw Error();
        }
        const readback = await options.credentials.request("get", session.appId, accountId);
        if (!allowed() || session.cancelled || now() >= expiresAt) {
          await options.credentials.request("delete", session.appId, accountId, storedRevision);
          discard(owner, session); throw Error();
        }
        const value = readback.credential?.value;
        if (readback.credential?.revision !== storedRevision || !value || value.refreshToken !== session.tokens.refreshToken ||
          value.accessToken !== session.tokens.accessToken || value.appSecret !== session.appSecret ||
          value.webhookSecret !== session.webhookSecret || value.expiresAt !== expiresAt) throw Error();
        const complete = rotation ? options.ledger.completeRotationRecovery(session.appId, accountId, receipt, value.refreshToken) :
          options.ledger.completeReauthorization(session.appId, accountId, receipt, value.refreshToken);
        if (!complete) throw Error();
        const identity = session.identity; discard(owner, session);
        return identity;
      } catch {
        if (sessions.get(owner) === session) { session.phase = "uncertain"; session.tokens = undefined; session.appSecret = ""; session.webhookSecret = ""; }
        throw Error("oa-connection-outcome-unknown");
      }
    },
    async refresh(owner: string, appId: string, accountId: string, signal: AbortSignal) {
      const scope = JSON.stringify([appId, accountId]);
      if (!allowed() || !owner || sessions.has(owner) || operating.has(scope)) return "unavailable" as const;
      operating.add(scope);
      try { return await refreshZaloOaCredential({ appId, accountId, signal, credentials: options.credentials,
        ledger: options.ledger, request, now, allowed }); }
      finally { operating.delete(scope); }
    },
    async disconnect(owner: string, appId: string, accountId: string) {
      const scope = JSON.stringify([appId, accountId]);
      if (!owner || sessions.has(owner) || operating.has(scope)) return "unavailable" as const;
      operating.add(scope);
      try {
        await options.credentials.request("fence", "0", "0");
        const stored = (await options.credentials.request("get", appId, accountId)).credential;
        if (!stored) return "removed" as const;
        await options.credentials.request("delete", appId, accountId, stored.revision);
        if ((await options.credentials.request("get", appId, accountId)).credential) return "unavailable" as const;
        return "removed" as const;
      } catch { return "unavailable" as const; }
      finally { operating.delete(scope); }
    },
    cancel,
  };
}
