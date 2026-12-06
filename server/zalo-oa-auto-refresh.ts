import type { Server } from "node:http";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";

/** Periodic work is local-only, supervised by the same rotation ledger as owner actions. */
export function attachZaloOaAutoRefresh(server: Pick<Server, "once">, options: {
  enabled: () => boolean; credentials: ZaloOaDesktopCredentials;
  refresh: (appId: string, accountId: string, signal: AbortSignal) => Promise<string>;
  onRotated: (appId: string, accountId: string, signal: AbortSignal, expectedExpiresAt?: number) => Promise<void>;
  now?: () => number; intervalMs?: number; leadMs?: number;
}) {
  const now = options.now ?? Date.now, interval = options.intervalMs ?? 300_000, lead = options.leadMs ?? 1_800_000;
  let controller: AbortController | undefined, closed = false;
  async function tick() {
    if (closed || controller || !options.enabled()) return;
    const current = new AbortController(); controller = current;
    try {
      const list = (await options.credentials.request("list", "0", "0")).connections ?? [];
      for (const item of list) {
        if (closed || current.signal.aborted || !options.enabled()) break;
        try {
          if (item.expiresAt > now() + lead) {
            await options.onRotated(item.appId, item.accountId, current.signal, item.expiresAt);
            continue;
          }
          const state = await options.refresh(item.appId, item.accountId, current.signal);
          if (state === "rotated" && !current.signal.aborted && options.enabled()) await options.onRotated(item.appId, item.accountId, current.signal);
        } catch { /* One account must not prevent the others from being processed. */ }
      }
    } catch { /* The next tick may retry only what the rotation ledger permits. */ }
    finally { if (controller === current) controller = undefined; }
  }
  server.once("listening", () => {
    if (closed) return;
    void tick();
    const timer = setInterval(() => void tick(), interval); timer.unref();
    server.once("close", () => { closed = true; clearInterval(timer); controller?.abort(); });
  });
}
