import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import { createZaloOfficialReader, receiveOfficialIntoInbox } from "./zalo-official.ts";
import { createZaloOwnerLocalReply } from "./zalo-owner-local-reply.ts";
import { runZaloOwnerPoll } from "./zalo-owner-poll-runner.ts";

afterEach(() => vi.unstubAllEnvs());

it("receives scoped polling events and replies through local inference and the send ledger", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const db = new DatabaseSync(":memory:");
  let now = Date.now();
  try {
    const inbox = createZaloInbox(db, () => now);
    const scope = { adapter: "official" as const, accountId: "bot", conversationType: "direct" as const,
      conversationId: "owner-chat", senderId: "owner", retentionDays: 1 };
    const grantId = inbox.enroll(scope);
    const events = ["one", "two"].map((id, index) => ({ event_name: "message.text.received", message: {
      message_id: id, date: now + index + 1, from: { id: "owner", is_bot: false },
      chat: { id: "owner-chat", chat_type: "PRIVATE" }, text: `Câu hỏi ${id}`,
    } }));
    const sent: string[] = [];
    const zaloRequest: typeof fetch = async (input, init) => {
      const method = new URL(String(input)).pathname.split("/").pop();
      if (method === "getMe") return Response.json({ ok: true, result: { id: "bot" } });
      if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "" } });
      if (method === "getUpdates") return Response.json({ ok: true, result: events.shift() ?? null });
      if (method === "sendMessage") {
        const body = JSON.parse(String(init?.body)) as { chat_id: string; text: string };
        expect(body.chat_id).toBe("owner-chat");
        sent.push(body.text);
        return Response.json({ ok: true, result: { message_id: `receipt-${sent.length}` } });
      }
      throw new Error("unexpected request");
    };
    const localRequest: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { prompt: string };
      return body.prompt.startsWith("synthetic ")
        ? Response.json({ error: "request exceeds context" }, { status: 400 })
        : Response.json({ response: `Trả lời ${body.prompt}`, done: true, done_reason: "stop" });
    };
    const reader = createZaloOfficialReader("bot", "1:fixture", zaloRequest);
    for (const id of ["one", "two"]) {
      now++;
      expect(await receiveOfficialIntoInbox(reader, inbox, grantId)).toBe("persisted");
      const runtime = createZaloOwnerLocalReply({ db, accountId: "bot", owner: { senderId: "owner", conversationId: "owner-chat" },
        pollingGrantId: grantId, allowed: () => true, model: "fixture", now: () => now, localRequest, zaloRequest,
        startLocalServer: async () => ({ url: "http://127.0.0.1:1234/api/generate", async close() {} }) });
      expect((await runtime.replyOnce({ grantId, sourceId: id }, "1:fixture", new AbortController().signal)).status).toBe("acknowledged");
    }
    expect(sent).toEqual(["Trả lời Câu hỏi one", "Trả lời Câu hỏi two"]);
  } finally { db.close(); }
});

it("runs until cancelled, serializing two incoming messages and two replies", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const db = new DatabaseSync(":memory:");
  const controller = new AbortController();
  let now = Date.now(), sent = 0, polls = 0;
  try {
    const inbox = createZaloInbox(db, () => now);
    const grantId = inbox.enroll({ adapter: "official", accountId: "bot", conversationType: "direct",
      conversationId: "chat", senderId: "owner", retentionDays: 1 });
    const zaloRequest: typeof fetch = async input => {
      const method = new URL(String(input)).pathname.split("/").pop();
      if (method === "getMe") return Response.json({ ok: true, result: { id: "bot" } });
      if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "" } });
      if (method === "getUpdates") {
        polls++; now++;
        return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
          message_id: `message-${polls}`, date: now, from: { id: "owner", is_bot: false },
          chat: { id: "chat", chat_type: "PRIVATE" }, text: "Xin chào",
        } } });
      }
      if (method === "sendMessage") {
        sent++;
        if (sent === 2) setTimeout(() => controller.abort(), 10);
        return Response.json({ ok: true, result: { message_id: `receipt-${sent}` } });
      }
      throw new Error("unexpected request");
    };
    const localRequest: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { prompt: string };
      return body.prompt.startsWith("synthetic ") ? Response.json({ error: "request exceeds context" }, { status: 400 }) :
        Response.json({ response: "Chào bạn", done: true, done_reason: "stop" });
    };
    expect(await runZaloOwnerPoll({ db, grantId, accountId: "bot", owner: { senderId: "owner", conversationId: "chat" },
      token: "1:fixture", model: "fixture", allowed: () => true, signal: controller.signal, now: () => now,
      localRequest, zaloRequest, startLocalServer: async () => ({ url: "http://127.0.0.1:1234/api/generate", async close() {} }) }))
      .toBe("disabled");
    expect(sent).toBe(2);
    expect(polls).toBe(2);
  } finally { controller.abort(); db.close(); }
}, 10_000);

