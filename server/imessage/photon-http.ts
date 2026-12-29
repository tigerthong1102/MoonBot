import { setTimeout as delayRead } from "node:timers/promises";
import { z } from "zod";

export const PHOTON_VERSION = "2026-07-01";

export class PhotonError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status = 0) {
    super(code);
    this.name = "PhotonError";
    this.code = code;
    this.status = status;
  }
}

export function rejectPhoton(code = "photon_response_invalid"): never { throw new PhotonError(code); }

const photonId = (prefix: string) => z.string().regex(new RegExp("^pho_" + prefix + "_[0-7][0-9a-hjkmnp-tv-z]{25}$"));
export const projectId = photonId("prj");
export const eventId = photonId("evt");
export const messageId = photonId("msg");
export const userId = photonId("usr");
export const spaceId = photonId("spc");
export const resourceId = photonId("res");
// The platforms API defines assignment and operation IDs as opaque strings.
export const opaqueId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const idem = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);
const next = z.string().min(1).max(4096);
const limit = 2 * 1024 * 1024;

export function parsePhoton<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : rejectPhoton();
}

async function jsonBody(res: Response): Promise<unknown> {
  if (!res.body || !/^(application\/json|application\/problem\+json)(?:;|$)/i.test(res.headers.get("content-type") || "")) return rejectPhoton();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > limit) { await reader.cancel(); return rejectPhoton(); }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { return rejectPhoton(); }
  finally { reader.releaseLock(); }
}

type Request = { query?: Record<string, string>; body?: object; key?: string; signal?: AbortSignal; status?: number[] };
export function photonHttp(config: { projectId: string; apiKey: string }, transport: typeof fetch) {
  const project = parsePhoton(projectId, config.projectId), secret = config.apiKey;
  if (typeof secret !== "string" || !/^[!-~]{1,4096}$/.test(secret)) rejectPhoton("photon_config_invalid");
  const base = "https://api.photon.codes/v1/projects/" + project;

  async function request(path: string, input: Request = {}) {
    if (!/^\/[a-zA-Z0-9_/-]+$/.test(path)) return rejectPhoton();
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(input.query ?? {})) url.searchParams.set(key, value);
    const headers = new Headers({ Authorization: "Bearer " + secret, "Photon-Version": PHOTON_VERSION, Accept: "application/json" });
    if (input.key !== undefined) headers.set("Idempotency-Key", parsePhoton(idem, input.key));
    if (input.body) headers.set("Content-Type", "application/json");
    const timeout = AbortSignal.timeout(12_000);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    signal.throwIfAborted();
    const send = () => transport(url, { method: input.body ? "POST" : "GET",
      body: input.body ? JSON.stringify(input.body) : undefined, headers, signal,
      redirect: "error", credentials: "omit", cache: "no-store" });
    // Retry only a read, once, inside the original deadline. A lost write is never safe to replay here.
    let res: Response;
    try {
      const first = await send().catch(() => undefined);
      if (!input.body && (!first || (!first.redirected && [502, 503, 504].includes(first.status) &&
          first.headers.get("Photon-Version") === PHOTON_VERSION && !first.headers.has("retry-after")))) {
        await first?.body?.cancel();
        await delayRead(300, undefined, { signal });
        signal.throwIfAborted();
        res = await send();
      } else if (first) res = first;
      else throw new PhotonError("photon_unavailable");
    } catch { throw new PhotonError("photon_unavailable"); }
    if (res.redirected || res.headers.get("Photon-Version") !== PHOTON_VERSION) { await res.body?.cancel(); return rejectPhoton(); }
    const body = await jsonBody(res);
    if (!(input.status ?? [200]).includes(res.status)) {
      const tag = z.object({ code: z.enum(["ASSIGNMENT_EXISTS", "SHARED_LINE_CAP_EXCEEDED", "IMESSAGE_MODE_DEDICATED",
        "IDEMPOTENCY_REQUEST_IN_PROGRESS", "CHARGE_REFUSED", "ENTERPRISE_PLAN_REQUIRED"]) }).safeParse(body);
      throw new PhotonError(tag.success ? tag.data.code : "photon_request_rejected", res.status);
    }
    const after = res.headers.get("retry-after");
    const delay = after && /^\d+$/.test(after) ? Number(after) * 1000 : after ? Date.parse(after) - Date.now() : NaN;
    return { body, retryAfterMs: Number.isSafeInteger(delay) && delay >= 0 ? delay : undefined };
  }

  async function pages<T>(path: string, query: Record<string, string>, collection: string, item: z.ZodType<T>,
      signal?: AbortSignal, complete?: (page: T[]) => boolean) {
    const items: T[] = [], tokens = new Set<string>();
    let pageToken: string | undefined;
    for (let i = 0; i < 8; i++) {
      const result = await request(path, { query: { ...query, pageSize: "64", ...(pageToken ? { pageToken } : {}) }, signal });
      const raw = parsePhoton(z.record(z.string(), z.unknown()), result.body);
      const page = parsePhoton(z.array(item).max(64), raw[collection]);
      items.push(...page);
      if (complete?.(page) || raw.nextPageToken === undefined) return items;
      pageToken = parsePhoton(next, raw.nextPageToken);
      if (tokens.has(pageToken)) return rejectPhoton("photon_poll_incomplete");
      tokens.add(pageToken);
    }
    return rejectPhoton("photon_poll_incomplete");
  }
  return { project, request, pages };
}
export type PhotonHttp = ReturnType<typeof photonHttp>;
