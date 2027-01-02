// Modified for StartupBot.
// The renderer's JSON request helper. A Cloud home that went to sleep is never woken by a background poll
// (src/lib/cloud-power.ts), and a page out of sight sends none at all.
import { asleepAnswer, BACKGROUND_HEADER, cloudAsleep, markCloudAsleep, markCloudAwake, pageHidden, pageShown } from "../lib/cloud-power";
import { activeLocale, t } from "../lib/i18n";
import { lacksAdminScope } from "../lib/admin-scope";
import { isBotLimitRefusal, isBotPausedRefusal, showBotLimit } from "../lib/bot-limit";
import { noteRefusedRequest } from "../lib/session-ended";
import { forgetSharedSession } from "../lib/session-reuse";
import { serverErrorText } from "../lib/server-error";
import { serverFetch } from "../lib/relay-server";

export class ApiError extends Error {
  readonly status: number;
  readonly body?: Record<string, unknown>;
  constructor(message: string, status: number, body?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

type ApiInit = RequestInit & { timeoutMs?: number; background?: boolean };
/** Background reads waiting for a hidden page to show again, one per path: a poll that ticks while hidden asks once. */
const heldReads = new Map<string, Promise<unknown>>();

/** `background`: a poll nobody asked for just now. It never wakes a Cloud home that went to sleep (it is refused here
 * instead, src/lib/cloud-power.ts) and the home doesn't count it as someone using it. Anything else wakes it. While the
 * page is hidden (a background tab, a minimized window) a background request waits until it shows again, so a page out of
 * sight never reaches a Cloud home on its own: a Cloud home asleep is woken by any request that reaches it. */
export async function api<T = any>(path: string, init?: ApiInit): Promise<T> {
  if (init?.background && pageHidden()) return heldUntilShown<T>(path, init);
  const res = await apiFetch(path, { ...init, headers: init?.headers ?? { "content-type": "application/json" } });
  const expectsConfig = res.ok && path === "/api/config";
  const body = await res.json().catch((cause: unknown) => {
    if (!expectsConfig) return {};
    if (cause instanceof Error && (cause.name === "AbortError" || cause.name === "TimeoutError")) throw cause;
    return null;
  });
  if (expectsConfig && (!body || typeof body !== "object" || Array.isArray(body))) {
    throw new Error(t("error.plain.server"));
  }
  if (!res.ok) {
    const error = body?.error;
    const message = typeof error === "string" ? error : typeof error?.message === "string" ? error.message : `${res.status} ${res.statusText}`;
    const refused = new ApiError(serverErrorText(body, message), res.status, body);
    if (res.status === 401 || (res.status === 403 && !lacksAdminScope(refused))) noteRefusedRequest(init?.background ? backgroundFetch : undefined);
    if (res.status === 409 && isBotLimitRefusal(refused)) showBotLimit();
    if (res.status === 409 && isBotPausedRefusal(refused)) showBotLimit("paused");
    throw refused;
  }
  return body;
}

export async function apiFetch(input: RequestInfo | URL, init: ApiInit = {}): Promise<Response> {
  const { timeoutMs, signal, background, headers, ...rest } = init;
  if (background && pageHidden()) await pageShown(signal ?? undefined);
  if (cloudAsleep()) {
    if (background) throw new ApiError("My Cloud is asleep", 503, { error: "asleep" });
    markCloudAwake();
  }
  const sent = new Headers(headers ?? (input instanceof Request ? input.headers : undefined));
  if (input === "/api/bots" && rest.method?.toUpperCase() === "POST" && !sent.has("Accept-Language")) sent.set("Accept-Language", activeLocale());
  if (background) sent.set(BACKGROUND_HEADER, "1");
  const write = (rest.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase() !== "GET";
  if (write) forgetSharedSession();
  const res = await serverFetch(input, { ...rest, headers: sent, signal: timeoutMs === undefined ? signal
    : signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) }).finally(() => { if (write) forgetSharedSession(); });
  if (res.status === 401 || res.status === 403) forgetSharedSession();
  if (asleepAnswer(res)) {
    markCloudAsleep();
    throw new ApiError("My Cloud is asleep", 503, { error: "asleep" });
  }
  return res;
}

const backgroundFetch: typeof fetch = (input, init) => apiFetch(input, { ...init, background: true });

/** A background request from a hidden page, sent once it shows again (src/lib/cloud-power.ts `pageShown`), by then refused if
 * the Cloud home fell asleep meanwhile. Reads of one path without a signal of their own share one request. */
function heldUntilShown<T>(path: string, init: ApiInit): Promise<T> {
  const shared = (init.method ?? "GET").toUpperCase() === "GET" && !init.signal;
  const waiting = shared ? heldReads.get(path) : undefined;
  if (waiting) return waiting as Promise<T>;
  const sent = pageShown(init.signal ?? undefined).then(() => api<T>(path, init));
  if (!shared) return sent;
  heldReads.set(path, sent);
  void sent.finally(() => { if (heldReads.get(path) === sent) heldReads.delete(path); }).catch(() => {});
  return sent;
}

/** A 200 that isn't the snapshot: `api` turns a non-JSON answer into `{}`, and the reducer can't take a missing list. The part
 * fails instead, which keeps what's on screen. */
export function snapshotArrays<T>(answer: T, ...keys: (keyof T)[]): T {
  for (const key of keys) if (!Array.isArray(answer[key])) throw new Error(`Invalid snapshot: ${String(key)} is not a list`);
  return answer;
}

const RETRY_REQUEST_MS = [2_000, 5_000, 15_000, 30_000];

/** Sends `attempt` again after each failure, waiting longer each time, for as long as `wanted()` holds. */
export function retryRequest(wanted: () => boolean, attempt: () => Promise<unknown>): void {
  const run = (tries: number) => {
    attempt().catch(() => {
      if (wanted()) setTimeout(() => run(tries + 1), RETRY_REQUEST_MS[Math.min(tries, RETRY_REQUEST_MS.length - 1)]);
    });
  };
  run(0);
}