it.each(["draft-failure", "unknown-send", "unknown-send-revoke"])("keeps the queued message after %s and never repeats an uncertain send", async failure => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const db = new DatabaseSync(":memory:");
  const controller = new AbortController();
  let now = Date.now(), polls = 0, sends = 0, healthy = false, webhook = false, takeover = false, identityCalls = 0, identityTakeover = false, identityTransaction = false;
  try {
    const inbox = createZaloInbox(db, () => now);
    const grantId = inbox.enroll({ adapter: "official", accountId: "bot", conversationType: "direct",
      conversationId: "chat", senderId: "owner", retentionDays: 1 });
    const zaloRequest: typeof fetch = async input => {
      const method = new URL(String(input)).pathname.split("/").pop();
      if (method === "getMe") {
        identityCalls++;
        if (identityTakeover && identityCalls === 2) webhook = true;
        if (identityTransaction && identityCalls === 2) db.exec("BEGIN IMMEDIATE");
        return Response.json({ ok: true, result: { id: "bot" } });
      }
      if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: webhook ? "https://example.test/hook" : "" } });
      if (method === "getUpdates") {
        polls++; now++;
        return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
          message_id: "one", date: now, from: { id: "owner", is_bot: false },
          chat: { id: "chat", chat_type: "PRIVATE" }, text: "Xin chào",
        } } });
      }
      if (method === "sendMessage") {
        sends++;
        if (failure.startsWith("unknown-send")) throw new Error("receipt lost");
        setTimeout(() => controller.abort(), 10);
        return Response.json({ ok: true, result: { message_id: "receipt" } });
      }
      throw new Error("unexpected request");
    };
    const localRequest: typeof fetch = async (_input, init) => {
      if (!healthy && failure === "draft-failure") return new Response("unavailable", { status: 503 });
      const body = JSON.parse(String(init?.body)) as { prompt: string };
      if (takeover && !body.prompt.startsWith("synthetic ")) webhook = true;
      return body.prompt.startsWith("synthetic ") ? Response.json({ error: "request exceeds context" }, { status: 400 }) :
        Response.json({ response: "Chào bạn", done: true, done_reason: "stop" });
    };
    const options = { db, grantId, accountId: "bot", owner: { senderId: "owner", conversationId: "chat" },
      token: "1:fixture", model: "fixture", allowed: () => true, signal: controller.signal, now: () => now,
      localRequest, zaloRequest, startLocalServer: async () => ({ url: "http://127.0.0.1:1234/api/generate", async close() {} }) };
    expect(await runZaloOwnerPoll(options)).toBe(failure.startsWith("unknown-send") ? "unknown" : "draft-unavailable");
    expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_owner_auto_queue").get()?.n).toBe(1);
    healthy = true;
    if (failure === "draft-failure") {
      db.exec("BEGIN IMMEDIATE");
      expect(await runZaloOwnerPoll(options)).toBe("unavailable");
      expect(sends).toBe(0);
      db.exec("ROLLBACK");
      webhook = true;
      expect(await runZaloOwnerPoll(options)).toBe("unavailable");
      expect(sends).toBe(0);
      webhook = false;
      vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "0");
      expect(await runZaloOwnerPoll(options)).toBe("disabled");
      expect(sends).toBe(0);
      vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
      takeover = true;
      expect(await runZaloOwnerPoll(options)).toBe("changed");
      expect(sends).toBe(0);
      takeover = false; webhook = false;
      identityCalls = 0; identityTakeover = true;
      expect(await runZaloOwnerPoll(options)).toBe("changed");
      expect(sends).toBe(0);
      identityTakeover = false; webhook = false;
      identityCalls = 0; identityTransaction = true;
      expect(await runZaloOwnerPoll(options)).toBe("changed");
      expect(sends).toBe(0);
      db.exec("ROLLBACK"); identityTransaction = false; now += 180_001;
    }
    expect(await runZaloOwnerPoll(options)).toBe(failure.startsWith("unknown-send") ? "unknown" : "disabled");
    expect(polls).toBe(1);
    expect(sends).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_owner_auto_queue").get()?.n).toBe(failure.startsWith("unknown-send") ? 1 : 0);
    if (failure === "unknown-send") {
      now += 86_400_001;
      expect(await runZaloOwnerPoll(options)).toBe("unknown");
      expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_owner_auto_queue").get()?.n).toBe(0);
      expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_events").get()?.n).toBe(0);
      expect(inbox.revoke(grantId)).toBe(true);
      expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_owner_auto_queue").get()?.n).toBe(0);
    }
    if (failure === "unknown-send-revoke") {
      expect(inbox.revoke(grantId)).toBe(true);
      expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_owner_auto_queue").get()?.n).toBe(0);
    }
  } finally { controller.abort(); db.close(); }
}, 10_000);

