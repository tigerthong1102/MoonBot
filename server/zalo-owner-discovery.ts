import { randomUUID } from "node:crypto";
import { createZaloClawbotAuth } from "./zalo-clawbot-auth.ts";
import { identifyZaloOfficialToken, verifyZaloWebhookAbsent, ZaloOfficialError } from "./zalo-official.ts";

type Pending = { id: string; expires: number; session: string; state: "pending" };
type Candidate = { id: string; expires: number; token: string; accountId: string; accountName?: string; state: "candidate" | "verified" };

export function createZaloOwnerDiscovery(options: { allowed: () => boolean; request?: typeof fetch; now?: () => number }) {
  const now = options.now ?? Date.now;
  const client = createZaloClawbotAuth(options.request ?? fetch, now);
  let current: Pending | Candidate | undefined;
  let operation: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lifetime: AbortController | undefined;
  let generation = 0, lastPoll: number | undefined;
  function clear() {
    generation++; operation?.abort(); operation = undefined;
    lifetime?.abort(); lifetime = undefined;
    if (timer) clearTimeout(timer);
    timer = undefined; current = undefined; lastPoll = undefined;
  }
  function valid(id: string) {
    if (current && (now() >= current.expires || !options.allowed())) clear();
    return current?.id === id ? current : undefined;
  }
  function remember(session: Pending | Candidate) {
    const { id, expires } = session;
    current = session;
    lifetime = new AbortController();
    timer = setTimeout(() => { if (current?.id === id) clear(); }, Math.max(0, expires - now()));
    timer.unref();
  }
  return {
    async connect(token: string, signal: AbortSignal) {
      if (!options.allowed() || signal.aborted || operation) return { state: "unavailable" } as const;
      const version = generation, controller = new AbortController();
      operation = controller;
      const combined = AbortSignal.any([signal, controller.signal]);
      try {
        const info = await identifyZaloOfficialToken(token, combined, options.request);
        if (generation !== version || combined.aborted || !options.allowed()) return { state: "unavailable" } as const;
        if (!await verifyZaloWebhookAbsent(token, combined, options.request)) return { state: "webhook-managed" } as const;
        if (generation !== version || combined.aborted || !options.allowed()) return { state: "unavailable" } as const;
        const id = randomUUID(), expires = now() + 300_000;
        if (info.accountId.includes(token)) return { state: "unavailable" } as const;
        const accountName = info.accountName && !info.accountName.includes(token) && !/[\p{C}]/u.test(info.accountName) ? info.accountName : undefined;
        clear();
        const result = { state: "candidate", id, accountId: info.accountId, ...(accountName ? { accountName } : {}), expires } as const;
        remember({ ...result, token });
        return result;
      } catch (error) {
        if (error instanceof ZaloOfficialError) {
          if (error.code === "webhook-not-found") return { state: "webhook-unknown" } as const;
          if (error.code === "authentication" || error.code === "configuration") return { state: "invalid-token" } as const;
        }
        return { state: "unavailable" } as const;
      } finally { if (operation === controller) operation = undefined; }
    },
    async begin(signal: AbortSignal) {
      if (!options.allowed() || signal.aborted) return { state: "unavailable" } as const;
      clear();
      const version = generation, controller = new AbortController(); operation = controller;
      try {
        const result = await client.begin(AbortSignal.any([signal, controller.signal]));
        if (generation !== version || signal.aborted || !options.allowed() || now() >= result.expires) return { state: "unavailable" } as const;
        const id = randomUUID();
        remember({ id, expires: result.expires, session: result.session, state: "pending" });
        return { state: "pending", id, loginUrl: result.loginUrl, expires: result.expires } as const;
      } catch { return { state: "unavailable" } as const; }
      finally { if (operation === controller) operation = undefined; }
    },
    async check(id: string, signal: AbortSignal) {
      const session = valid(id);
      if (!session || signal.aborted) return { state: "unavailable" } as const;
      if (session.state !== "pending") return { state: session.state, id, accountId: session.accountId,
        ...(session.accountName ? { accountName: session.accountName } : {}), expires: session.expires } as const;
      if (operation || (lastPoll !== undefined && now() - lastPoll < 2000)) return { state: "busy" } as const;
      lastPoll = now();
      const version = generation, controller = new AbortController(); operation = controller;
      const combined = AbortSignal.any([signal, controller.signal]);
      try {
        const result = await client.check(session.session, session.expires, combined);
        if (generation !== version || combined.aborted || !valid(id)) return { state: "unavailable" } as const;
        if (result.state === "expired") { clear(); return { state: "unavailable" } as const; }
        if (result.state === "pending") return { state: "pending" } as const;
        const info = await identifyZaloOfficialToken(result.botToken, combined, options.request);
        if (generation !== version || combined.aborted || !valid(id) || (result.botId && result.botId !== info.accountId)) {
          if (generation === version) clear();
          return { state: "unavailable" } as const;
        }
        const accountName = info.accountName && !/[\p{C}]/u.test(info.accountName) ? info.accountName : undefined;
        current = { id, expires: session.expires, token: result.botToken, accountId: info.accountId, accountName, state: "candidate" };
        return { state: "candidate", id, accountId: info.accountId, ...(accountName ? { accountName } : {}), expires: session.expires } as const;
      } catch { if (generation === version) clear(); return { state: "unavailable" } as const; }
      finally { if (operation === controller) operation = undefined; }
    },
    approve(id: string, accountId: string) {
      const session = valid(id);
      if (!session || session.state === "pending" || session.accountId !== accountId) return { state: "unavailable" } as const;
      current = { ...session, state: "verified" };
      return { state: "verified", id, accountId, expires: session.expires } as const;
    },
    token(id: string, accountId: string) {
      const session = valid(id);
      return session?.state === "verified" && session.accountId === accountId ? session.token : undefined;
    },
    signal(id: string, accountId: string) {
      const session = valid(id);
      return session?.state === "verified" && session.accountId === accountId ? lifetime?.signal : undefined;
    },
    expires(id: string, accountId: string) {
      const session = valid(id);
      return session?.state === "verified" && session.accountId === accountId ? session.expires : undefined;
    },
    cancel(id: string) { if (valid(id)) clear(); },
    shutdown: clear,
  };
}
