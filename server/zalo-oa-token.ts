import { z } from "zod";

const opaque = z.string().min(1).max(4096).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\s]+$/u);
const tokens = z.object({
  access_token: opaque,
  refresh_token: opaque,
  expires_in: z.union([z.string().regex(/^[1-9][0-9]{0,7}$/), z.number().int().positive().max(31_536_000)]),
  error: z.union([z.literal(0), z.literal("0")]).optional(),
});

/** An OAuth code is single-use; an ambiguous exchange must start a new authorization. */
export function createZaloOaCodeExchange(input: { appId: string; secretKey: string; code: string; verifier: string }, request: typeof fetch = fetch) {
  const { appId, secretKey, code, verifier } = input;
  if (!/^[0-9]{1,32}$/.test(appId) || !opaque.safeParse(secretKey).success ||
      !opaque.safeParse(code).success || !/^[A-Za-z0-9]{43}$/.test(verifier)) throw new Error("invalid-input");
  let credentials: typeof input | undefined = { appId, secretKey, code, verifier };
  let attempted = false;
  return async (signal: AbortSignal) => {
    if (attempted) throw new Error("already-attempted");
    if (signal.aborted) throw new Error("cancelled");
    attempted = true;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    try {
      const body = new URLSearchParams({ app_id: credentials!.appId, code: credentials!.code, code_verifier: credentials!.verifier, grant_type: "authorization_code" });
      const response = await request("https://oauth.zaloapp.com/v4/oa/access_token", {
        method: "POST", redirect: "error", signal: deadline,
        headers: { "content-type": "application/x-www-form-urlencoded", secret_key: credentials!.secretKey }, body,
      });
      if (!response.ok || !response.body) { await response.body?.cancel().catch(() => {}); throw new Error(); }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > 16_384) throw new Error();
          chunks.push(part.value);
        }
      } finally { await reader.cancel().catch(() => {}); }
      deadline.throwIfAborted();
      const parsed = tokens.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
      const expiresIn = Number(parsed.expires_in);
      if (!Number.isSafeInteger(expiresIn) || expiresIn < 1 || expiresIn > 31_536_000) throw new Error();
      return { accessToken: parsed.access_token, refreshToken: parsed.refresh_token, expiresIn };
    } catch {
      throw new Error("outcome-unknown");
    } finally { credentials = undefined; }
  };
}
