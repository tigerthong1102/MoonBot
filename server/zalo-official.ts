import { z } from "zod";
import type { createZaloInbox, ZaloReceipt } from "./zalo-inbox.ts";
import type { ZaloEvent } from "../shared/zalo-event.ts";

export const zaloPairingEnabled = () => process.env.STARTUPBOT_ZALO_OFFICIAL_PILOT === "1" &&
  process.env.STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT === "1";

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/);
const envelope = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.unknown(), error_code: z.unknown().optional() }),
  z.object({ ok: z.literal(false), error_code: z.number().int(), description: z.unknown().optional(), result: z.unknown().optional() }),
]);
const update = z.object({
  event_name: z.literal("message.text.received"),
  message: z.object({
    message_id: id,
    date: z.number().int().min(1).max(8_640_000_000_000_000),
    from: z.object({ id, is_bot: z.boolean() }),
    chat: z.object({ id, chat_type: z.enum(["PRIVATE", "GROUP"]) }),
    text: z.string().min(1).max(8_000),
    message_type: z.literal("CHAT_TEXT").optional(),
  }),
});

export function normalizedOfficialText(accountId: string, payload: unknown): ZaloEvent | undefined {
  const parsed = update.safeParse(payload);
  if (!parsed.success) {
    const type = z.object({ event_name: z.string() }).safeParse(payload);
    if (!type.success || type.data.event_name === "message.text.received") throw new ZaloOfficialError("protocol");
    return undefined;
  }
  const { message } = parsed.data;
  if (message.from.is_bot || message.chat.chat_type !== "PRIVATE") return undefined;
  return {
    adapter: "official", accountId, conversationId: message.chat.id, conversationType: "direct",
    senderId: message.from.id, messageId: message.message_id, timestamp: message.date,
    direction: "incoming", text: message.text,
  };
}

type Method = "getMe" | "getWebhookInfo" | "getUpdates" | "setWebhook" | "testWebhook" | "deleteWebhook";
type Failure = "disabled" | "configuration" | "identity-mismatch" | "webhook-not-found" | "unverified-webhook" | "webhook-configured" |
  "network" | "timeout" | "cancelled" | "protocol" | "authentication" | "access-denied" | "rate-limited" | "poll-in-progress" | "receipt-unknown";

export class ZaloOfficialError extends Error {
  readonly code: Failure;
  constructor(code: Failure) {
    super(code);
    this.code = code;
  }
}

export interface ZaloOfficialGrant {
  /** A fresh enrollment ID on each grant or change of scope. */
  grantId: string;
  accountId: string;
  conversationId: string;
  senderId: string;
}

const polling = new Set<string>();

function requireEnabled() {
  if (process.env.STARTUPBOT_ZALO_OFFICIAL_PILOT !== "1") throw new ZaloOfficialError("disabled");
}

