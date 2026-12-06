import { z } from "zod";

const id = z.string().regex(/^[0-9]{1,32}$/);
const responseSchema = z.object({ error: z.literal(0), data: z.object({ oaid: id, name: z.string().min(1).max(256),
  is_verified: z.boolean().optional(), package_name: z.string().min(1).max(128).optional() }) });

/** Verify a token against the OA chosen during OAuth before granting access or persisting it. */
export async function verifyZaloOaIdentity(accountId: string, token: string, signal: AbortSignal, request: typeof fetch = fetch) {
  if (!id.safeParse(accountId).success || !/^[\x21-\x7e]{1,4096}$/.test(token)) throw Error("invalid-input");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  try {
    const response = await request("https://openapi.zalo.me/v2.0/oa/getoa", {
      method: "GET", headers: { access_token: token }, redirect: "error", signal: deadline,
    });
    if (!response.ok || !response.body) { await response.body?.cancel().catch(() => {}); throw Error(); }
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 65_536) throw Error();
        chunks.push(part.value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    deadline.throwIfAborted();
    const parsed = responseSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
    if (parsed.data.oaid !== accountId) throw Error();
    return { accountId: parsed.data.oaid, name: parsed.data.name, verified: parsed.data.is_verified, packageName: parsed.data.package_name };
  } catch {
    // Tokens and remote payloads must not enter errors or logs.
    throw Error("oa-identity-unverified");
  }
}