it("does not retain or reply to an event if authorization is revoked during polling", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const db = new DatabaseSync(":memory:");
  let now = Date.now(), enabled = true, sends = 0;
  try {
    const inbox = createZaloInbox(db, () => now);
    const grantId = inbox.enroll({ adapter: "official", accountId: "bot", conversationType: "direct",
      conversationId: "chat", senderId: "owner", retentionDays: 1 });
    const zaloRequest: typeof fetch = async input => {
      const method = new URL(String(input)).pathname.split("/").pop();
      if (method === "getMe") return Response.json({ ok: true, result: { id: "bot" } });
      if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "" } });
      if (method === "getUpdates") {
        enabled = false; now++;
        return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
          message_id: "one", date: now, from: { id: "owner", is_bot: false },
          chat: { id: "chat", chat_type: "PRIVATE" }, text: "Xin chào",
        } } });
      }
      sends++;
      throw new Error("unexpected request");
    };
    expect(await runZaloOwnerPoll({ db, grantId, accountId: "bot", owner: { senderId: "owner", conversationId: "chat" },
      token: "1:fixture", model: "fixture", allowed: () => enabled, signal: new AbortController().signal, now: () => now,
      zaloRequest })).toBe("disabled");
    expect(inbox.read(grantId)).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_owner_auto_queue").get()?.n).toBe(0);
    expect(sends).toBe(0);
  } finally { db.close(); }
});

it("skips stale and erased updates and reports an ambiguous receipt if durable queueing fails", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const db = new DatabaseSync(":memory:");
  let now = Date.now(), polls = 0;
  try {
    const inbox = createZaloInbox(db, () => now);
    const grantId = inbox.enroll({ adapter: "official", accountId: "bot", conversationType: "direct",
      conversationId: "chat", senderId: "owner", retentionDays: 1 });
    inbox.eraseInterval(grantId, now, now);
    const zaloRequest: typeof fetch = async input => {
      const method = new URL(String(input)).pathname.split("/").pop();
      if (method === "getMe") return Response.json({ ok: true, result: { id: "bot" } });
      if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "" } });
      if (method === "getUpdates") {
        polls++;
        const date = polls === 1 ? now - 1 : polls === 2 ? now : ++now;
        if (polls === 3) db.exec("DROP TABLE zalo_owner_auto_queue");
        return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
          message_id: `message-${polls}`, date, from: { id: "owner", is_bot: false },
          chat: { id: "chat", chat_type: "PRIVATE" }, text: "Xin chào",
        } } });
      }
      throw new Error("unexpected request");
    };
    expect(await runZaloOwnerPoll({ db, grantId, accountId: "bot", owner: { senderId: "owner", conversationId: "chat" },
      token: "1:fixture", model: "fixture", allowed: () => true, signal: new AbortController().signal, now: () => now,
      zaloRequest })).toBe("receipt-unknown");
    expect(polls).toBe(3);
    expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_events WHERE grantId=?").get(grantId)?.n).toBe(0);
  } finally { db.close(); }
}, 10_000);

