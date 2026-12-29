import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";

export class LinqInventoryDenied extends Error {
  constructor() { super("linq_inventory_denied"); }
}
export function invalidLinq(): never { throw new Error("linq_unavailable"); }
export function checked<T>(schema: z.ZodType<T>, raw: unknown): T {
  const value = schema.safeParse(raw);
  return value.success ? value.data : invalidLinq();
}

async function read(response: Response) {
  if (!response.body || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    return invalidLinq();
  }
  const stream = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await stream.read();
      if (part.done) break;
      length += part.value.length;
      if (length > 2 * 1024 * 1024) { await stream.cancel(); return invalidLinq(); }
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } finally { stream.releaseLock(); }
}

export function linqHttp(apiKey: string, transport: typeof fetch) {
  if (!/^[!-~]{1,4096}$/.test(apiKey)) return invalidLinq();
  return async (path: string, abort?: AbortSignal, query?: Record<string, string>, body?: object) => {
    if (!/^\/[a-zA-Z0-9_/-]+$/.test(path)) return invalidLinq();
    const url = new URL("https://api.linqapp.com/api/partner/v3" + path);
    for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value);
    const headers = new Headers({ Authorization: "Bearer " + apiKey, Accept: "application/json" });
    if (body) headers.set("Content-Type", "application/json");
    const signal = AbortSignal.any([AbortSignal.timeout(10_000), ...(abort ? [abort] : [])]);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        signal.throwIfAborted();
        const res = await transport(url, { method: body ? "POST" : "GET", redirect: "error", signal, headers,
          ...(body && { body: JSON.stringify(body) }) }).catch(() => undefined);
        if (res && !res.redirected && res.status === (body ? 202 : 200)) return await read(res);
        await res?.body?.cancel();
        if (!body && path === "/phone_numbers" && res?.status === 403 && !res.redirected) throw new LinqInventoryDenied();
        // Linq may repeat a failed message even for the same key. Retry transient reads only.
        if (body || attempt || (res && (res.redirected || res.headers.has("retry-after") || ![502, 503, 504].includes(res.status)))) break;
        await wait(300, undefined, { signal });
      }
    } catch (error) {
      if (error instanceof LinqInventoryDenied) throw error;
      return invalidLinq();
    }
    return invalidLinq();
  };
}
