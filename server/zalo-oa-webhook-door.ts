import type { createZaloInbox } from "./zalo-inbox.ts";
import { receiveZaloOaText } from "./zalo-oa-inbound.ts";
import { json, type IngressDoor } from "./webhook-ingress.ts";

type Binding = { appId: string; accountId: string; secret: string; inbox: ReturnType<typeof createZaloInbox>;
  grantForSender: (senderId: string) => string | undefined };

/** The host must resolve only locally approved bindings and protected credentials. */
export function createZaloOaWebhookDoor(resolve: (endpoint: string) => Binding | undefined): IngressDoor {
  let inflight = 0;
  return async (req, res, url) => {
    const match = /^\/hooks\/zalo-oa\/([A-Za-z0-9_-]{24})$/.exec(url.pathname);
    if (!match) return false;
    const reply = (status: number) => { json(res, status, {}); return true; };
    if (req.method !== "POST") return reply(405);
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return reply(415);
    const signature = req.headers["x-zevent-signature"];
    if (typeof signature !== "string" || !/^mac=[0-9a-f]{64}$/i.test(signature)) return reply(403);
    if (Number(req.headers["content-length"]) > 65_536) return reply(413);
    try { if (!resolve(match[1])) return reply(404); }
    catch { return reply(503); }
    if (inflight >= 8) return reply(429);
    inflight++;
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > 65_536) { res.setHeader("Connection", "close"); return reply(413); }
        chunks.push(buffer);
      }
      // Resolve after reading so a revoked binding cannot survive an in-flight request.
      const binding = resolve(match[1]);
      if (!binding) return reply(404);
      const result = receiveZaloOaText({ rawBody: Buffer.concat(chunks, size), signature, appId: binding.appId,
        accountId: binding.accountId, secret: binding.secret, grantId: binding.grantForSender, inbox: binding.inbox });
      return reply(result === "invalid" ? 403 : result === "unavailable" ? 503 : 200);
    } catch { return reply(503); }
    finally { inflight--; }
  };
}