it("honors a database lease held by another process and reclaims it after expiry", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const db = new DatabaseSync(":memory:");
  const controller = new AbortController();
  let now = Date.now(), requests = 0;
  try {
    const inbox = createZaloInbox(db, () => now);
    const grantId = inbox.enroll({ adapter: "official", accountId: "bot", conversationType: "direct",
      conversationId: "chat", senderId: "owner", retentionDays: 1 });
    db.exec("CREATE TABLE zalo_owner_auto_lease (accountId TEXT PRIMARY KEY, grantId TEXT NOT NULL REFERENCES zalo_grants ON DELETE CASCADE, nonce TEXT NOT NULL, until INTEGER NOT NULL)");
    db.prepare("INSERT INTO zalo_owner_auto_lease VALUES(?,?,?,?)").run("bot", grantId, "other-process", now + 10_000);
    const zaloRequest: typeof fetch = async () => { requests++; controller.abort(); return Response.json({ ok: true, result: { id: "bot" } }); };
    const options = { db, grantId, accountId: "bot", owner: { senderId: "owner", conversationId: "chat" },
      token: "1:fixture", model: "fixture", allowed: () => true, signal: controller.signal, now: () => now, zaloRequest };
    expect(await runZaloOwnerPoll(options)).toBe("busy");
    const reader = createZaloOfficialReader("bot", "1:fixture", zaloRequest);
    expect(await receiveOfficialIntoInbox(reader, inbox, grantId)).toBe("poll-in-progress");
    expect(requests).toBe(0);
    now += 10_001;
    expect(await runZaloOwnerPoll(options)).toBe("disabled");
    expect(requests).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_owner_auto_lease").get()?.n).toBe(0);
  } finally { controller.abort(); db.close(); }
});

it("releases the process guard when a concurrent writer blocks lease cleanup", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const dir = mkdtempSync(join(tmpdir(), "zalo-owner-lock-"));
  const db = new DatabaseSync(join(dir, "inbox.sqlite")), other = new DatabaseSync(join(dir, "inbox.sqlite"));
  const controller = new AbortController();
  let now = Date.now(), locked = false;
  try {
    const inbox = createZaloInbox(db, () => now);
    const grantId = inbox.enroll({ adapter: "official", accountId: "bot", conversationType: "direct",
      conversationId: "chat", senderId: "owner", retentionDays: 1 });
    const zaloRequest: typeof fetch = async () => {
      other.exec("BEGIN IMMEDIATE"); locked = true; controller.abort();
      return Response.json({ ok: true, result: { id: "bot" } });
    };
    const options = { db, grantId, accountId: "bot", owner: { senderId: "owner", conversationId: "chat" },
      token: "1:fixture", model: "fixture", allowed: () => true, signal: controller.signal, now: () => now, zaloRequest };
    expect(await runZaloOwnerPoll(options)).toBe("disabled");
    other.exec("ROLLBACK"); locked = false; now += 180_001;
    expect(await runZaloOwnerPoll({ ...options, signal: new AbortController().signal, allowed: () => false })).toBe("disabled");
  } finally {
    if (locked) other.exec("ROLLBACK");
    controller.abort(); other.close(); db.close(); rmSync(dir, { recursive: true, force: true });
  }
});

it("preserves an ambiguous receipt when another writer blocks persistence and cleanup", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const dir = mkdtempSync(join(tmpdir(), "zalo-receipt-lock-"));
  const db = new DatabaseSync(join(dir, "inbox.sqlite")), other = new DatabaseSync(join(dir, "inbox.sqlite"));
  let now = Date.now(), locked = false;
  try {
    const inbox = createZaloInbox(db, () => now);
    const grantId = inbox.enroll({ adapter: "official", accountId: "bot", conversationType: "direct",
      conversationId: "chat", senderId: "owner", retentionDays: 1 });
    const zaloRequest: typeof fetch = async input => {
      const method = new URL(String(input)).pathname.split("/").pop();
      if (method === "getMe") return Response.json({ ok: true, result: { id: "bot" } });
      if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "" } });
      if (method === "getUpdates") {
        other.exec("BEGIN IMMEDIATE"); locked = true; now++;
        return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
          message_id: "one", date: now, from: { id: "owner", is_bot: false },
          chat: { id: "chat", chat_type: "PRIVATE" }, text: "Xin chào",
        } } });
      }
      throw new Error("unexpected request");
    };
    const options = { db, grantId, accountId: "bot", owner: { senderId: "owner", conversationId: "chat" },
      token: "1:fixture", model: "fixture", allowed: () => true, signal: new AbortController().signal, now: () => now, zaloRequest };
    expect(await runZaloOwnerPoll(options)).toBe("receipt-unknown");
    expect(await runZaloOwnerPoll(options)).toBe("unavailable");
  } finally {
    if (locked) other.exec("ROLLBACK");
    other.close(); db.close(); rmSync(dir, { recursive: true, force: true });
  }
});

