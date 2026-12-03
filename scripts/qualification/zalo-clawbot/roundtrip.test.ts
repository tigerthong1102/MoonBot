import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { REPLY, SAMPLE } from "../zalo-official/roundtrip.ts";
import { qualifyClawbotRoundtrip } from "./roundtrip.ts";

const success = (result: unknown) => Response.json({ ok: true, result });
const event = (text: string, messageId: string) => success({ event_name: "message.text.received", message: {
  message_id: messageId, date: Date.now(), from: { id: "sender", is_bot: false },
  chat: { id: "private-chat", chat_type: "PRIVATE" }, text,
} });

beforeEach(() => vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1"));
afterEach(() => vi.unstubAllEnvs());

function fixture() {
  const db = new DatabaseSync(":memory:");
  let challenge = "", updates = 0;
  const calls: string[] = [];
  const sends: unknown[] = [];
  const request = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const method = url.pathname.split("/").at(-1)!;
    calls.push(method);
    switch (method) {
      case "getMe": return success({ id: "123" });
      case "getWebhookInfo": return success({ url: "" });
      case "getUpdates": return ++updates === 1 ? event(challenge, "challenge") : event(SAMPLE, "sample");
      case "sendMessage": sends.push(JSON.parse(String(init?.body))); return success({ message_id: "receipt" });
      default: throw new Error("unexpected request");
    }
  });
  const options = {
    candidate: { botToken: "123:fixture" }, expires: Date.now() + 60_000, db, request,
    announce: (value: string) => { challenge = value; }, signal: new AbortController().signal,
    confirmDedicatedBot: true, confirmSingleReply: true, confirmZeroProviderCost: true,
  };
  return { db, calls, sends, options };
}

it("passes a token-only candidate through identity validation and one isolated reply", async () => {
  const f = fixture();
  try {
    expect(await qualifyClawbotRoundtrip(f.options)).toBe("provider-acknowledged");
    expect(f.calls).toEqual(["getMe", "getWebhookInfo", "getMe", "getWebhookInfo", "getUpdates", "getWebhookInfo", "getUpdates", "getWebhookInfo", "sendMessage"]);
    expect(f.sends).toEqual([{ chat_id: "private-chat", text: REPLY }]);
  } finally { f.db.close(); }
});

it.each(["confirmDedicatedBot", "confirmSingleReply", "confirmZeroProviderCost"] as const)(
  "does not contact the provider without %s", async flag => {
    const f = fixture();
    try {
      expect(await qualifyClawbotRoundtrip({ ...f.options, [flag]: false })).toBe("confirmation-required");
      expect(f.calls).toEqual([]);
    } finally { f.db.close(); }
  },
);

it("does not poll when the reported bot identity differs", async () => {
  const f = fixture();
  try {
    expect(await qualifyClawbotRoundtrip({ ...f.options, candidate: { ...f.options.candidate, botId: "other" } })).toBe("identity-mismatch");
    expect(f.calls).toEqual(["getMe", "getWebhookInfo"]);
  } finally { f.db.close(); }
});

it("does not poll when the session expires or is cancelled during identity validation", async () => {
  const f = fixture();
  const controller = new AbortController();
  let now = 1;
  const request = vi.fn<typeof fetch>(async input => {
    const method = new URL(String(input)).pathname.split("/").at(-1);
    if (method === "getMe") return success({ id: "123" });
    now = 60_000;
    return success({ url: "" });
  });
  try {
    expect(await qualifyClawbotRoundtrip({ ...f.options, request, expires: 60_000, now: () => now })).toBe("expired");
    expect(request).toHaveBeenCalledTimes(2);
    controller.abort();
    expect(await qualifyClawbotRoundtrip({ ...f.options, signal: controller.signal })).toBe("cancelled");
    expect(f.calls).toEqual([]);
  } finally { f.db.close(); }
});

it("stops before a reply when the session expires while polling", async () => {
  const f = fixture();
  let now = 1;
  const request: typeof fetch = async (input, init) => {
    const result = await f.options.request(input, init);
    if (new URL(String(input)).pathname.endsWith("/getUpdates")) now = 60_000;
    return result;
  };
  try {
    expect(await qualifyClawbotRoundtrip({ ...f.options, request, now: () => now, expires: 60_000 })).toBe("stopped");
    expect(f.calls).toContain("getUpdates");
    expect(f.sends).toEqual([]);
  } finally { f.db.close(); }
});

it("does not arm a send receipt when expiry occurs while reading the final webhook response", async () => {
  const first = fixture(), next = fixture();
  let now = 1, webhooks = 0;
  const request: typeof fetch = async (input, init) => {
    const result = await first.options.request(input, init);
    if (new URL(String(input)).pathname.endsWith("/getWebhookInfo") && ++webhooks === 4) {
      await result.body?.cancel();
      const stream = new ReadableStream<Uint8Array>({ pull(controller) {
        now = 60_000;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ ok: true, result: { url: "" } })));
        controller.close();
      } }, { highWaterMark: 0 });
      return new Response(stream);
    }
    return result;
  };
  try {
    expect(await qualifyClawbotRoundtrip({ ...first.options, request, now: () => now, expires: 60_000 })).toBe("stopped");
    expect(first.sends).toEqual([]);
    expect(await qualifyClawbotRoundtrip({ ...next.options, db: first.db })).toBe("provider-acknowledged");
  } finally { first.db.close(); next.db.close(); }
});
