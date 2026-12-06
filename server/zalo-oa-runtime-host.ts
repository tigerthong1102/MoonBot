import { homedir } from "node:os";
import { isIP } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import { openZaloPrivateDatabase } from "./zalo-private-database.ts";
import { createZaloOaRuntime } from "./zalo-oa-runtime.ts";
import type { IngressDoor } from "./webhook-ingress.ts";

function publicOrigin(input: string | undefined) {
  const url = input ? URL.parse(input) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password || url.href !== url.origin + "/" ||
    isIP(url.hostname) || !url.hostname.includes(".") || /\.(localhost|local|internal)\.?$/i.test(url.hostname)) return;
  return url.origin;
}

/** Runtime opens the private inbox only for an explicit local activation. */
export function createZaloOaRuntimeHost(options: { credentials: ZaloOaDesktopCredentials; enabled: () => boolean;
  publicBase?: string; home?: () => string; request?: typeof fetch }) {
  let db: DatabaseSync | undefined, runtime: ReturnType<typeof createZaloOaRuntime> | undefined, closed = false;
  const starting = new Map<string, string>();
  function get(create: boolean) {
    if (closed) throw Error("unavailable");
    if (!runtime) {
      db = openZaloPrivateDatabase((options.home ?? homedir)(), "inbox.sqlite", create);
      try { runtime = createZaloOaRuntime({ db, credentials: options.credentials, enabled: options.enabled, request: options.request }); }
      catch { db.close(); db = undefined; throw Error("unavailable"); }
    }
    return runtime;
  }
  const door: IngressDoor = async (req, res, url) => runtime ? await runtime.door(req, res, url) : false;
  return {
    door,
    async activate(appId: string, accountId: string, signal: AbortSignal) {
      const origin = publicOrigin(options.publicBase);
      if (!options.enabled() || !origin || signal.aborted || starting.has(appId)) return;
      starting.set(appId, accountId);
      const cancel = () => runtime?.stop(appId);
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const binding = await get(true).activate(appId, accountId, signal);
        if (!options.enabled() || signal.aborted) { runtime?.stop(appId); return; }
        return binding ? { url: origin + binding.path } : undefined;
      } catch { return; }
      finally { signal.removeEventListener("abort", cancel); starting.delete(appId); }
    },
    status: (appId: string, accountId: string) => runtime?.status(appId, accountId),
    approve: (appId: string, accountId: string, senderId: string, days: number) => runtime?.approve(appId, accountId, senderId, days),
    read: (appId: string, accountId: string, grantId: string) => runtime?.read(appId, accountId, grantId),
    revoke: (appId: string, accountId: string, grantId: string) => runtime?.revoke(appId, accountId, grantId) ?? false,
    stop: (appId: string) => { runtime?.stop(appId); },
    remove(appId: string, accountId: string) {
      const pendingAccount = starting.get(appId);
      if (pendingAccount && pendingAccount !== accountId) return false;
      if (pendingAccount) runtime?.stop(appId);
      try { return get(false).remove(appId, accountId); }
      catch (error) { return !!error && typeof error === "object" && "code" in error && error.code === "ENOENT"; }
    },
    close() { closed = true; runtime?.shutdown(); db?.close(); runtime = undefined; db = undefined; },
  };
}
