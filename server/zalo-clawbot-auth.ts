import { z } from "zod";

const service = "https://bot.zaloplatforms.com";
const identifier = z.union([z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/), z.number().int().safe().nonnegative().transform(String)]);
const secret = z.string().min(1).max(4096).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\s]+$/u);
const botToken = z.string().regex(/^\d{1,32}:[A-Za-z0-9_-]{1,256}$/);
const envelope = z.object({ ok: z.boolean().optional(), error_code: z.number().optional(), result: z.unknown().optional() });

async function json(response: Response) {
  if (!response.body) throw new Error("protocol");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 16_384) throw new Error("protocol");
      chunks.push(part.value);
    }
    const raw: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw) &&
        ["result", "ok", "error_code"].some(key => Object.hasOwn(raw, key))) {
      const result = envelope.safeParse(raw);
      if (!result.success) throw new Error("protocol");
      return result.data;
    }
    return { result: raw };
  } finally { await reader.cancel().catch(() => {}); }
}

// Protocol shapes based on @zalo-platforms/openclaw-zaloclawbot 0.1.4 (MIT); license: scripts/qualification/zalo-clawbot/LICENSE.zalo-platforms.
export function createZaloClawbotAuth(request: typeof fetch, now = Date.now) {
  async function call(url: string, signal: AbortSignal) {
    try {
      const response = await request(url, { method: "GET", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
      if (!response.ok && response.status !== 202 && response.status !== 498) {
        await response.body?.cancel().catch(() => {});
        throw new Error("unavailable");
      }
      if (response.status === 202) { await response.body?.cancel().catch(() => {}); return { error_code: 202, httpStatus: 202 }; }
      if (response.status === 498) { await response.body?.cancel().catch(() => {}); return { error_code: 498, httpStatus: 498 }; }
      return { ...await json(response), httpStatus: response.status };
    } catch { throw new Error(signal.aborted ? "cancelled" : "unavailable"); }
  }
  return {
    async begin(signal: AbortSignal) {
      if (signal.aborted) throw new Error("cancelled");
      const started = now();
      if (!Number.isSafeInteger(started) || started < 0 || started > Number.MAX_SAFE_INTEGER - 300_000) throw new Error("protocol");
      const reply = await call(`${service}/agent/request-login`, signal);
      if (signal.aborted) throw new Error("cancelled");
      const received = now();
      if (!Number.isSafeInteger(received) || received < started) throw new Error("protocol");
      if (received >= started + 300_000) throw new Error("expired");
      if (reply.ok === false || (reply.error_code && reply.error_code !== 0)) throw new Error("unavailable");
      const result = z.object({ loginUrl: z.string().max(4096), zbsk: secret }).safeParse(reply.result);
      if (!result.success) throw new Error("protocol");
      let url: URL;
      try { url = new URL(result.data.loginUrl); } catch { throw new Error("protocol"); }
      if (Buffer.byteLength(url.href, "utf8") > 2000 || url.protocol !== "https:" || url.username || url.password || url.port ||
          !["zalo.me", "zaloapp.com", "zaloplatforms.com"].some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) throw new Error("protocol");
      return { loginUrl: url.href, session: result.data.zbsk, expires: started + 300_000 };
    },
    async check(session: string, expires: number, signal: AbortSignal) {
      if (signal.aborted) throw new Error("cancelled");
      const started = now();
      if (!secret.safeParse(session).success || !Number.isSafeInteger(expires) || !Number.isSafeInteger(started) || started < 0 || started >= expires) return { state: "expired" } as const;
      const url = new URL("/agent/get-login-status", service);
      url.searchParams.set("zbsk", session);
      const reply = await call(url.href, signal);
      if (signal.aborted) throw new Error("cancelled");
      const received = now();
      if (!Number.isSafeInteger(received) || received < started || received >= expires) return { state: "expired" } as const;
      if (reply.error_code === 498) return { state: "expired" } as const;
      if (reply.error_code === 202 || reply.httpStatus === 202) return { state: "pending" } as const;
      if (reply.ok === false || (reply.error_code && reply.error_code !== 0 && reply.error_code !== 202)) throw new Error("unavailable");
      const result = z.object({ isLogin: z.boolean(), botToken: botToken.optional(), botId: identifier.optional(), ownerId: identifier.optional() }).safeParse(reply.result);
      if (!result.success) throw new Error("protocol");
      if (!result.data.isLogin) return { state: "pending" } as const;
      if (!result.data.botToken) throw new Error("protocol");
      return { state: "candidate", botToken: result.data.botToken,
        ...(result.data.botId ? { botId: result.data.botId } : {}),
        ...(result.data.ownerId ? { ownerId: result.data.ownerId } : {}) } as const;
    },
  };
}