export async function readZaloOfficialEnvelope(response: Response, signal: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) throw new ZaloOfficialError("protocol");
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 64 * 1024) throw new ZaloOfficialError("protocol");
      chunks.push(chunk.value);
    }
    return envelope.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    if (signal.aborted) throw new ZaloOfficialError(signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled");
    throw new ZaloOfficialError("protocol");
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function failure(code: number, method: Method): Failure {
  if (code === 404 && method === "getWebhookInfo") return "webhook-not-found";
  if (code === 401) return "authentication";
  if (code === 403 || code === 422) return "access-denied";
  if (code === 429 || (code === 426 && method === "testWebhook")) return "rate-limited";
  return "protocol";
}

function officialClient(token: string, request: typeof fetch, strictSuccess = false, strictEnvelope = false) {
  if (!/^\d{1,32}:[A-Za-z0-9_-]{1,256}$/.test(token)) {
    throw new ZaloOfficialError("configuration");
  }
  async function call(method: Method, signal?: AbortSignal, body: object = method === "getUpdates" ? { timeout: "30" } : {}) {
    requireEnabled();
    if (signal?.aborted) throw new ZaloOfficialError("cancelled");
    const deadline = AbortSignal.timeout(method === "getUpdates" ? 35_000 : 5_000);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response: Response;
    try {
      response = await request(`https://bot-api.zaloplatforms.com/bot${token}/${method}`, {
        method: "POST", headers: { "content-type": "application/json" }, redirect: "error",
        body: JSON.stringify(body),
        signal: requestSignal,
      });
    } catch {
      // Provider URLs contain the bot token.
      if (requestSignal.aborted) throw new ZaloOfficialError(deadline.aborted ? "timeout" : "cancelled");
      throw new ZaloOfficialError("network");
    }
    if (!response.ok && !(response.status === 408 && method === "getUpdates")) {
      await response.body?.cancel().catch(() => {});
      throw new ZaloOfficialError(failure(response.status, method));
    }
    const payload = await readZaloOfficialEnvelope(response, requestSignal);
    if (!payload.ok) {
      if (method === "getUpdates" && payload.error_code === 408 && (response.ok || response.status === 408)) {
        if (strictSuccess && (response.status !== 200 || payload.result != null)) throw new ZaloOfficialError("protocol");
        return null;
      }
      throw new ZaloOfficialError(failure(payload.error_code, method));
    }
    if (!response.ok || ((strictSuccess || strictEnvelope) && (response.status !== 200 || (payload.error_code !== undefined && payload.error_code !== 0))) || payload.result == null) throw new ZaloOfficialError("protocol");
    return payload.result;
  }

  async function verifyIdentity(expectedId?: string, signal?: AbortSignal) {
    const identity = z.object({ id, account_name: z.string().min(1).max(128).optional().catch(undefined) }).safeParse(await call("getMe", signal));
    if (!identity.success) throw new ZaloOfficialError("protocol");
    const accountId = identity.data.id;
    if (expectedId !== undefined && accountId !== expectedId) throw new ZaloOfficialError("identity-mismatch");
    return { accountId, ...(identity.data.account_name ? { accountName: identity.data.account_name } : {}) };
  }

  async function probe(expectedId?: string, signal?: AbortSignal) {
    const info = await verifyIdentity(expectedId, signal);
    try {
      const webhook = z.object({ url: z.string() }).safeParse(await call("getWebhookInfo", signal));
      if (!webhook.success) throw new ZaloOfficialError("unverified-webhook");
      return { ...info, webhookConfigured: webhook.data.url !== "" };
    } catch (error) {
      if (!(error instanceof ZaloOfficialError) || error.code === "disabled" || error.code === "cancelled") throw error;
      return { ...info, webhookConfigured: null, webhookError: error.code };
    }
  }

  return { probe, call, verifyIdentity };
}

export const verifyZaloOfficialIdentity = (token: string, accountId: string, signal: AbortSignal, request: typeof fetch = fetch) =>
  officialClient(token, request, true).verifyIdentity(accountId, signal);

export function createZaloOfficialWebhookClient(accountId: string, token: string, request: typeof fetch = fetch) {
  if (!id.safeParse(accountId).success) throw new ZaloOfficialError("configuration");
  const client = officialClient(token, request, true);
  const urlResult = z.object({ url: z.string() });
  return {
    verifyIdentity: () => client.verifyIdentity(accountId),
    async configuredUrl() {
      const result = await client.call("getWebhookInfo");
      const parsed = urlResult.safeParse(result);
      if (!parsed.success) throw new ZaloOfficialError("protocol");
      return parsed.data.url;
    },
    async configure(url: string, secret: string) {
      const result = await client.call("setWebhook", undefined, { url, secret_token: secret });
      return z.object({ url: z.literal(url), verification: z.object({ url: z.literal(url), ok: z.literal(true) }) })
        .safeParse(result).success;
    },
    async remove() {
      const result = await client.call("deleteWebhook");
      return result === true || z.object({ url:z.literal("") }).safeParse(result).success;
    },
    async test(url: string) {
      const result = await client.call("testWebhook");
      return z.object({ url: z.literal(url), ok: z.literal(true) }).safeParse(result).success;
    },
  };
}

export async function sendZaloPrivateText(token: string, chatId: string, text: string, signal: AbortSignal, request: typeof fetch = fetch, photo?: Blob) {
  requireEnabled();
  if (!/^\d{1,32}:[A-Za-z0-9_-]{1,256}$/.test(token) || !id.safeParse(chatId).success || !text.length || text.length > 2000 ||
      (photo && (photo.type !== "image/png" || !photo.size || photo.size > 32768))) {
    throw new ZaloOfficialError("configuration");
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  deadline.throwIfAborted();
  try {
    const form = photo ? new FormData() : undefined;
    if (photo && form) {
      form.append("chat_id", chatId);
      form.append("caption", text);
      form.append("photo", photo, "VietQR.png");
    }
    const method = form ? "sendPhoto" : "sendMessage";
    const response = await request(`https://bot-api.zaloplatforms.com/bot${token}/${method}`, {
      method: "POST", redirect: "error", signal: deadline,
      ...(form ? { body: form } : { headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chatId, text }) }),
    });
    if (response.status !== 200) { await response.body?.cancel(); throw new Error(); }
    const payload = await readZaloOfficialEnvelope(response, deadline);
    deadline.throwIfAborted();
    if (!payload.ok || (payload.error_code !== undefined && payload.error_code !== 0)) throw new Error();
    return z.object({ message_id: id }).parse(payload.result).message_id;
  } catch { throw new ZaloOfficialError("receipt-unknown"); }
}

