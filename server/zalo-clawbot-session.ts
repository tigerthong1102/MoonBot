import { randomUUID } from "node:crypto";
import { createZaloClawbotAuth } from "./zalo-clawbot-auth.ts";
import { verifyZaloOfficialIdentity } from "./zalo-official.ts";

type Pending = { id: string; accountId: string; expires: number; session: string; token?: never };
type Verified = { id: string; accountId: string; expires: number; token: string; session?: never };
type Session = Pending | Verified;

export function createZaloClawbotSession(options: {
  allowed: () => boolean;
  request?: typeof fetch;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const client = createZaloClawbotAuth(options.request ?? fetch, now);
  let current: Session | undefined;
  let operation: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let lastPoll: number | undefined;
  const clear = () => {
    generation++;
    operation?.abort();
    operation = undefined;
    if (timer) clearTimeout(timer);
    timer = undefined;
    current = undefined;
    lastPoll = undefined;
  };
  const valid = (id: string, accountId: string) => {
    if (current && (now() >= current.expires || !options.allowed() || current.accountId !== accountId)) clear();
    return current?.id === id && current.accountId === accountId ? current : undefined;
  };
  return {
    async begin(accountId: string, signal: AbortSignal) {
      if (!options.allowed() || !/^[A-Za-z0-9_.:-]{1,128}$/.test(accountId) || signal.aborted) return { state: "unavailable" } as const;
      clear();
      const version = generation, controller = new AbortController();
      operation = controller;
      try {
        const result = await client.begin(AbortSignal.any([signal, controller.signal]));
        if (generation !== version || signal.aborted || !options.allowed() || now() >= result.expires) return { state: "unavailable" } as const;
        const id = randomUUID();
        current = { id, accountId, expires: result.expires, session: result.session };
        timer = setTimeout(() => { if (current?.id === id) clear(); }, Math.max(0, result.expires - now()));
        timer.unref();
        return { state: "pending", id, loginUrl: result.loginUrl, expires: result.expires } as const;
      } catch { return { state: "unavailable" } as const; }
      finally { if (operation === controller) operation = undefined; }
    },
    async check(id: string, accountId: string, signal: AbortSignal) {
      const session = valid(id, accountId);
      if (!session || signal.aborted) return { state: "unavailable" } as const;
      if (session.token) return { state: "verified", id, accountId, expires: session.expires } as const;
      if (!session.session) return { state: "unavailable" } as const;
      if (operation) return { state: "busy" } as const;
      if (lastPoll !== undefined && now() - lastPoll < 2000) return { state: "busy" } as const;
      lastPoll = now();
      const version = generation, controller = new AbortController();
      operation = controller;
      const combined = AbortSignal.any([signal, controller.signal]);
      try {
        const result = await client.check(session.session, session.expires, combined);
        if (generation !== version || combined.aborted || !valid(id, accountId)) return { state: "unavailable" } as const;
        if (result.state === "expired") { clear(); return { state: "unavailable" } as const; }
        if (result.state === "pending") return { state: "pending" } as const;
        if (result.botId && result.botId !== accountId) { clear(); return { state: "unavailable" } as const; }
        await verifyZaloOfficialIdentity(result.botToken, accountId, combined, options.request);
        if (generation !== version || combined.aborted || !valid(id, accountId)) return { state: "unavailable" } as const;
        current = { id, accountId, expires: session.expires, token: result.botToken };
        return { state: "verified", id, accountId, expires: session.expires } as const;
      } catch { if (generation === version) clear(); return { state: "unavailable" } as const; }
      finally { if (operation === controller) operation = undefined; }
    },
    token(id: string, accountId: string) { return valid(id, accountId)?.token; },
    cancel(id: string, accountId: string) { if (valid(id, accountId)) clear(); },
  };
}
