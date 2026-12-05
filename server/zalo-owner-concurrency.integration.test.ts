import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import { runZaloOwnerPoll } from "./zalo-owner-poll-runner.ts";

afterEach(() => vi.unstubAllEnvs());

function fixture() {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const db = new DatabaseSync(":memory:");
  let now = Date.now(), polls = 0, sends = 0, mode = "normal", enabled = true;
  const inbox = createZaloInbox(db, () => now);
  const grantId = inbox.enroll({ adapter: "official", accountId: "bot", conversationType: "direct",
    conversationId: "chat", senderId: "owner", retentionDays: 1 });
  const zaloRequest: typeof fetch = async input => {
    const method = new URL(String(input)).pathname.split("/").pop();
    if (method === "getMe") {
      if (mode === "throw-access") enabled = false;
      return Response.json({ ok: true, result: { id: "bot" } });
    }
    if (method === "getWebhookInfo") {
      if (mode === "transaction-before-poll") db.exec("BEGIN IMMEDIATE");
      return Response.json({ ok: true, result: { url: "" } });
    }
    if (method === "getUpdates") {
      polls++; now++;
      return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
        message_id: "one", date: now, from: { id: "owner", is_bot: false },
        chat: { id: "chat", chat_type: "PRIVATE" }, text: "Xin chào",
      } } });
    }
    if (method === "sendMessage") {
      sends++;
      if (mode === "transaction-during-send") db.exec("BEGIN IMMEDIATE");
      return Response.json({ ok: true, result: { message_id: "receipt" } });
    }
    throw new Error("unexpected request");
  };
  const localRequest: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { prompt: string };
    return body.prompt.startsWith("synthetic ") ? Response.json({ error: "request exceeds context" }, { status: 400 }) :
      Response.json({ response: "Chào bạn", done: true, done_reason: "stop" });
  };
  const options = { db, grantId, accountId: "bot", owner: { senderId: "owner", conversationId: "chat" },
    token: "1:fixture", model: "fixture", allowed: () => { if (!enabled) throw new Error("access unavailable"); return true; },
    signal: new AbortController().signal, now: () => now, localRequest, zaloRequest,
    startLocalServer: async () => ({ url: "http://127.0.0.1:1234/api/generate", async close() {} }) };
  return { db, inbox, grantId, options, setMode: (value: string) => { mode = value; },
    get polls() { return polls; }, get sends() { return sends; } };
}

it("does not start an automatic runner while a manual poll holds the account", async () => {
  const f = fixture();
  try {
    const lease = f.inbox.beginOfficialPoll(f.grantId)!;
    expect(await runZaloOwnerPoll(f.options)).toBe("busy");
    expect(f.polls).toBe(0);
    expect(f.sends).toBe(0);
    f.inbox.finishOfficialPoll(lease, false);
  } finally { f.db.close(); }
});

it("does not consume an update if a transaction opens during webhook inspection", async () => {
  const f = fixture();
  try {
    f.setMode("transaction-before-poll");
    expect(await runZaloOwnerPoll(f.options)).toBe("busy");
    expect(f.polls).toBe(0);
    expect(f.sends).toBe(0);
  } finally { if (f.db.isTransaction) f.db.exec("ROLLBACK"); f.db.close(); }
});

it("retains an uncertain send rather than acknowledging inside an unrelated transaction", async () => {
  const f = fixture();
  try {
    f.setMode("transaction-during-send");
    expect(await runZaloOwnerPoll(f.options)).toBe("unknown");
    expect(f.sends).toBe(1);
    f.db.exec("ROLLBACK");
    expect(f.db.prepare("SELECT confirmed FROM lab_receipt").get()?.confirmed).toBe(0);
    expect(f.db.prepare("SELECT state FROM zalo_reply_actions").get()?.state).toBe("unknown");
  } finally { if (f.db.isTransaction) f.db.exec("ROLLBACK"); f.db.close(); }
});

it("returns unavailable when the authorization callback fails", async () => {
  const f = fixture();
  try {
    f.setMode("throw-access");
    expect(await runZaloOwnerPoll(f.options)).toBe("unavailable");
    expect(f.polls).toBe(0);
    expect(f.sends).toBe(0);
  } finally { f.db.close(); }
});

it("reports an uncertain receipt if authorization fails after the provider returned an update", async () => {
  const f = fixture();
  let fail = false;
  try {
    const request = f.options.zaloRequest;
    f.options.zaloRequest = async (input, init) => {
      const response = await request(input, init);
      if (new URL(String(input)).pathname.endsWith("/getUpdates")) fail = true;
      return response;
    };
    f.options.allowed = () => { if (fail) throw new Error("authorization unavailable"); return true; };
    expect(await runZaloOwnerPoll(f.options)).toBe("receipt-unknown");
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM zalo_events").get()?.n).toBe(0);
    expect(f.sends).toBe(0);
  } finally { f.db.close(); }
});

it("sets aside an oversized prompt and continues to a later message", async () => {
  const f = fixture();
  const controller = new AbortController();
  let polls = 0, sends = 0, now = Date.now();
  try {
    f.options.signal = controller.signal;
    f.options.zaloRequest = async input => {
      const method = new URL(String(input)).pathname.split("/").pop();
      if (method === "getMe") return Response.json({ ok: true, result: { id: "bot" } });
      if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "" } });
      if (method === "getUpdates") {
        polls++; now++;
        return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
          message_id: `message-${polls}`, date: now, from: { id: "owner", is_bot: false },
          chat: { id: "chat", chat_type: "PRIVATE" }, text: polls === 1 ? "a".repeat(7000) : "Xin chào",
        } } });
      }
      if (method === "sendMessage") {
        sends++; setTimeout(() => controller.abort(), 10);
        return Response.json({ ok: true, result: { message_id: "receipt" } });
      }
      throw new Error("unexpected request");
    };
    f.options.now = () => now;
    f.options.localRequest = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { prompt: string };
      if (body.prompt.startsWith("synthetic ") || body.prompt.length > 6000) return Response.json({ error: "request exceeds context" }, { status: 400 });
      return Response.json({ response: "Chào bạn", done: true, done_reason: "stop" });
    };
    expect(await runZaloOwnerPoll(f.options)).toBe("disabled");
    expect(polls).toBe(2);
    expect(sends).toBe(1);
    expect(f.db.prepare("SELECT sourceId,state FROM zalo_owner_auto_queue").all()).toEqual([{ sourceId: "message-1", state: "oversized" }]);
  } finally { controller.abort(); f.db.close(); }
}, 10_000);

it("leaves an oversized message pending if authorization is revoked during drafting", async () => {
  const f = fixture();
  try {
    f.options.localRequest = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { prompt: string };
      if (!body.prompt.startsWith("synthetic ")) f.options.allowed = () => false;
      return Response.json({ error: "request exceeds context" }, { status: 400 });
    };
    expect(await runZaloOwnerPoll(f.options)).toBe("disabled");
    expect(f.db.prepare("SELECT state FROM zalo_owner_auto_queue").all()).toEqual([{ state: "pending" }]);
    expect(f.sends).toBe(0);
  } finally { f.db.close(); }
}, 10_000);
