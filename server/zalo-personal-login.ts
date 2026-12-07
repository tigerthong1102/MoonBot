import { randomUUID } from "node:crypto";
import type { Zalo, API } from "zca-js";
import type { ZaloPersonalDesktopCredentials } from "./zalo-personal-desktop-credentials.ts";

type State = "waiting" | "scanned" | "review" | "saving" | "saved" | "expired" | "failed";
type Attempt = { id: string; state: State; expires: number; controller: AbortController; qr?: string; api?: API; accountId?: string; name?: string; abort?: () => unknown; timer: ReturnType<typeof setTimeout> };
const account = /^[1-9][0-9]{0,31}$/;

export function createZaloPersonalLogin(options: { allowed: () => boolean; credentials: ZaloPersonalDesktopCredentials;
  createClient?: (signal: AbortSignal) => Pick<Zalo, "loginQR">; onRemove?: (accountId: string) => (() => void); onRemoved?: (accountId: string) => void; now?: () => number }) {
  const now = options.now ?? Date.now;
  let current: Attempt | undefined;
  const removing = new Set<string>();
  function cancel() {
    if (current?.state === "saving") return false;
    const previous = current; current = undefined;
    if (!previous) return true;
    clearTimeout(previous.timer); previous.controller.abort(); previous.qr = undefined; previous.api = undefined;
    try { previous.abort?.(); } catch {}
    return true;
  }
  function valid(value: Attempt) { return current === value && options.allowed() && value.expires > now(); }
  function start() {
    if (!options.allowed() || current?.state === "saving") throw Error("unavailable");
    cancel();
    const attempt: Attempt = { id: randomUUID(), state: "waiting", expires: now() + 180000, controller: new AbortController(),
      timer: setTimeout(() => { if (current === attempt && attempt.state !== "saving") cancel(); }, 180000) };
    attempt.timer.unref(); current = attempt;
    void Promise.resolve().then(async () => {
      if (!valid(attempt)) throw Error("unavailable");
      const client = options.createClient?.(attempt.controller.signal) ?? new (await import("zca-js")).Zalo({ logging: false, selfListen: false, checkUpdate: false,
        polyfill: (input, init) => fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([attempt.controller.signal, init.signal]) : attempt.controller.signal }) });
      if (!valid(attempt)) throw Error("unavailable");
      return client.loginQR(undefined, event => {
      if (!valid(attempt)) { try { event.actions?.abort(); } catch {} return; }
      if (event.actions?.abort) attempt.abort = event.actions.abort;
      if (event.type === 0) {
        const png = (event.data?.image ?? "").replace(/^data:image\/png;base64,/, "");
        if (png.length > 256000 || !/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(png)) { cancel(); return; }
        attempt.qr = `data:image/png;base64,${png}`;
      } else if (event.type === 2) {
        const name = event.data?.display_name;
        if (typeof name === "string" && name.length <= 128 && !/[\p{Cc}\p{Cf}]/u.test(name)) attempt.name = name;
        attempt.state = "scanned";
      }
      else if (event.type === 1 || event.type === 3) { attempt.qr = undefined; attempt.state = event.type === 1 ? "expired" : "failed"; }
      });
    }).then(api => {
      if (!valid(attempt)) return;
      const accountId = api.getOwnId();
      if (!account.test(accountId)) { attempt.state = "failed"; attempt.qr = undefined; return; }
      attempt.api = api; attempt.accountId = accountId; attempt.qr = undefined; attempt.abort = undefined; attempt.state = "review";
    }).catch(() => { if (valid(attempt)) { attempt.qr = undefined; attempt.state = "failed"; } });
    return attempt.id;
  }
  function status(id: string) {
    const attempt = current;
    if (!attempt || attempt.id !== id || !valid(attempt)) return;
    return { state: attempt.state, ...(attempt.qr ? { qr: attempt.qr } : {}), ...(attempt.accountId ? { accountId: attempt.accountId } : {}), ...(attempt.name ? { name: attempt.name } : {}) };
  }
  async function save(id: string, accountId: string, signal?: AbortSignal) {
    const attempt = current;
    if (!attempt || attempt.id !== id || !valid(attempt) || attempt.state !== "review" || attempt.accountId !== accountId || !attempt.api || removing.has(accountId) || signal?.aborted) throw Error("unavailable");
    attempt.state = "saving";
    let release: (() => void) | undefined;
    let pendingRevision: string | undefined, previous: { revision?: string; credential?: string } | undefined;
    try {
      release = options.onRemove?.(accountId);
      const ctx = attempt.api.getContext(), cookies = attempt.api.getCookie().toJSON().cookies;
      const value = JSON.stringify({ imei: ctx.imei, userAgent: ctx.userAgent, cookie: cookies, ...(ctx.language ? { language: ctx.language } : {}) });
      previous = await options.credentials.request("get", accountId);
      if (current !== attempt || !options.allowed() || signal?.aborted) throw Error("unavailable");
      pendingRevision = randomUUID();
      const saved = await options.credentials.request("put", accountId, previous.revision ?? null, value, pendingRevision);
      if (current !== attempt || !options.allowed() || signal?.aborted) {
        if (saved.revision) {
          if (previous.credential) await options.credentials.request("put", accountId, saved.revision, previous.credential);
          else await options.credentials.request("delete", accountId, saved.revision);
        }
        throw Error("unavailable");
      }
      attempt.state = "saved"; attempt.api = undefined;
      return true;
    } catch {
      if (pendingRevision && previous) {
        try {
          const actual = await options.credentials.request("get", accountId);
          if (actual.revision === pendingRevision) {
            if (previous.credential) await options.credentials.request("put", accountId, pendingRevision, previous.credential);
            else await options.credentials.request("delete", accountId, pendingRevision);
          }
        } catch {}
      }
      if (current === attempt) { attempt.state = "failed"; attempt.api = undefined; } throw Error("unavailable");
    }
    finally { release?.(); }
  }
  async function list() {
    if (!options.allowed()) throw Error("unavailable");
    const result = await options.credentials.request("list", "0");
    if (!options.allowed() || !result.accounts) throw Error("unavailable");
    return result.accounts;
  }
  async function remove(accountId: string) {
    if (!account.test(accountId) || !options.allowed() || current?.state === "saving" || removing.has(accountId)) throw Error("unavailable");
    removing.add(accountId);
    let release: (() => void) | undefined;
    try {
      if (current?.accountId === accountId) cancel();
      release = options.onRemove?.(accountId);
      const saved = await options.credentials.request("get", accountId);
      if (!options.allowed()) throw Error("unavailable");
      options.onRemoved?.(accountId);
      if (saved.revision) await options.credentials.request("delete", accountId, saved.revision);
    } finally { release?.(); removing.delete(accountId); }
  }
  return { start, status, save, cancel, list, remove };
}
