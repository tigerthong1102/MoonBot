import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { createZaloInbox } from "./zalo-inbox.ts";

// OA and Zalo Bot have different webhook authentication and identity namespaces.
const numericId = z.string().regex(/^[0-9]{1,32}$/);
const eventSchema = z.object({
  app_id: numericId, recipient: z.object({ id: numericId }), sender: z.object({ id: numericId }),
  event_name: z.literal("user_send_text"), timestamp: z.string().regex(/^[1-9][0-9]{0,15}$/),
  message: z.object({ msg_id: z.string().min(1).max(256).regex(/^[^\p{C}\s]+$/u), text: z.string().min(1).max(8000) }),
});

/** Handle one OA text event for an already authorized conversation. The caller supplies the
 * exact request bytes and the OA webhook secret from its protected credential store. */
export function receiveZaloOaText(options: {
  rawBody: Uint8Array; signature: string; appId: string; accountId: string; secret: string;
  grantId: string | ((senderId: string) => string | undefined); inbox: ReturnType<typeof createZaloInbox>; now?: number;
}): "accepted" | "ignored" | "invalid" | "unavailable" {
  const { rawBody, signature, appId, accountId, secret, grantId, inbox } = options;
  if (rawBody.byteLength === 0 || rawBody.byteLength > 65_536 || !/^[0-9]{1,32}$/.test(appId) ||
      !/^[0-9]{1,32}$/.test(accountId) || !secret || secret.length > 4096 ||
      !/^mac=[0-9a-f]{64}$/i.test(signature)) return "invalid";
  let raw: string, value: unknown;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(rawBody);
    value = JSON.parse(raw);
  } catch { return "invalid"; }
  const parsed = eventSchema.safeParse(value);
  if (!parsed.success) return "invalid";
  const event = parsed.data;
  if (event.app_id !== appId || event.recipient.id !== accountId) return "invalid";
  const timestamp = Number(event.timestamp), now = options.now ?? Date.now();
  if (!Number.isSafeInteger(timestamp) || !Number.isSafeInteger(now) || timestamp > now + 300_000) return "invalid";
  const expected = createHash("sha256").update(appId).update(rawBody).update(event.timestamp).update(secret).digest();
  const supplied = Buffer.from(signature.slice(4), "hex");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return "invalid";
  try {
    // Do not acknowledge an event inside a surrounding transaction which may roll back.
    if (!inbox.canAcceptDurably()) return "unavailable";
    const admittedGrant = typeof grantId === "function" ? grantId(event.sender.id) : grantId;
    if (!admittedGrant) return "ignored";
    const result = inbox.accept({ adapter: "oa", accountId, conversationId: event.sender.id, conversationType: "direct",
      senderId: event.sender.id, messageId: event.message.msg_id, timestamp, text: event.message.text, direction: "incoming" }, admittedGrant,
      undefined, undefined, false, { perGrant: 2000, total: 10000, bytes: 32 * 1024 * 1024, grantBytes: 4 * 1024 * 1024 });
    if (result === "persisted" || result === "duplicate") return "accepted";
    if (result === "conflict") return "invalid";
    if (result === "quota") return "unavailable";
    return "ignored";
  } catch { return "unavailable"; }
}