export const probeZaloOfficialToken = (token: string, signal?: AbortSignal, request: typeof fetch = fetch) =>
  officialClient(token, request).probe(undefined, signal);

export function createZaloOfficialReader(accountId: string, token: string, request: typeof fetch = fetch, onDispatch?: () => void) {
  if (!id.safeParse(accountId).success) throw new ZaloOfficialError("configuration");
  const client = officialClient(token, request, false, true);
  const probe = (signal?: AbortSignal) => client.probe(accountId, signal);
  return {
    probe,
    async receiveOnce(options: {
      grant: () => Readonly<ZaloOfficialGrant> | undefined;
      /** Recheck grantId and persist or deduplicate the event atomically before returning. */
      accept: (event: ZaloEvent, grantId: string) => ZaloReceipt;
      canPoll?: () => boolean;
      signal?: AbortSignal;
    }) {
      requireEnabled();
      const grant = options.grant();
      if (!grant || grant.accountId !== accountId || !id.safeParse(grant.grantId).success ||
          !id.safeParse(grant.conversationId).success || !id.safeParse(grant.senderId).success) return "revoked";
      const initial = { ...grant };
      const isCurrent = () => {
        const current = options.grant();
        return current?.grantId === initial.grantId && current?.accountId === accountId &&
          current.conversationId === initial.conversationId && current.senderId === initial.senderId;
      };
      if (polling.has(accountId)) throw new ZaloOfficialError("poll-in-progress");
      polling.add(accountId);
      try {
        const status = await probe(options.signal);
        if (status.webhookConfigured === null) throw new ZaloOfficialError(status.webhookError);
        if (status.webhookConfigured) throw new ZaloOfficialError("webhook-configured");
        if (!isCurrent() || options.signal?.aborted) return "revoked";
        if (options.canPoll && !options.canPoll()) throw new ZaloOfficialError("poll-in-progress");
        let payload: unknown;
        onDispatch?.();
        try { payload = await client.call("getUpdates", options.signal); }
        catch (error) {
          if (error instanceof ZaloOfficialError && ["network", "timeout", "cancelled"].includes(error.code)) throw new ZaloOfficialError("receipt-unknown");
          throw error;
        }
        if (options.canPoll && !options.canPoll()) throw new ZaloOfficialError(payload === null ? "poll-in-progress" : "receipt-unknown");
        requireEnabled();
        try { if (!isCurrent() || options.signal?.aborted) return "revoked"; }
        catch (error) { if (payload !== null) throw new ZaloOfficialError("receipt-unknown"); throw error; }
        if (payload === null) return "idle";
        const event = normalizedOfficialText(accountId, payload);
        if (!event || event.conversationId !== initial.conversationId || event.senderId !== initial.senderId) return "ignored";
        try {
          return options.accept(event, initial.grantId);
        } catch {
          throw new ZaloOfficialError("receipt-unknown");
        }
      } finally {
        polling.delete(accountId);
      }
    },
  };
}