it("records an acknowledgement when the owner pauses during the provider request", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const db = new DatabaseSync(":memory:"), controller = new AbortController();
  let now = Date.now(), enabled = true, sends = 0, polls = 0;
  try {
    const inbox = createZaloInbox(db, () => now);
    const grantId = inbox.enroll({ adapter: "official", accountId: "bot", conversationType: "direct",
      conversationId: "chat", senderId: "owner", retentionDays: 1 });
    const zaloRequest: typeof fetch = async input => {
      const method = new URL(String(input)).pathname.split("/").pop();
      if (method === "getMe") return Response.json({ ok: true, result: { id: "bot" } });
      if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "" } });
      if (method === "getUpdates") {
        polls++; now++;
        if (polls > 1) { setTimeout(() => controller.abort(), 10); return Response.json({ ok: false, error_code: 408 }); }
        return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
          message_id: "one", date: now, from: { id: "owner", is_bot: false },
          chat: { id: "chat", chat_type: "PRIVATE" }, text: "Xin chào",
        } } });
      }
      if (method === "sendMessage") { sends++; enabled = false; return Response.json({ ok: true, result: { message_id: "receipt" } }); }
      throw new Error("unexpected request");
    };
    const localRequest: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { prompt: string };
      return body.prompt.startsWith("synthetic ") ? Response.json({ error: "request exceeds context" }, { status: 400 }) :
        Response.json({ response: "Chào bạn", done: true, done_reason: "stop" });
    };
    const options = { db, grantId, accountId: "bot", owner: { senderId: "owner", conversationId: "chat" },
      token: "1:fixture", model: "fixture", allowed: () => enabled, signal: controller.signal, now: () => now,
      localRequest, zaloRequest, startLocalServer: async () => ({ url: "http://127.0.0.1:1234/api/generate", async close() {} }) };
    expect(await runZaloOwnerPoll(options)).toBe("unknown");
    expect(db.prepare("SELECT state FROM zalo_reply_actions").get()?.state).toBe("acknowledged");
    expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_owner_auto_queue").get()?.n).toBe(1);
    enabled = true;
    expect(await runZaloOwnerPoll(options)).toBe("disabled");
    expect(sends).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_owner_auto_queue").get()?.n).toBe(0);
  } finally { controller.abort(); db.close(); }
}, 10_000);

it("reports an uncertain receipt when another operation starts a transaction during polling", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const db = new DatabaseSync(":memory:");
  let now = Date.now();
  try {
    const inbox = createZaloInbox(db, () => now);
    const grantId = inbox.enroll({ adapter: "official", accountId: "bot", conversationType: "direct",
      conversationId: "chat", senderId: "owner", retentionDays: 1 });
    const zaloRequest: typeof fetch = async input => {
      const method = new URL(String(input)).pathname.split("/").pop();
      if (method === "getMe") return Response.json({ ok: true, result: { id: "bot" } });
      if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "" } });
      if (method === "getUpdates") {
        db.exec("BEGIN IMMEDIATE"); now++;
        return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
          message_id: "one", date: now, from: { id: "owner", is_bot: false },
          chat: { id: "chat", chat_type: "PRIVATE" }, text: "Xin chào",
        } } });
      }
      throw new Error("unexpected request");
    };
    expect(await runZaloOwnerPoll({ db, grantId, accountId: "bot", owner: { senderId: "owner", conversationId: "chat" },
      token: "1:fixture", model: "fixture", allowed: () => true, signal: new AbortController().signal, now: () => now,
      zaloRequest })).toBe("receipt-unknown");
    db.exec("ROLLBACK");
    expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_events").get()?.n).toBe(0);
  } finally { if (db.isTransaction) db.exec("ROLLBACK"); db.close(); }
});