export async function verifyZaloWebhookAbsent(token: string, signal: AbortSignal, request: typeof fetch = fetch) {
  const value = await officialClient(token, request, false, true).call("getWebhookInfo", signal);
  const webhook = z.object({ url: z.string() }).safeParse(value);
  return webhook.success && webhook.data.url === "";
}

export async function identifyZaloOfficialToken(token: string, signal: AbortSignal, request: typeof fetch = fetch) {
  return officialClient(token, request, false, true).verifyIdentity(undefined, signal);
}

export async function verifySupervisedZaloPairing(accountId: string, token: string, signal: AbortSignal, request: typeof fetch = fetch) {
  const client = officialClient(token, request, true);
  await client.verifyIdentity(accountId, signal);
  const webhook = await client.call("getWebhookInfo", signal);
  return z.object({ url: z.literal("") }).safeParse(webhook).success;
}

export function createZaloSupervisedPairingReader(accountId: string, token: string, request: typeof fetch = fetch) {
  const client = officialClient(token, request, true);
  return async (signal: AbortSignal, current: () => boolean, beforePoll: () => void) => {
    if (!current() || signal.aborted) throw new ZaloOfficialError("cancelled");
    if (polling.has(accountId)) throw new ZaloOfficialError("poll-in-progress");
    polling.add(accountId);
    try {
      await client.verifyIdentity(accountId, signal);
      const webhook = await client.call("getWebhookInfo", signal);
      if (!z.object({ url: z.literal("") }).safeParse(webhook).success) throw new ZaloOfficialError("webhook-configured");
      if (!current() || signal.aborted) throw new ZaloOfficialError("cancelled");
      let payload: unknown;
      beforePoll();
      try { payload = await client.call("getUpdates", signal); }
      catch { throw new ZaloOfficialError("receipt-unknown"); }
      try { if (!current() || signal.aborted) throw new ZaloOfficialError("receipt-unknown"); }
      catch { throw new ZaloOfficialError("receipt-unknown"); }
      if (payload === null) return { state: "idle" } as const;
      let event;
      try { event = normalizedOfficialText(accountId, payload); }
      catch { return { state: "unexpected" } as const; }
      return event ? { state: "event", event } as const : { state: "unexpected" } as const;
    } finally { polling.delete(accountId); }
  };
}

export async function receiveOfficialIntoInbox(reader: ReturnType<typeof createZaloOfficialReader>,
  inbox: ReturnType<typeof createZaloInbox>, grantId: string, signal?: AbortSignal,
  onPersisted?: (event: ZaloEvent) => void, allowed: () => boolean = () => true, distinguishErasure = false, ownerNonce?: string) {
  requireEnabled();
  if (!allowed() || inbox.grant(grantId)?.adapter !== "official") return "revoked";
  const lease = inbox.beginOfficialPoll(grantId, ownerNonce);
  if (!lease) return inbox.grant(grantId) ? "poll-in-progress" : "revoked";
  let observed = false;
  let failed = false;
  let failure: unknown;
  let result: Awaited<ReturnType<typeof reader.receiveOnce>> | undefined;
  try {
    result = await reader.receiveOnce({
      grant: () => allowed() ? inbox.grant(grantId) : undefined,
      accept: (event, epoch) => allowed() ? inbox.accept(event, epoch, lease, onPersisted, distinguishErasure) : "revoked",
      canPoll: () => !onPersisted || inbox.canAcceptDurably(),
      signal,
    });
    observed = result === "persisted" || result === "duplicate" || result === "idle" || result === "ignored" || result === "erased" || result === "expired";
  } catch (error) {
    failed = true;
    failure = error;
  }
  try { inbox.finishOfficialPoll(lease, observed); }
  catch { if (!failed) { failed = true; failure = new ZaloOfficialError("receipt-unknown"); } }
  if (failed) throw failure;
  return result!;
}
