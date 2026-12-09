import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import { createZaloPersonalAuto } from "./zalo-personal-auto.ts";
import { ZALO_CONTEXT_EXCEEDED } from "./zalo-owner-local-text.ts";

function fixture() {
  const now = Date.now(), db = new DatabaseSync(":memory:"), inbox = createZaloInbox(db, () => now);
  const scope = { adapter: "personal", accountId: "123", conversationId: "321", conversationType: "direct", senderId: "321" } as const;
  const grantId = inbox.enroll({ ...scope, retentionDays: 1 });
  for (const messageId of ["41", "42"]) inbox.accept({ ...scope, messageId, timestamp: now, text: `fixture ${messageId}`, direction: "incoming" }, grantId);
  return { db, grantId, now };
}

it("defers model work after the persisted per-sender quota and keeps receiving when its queue is full", async () => {
  const { db, grantId, now } = fixture(); let time = now;
  const draft = vi.fn(async () => "reply"), send = vi.fn(async () => "sent");
  const options = { db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => time };
  const first = createZaloPersonalAuto(options);
  try {
    db.prepare("INSERT INTO zalo_personal_auto_quota VALUES(?,?,?,10)").run("123", "321", time + 1000);
    first.enqueue("41"); first.kick(); await Promise.resolve();
    expect(draft).not.toHaveBeenCalled(); first.stop();
    const resumed = createZaloPersonalAuto(options);
    try {
      resumed.kick(); await Promise.resolve(); expect(draft).not.toHaveBeenCalled();
      time += 61_000; resumed.kick(); await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      const add = db.prepare("INSERT INTO zalo_personal_auto_queue VALUES(?,?)");
      for (let i = 0; i < 1000; i++) add.run(grantId, `fixture-${i}`);
      expect(resumed.enqueue("42")).toBe(true);
      expect(db.prepare("SELECT count(*) AS n FROM zalo_personal_auto_queue").get()?.n).toBe(1000);
      expect(db.prepare("SELECT 1 FROM zalo_events WHERE grantId=? AND messageId='42'").get(grantId)).toBeDefined();
      expect(db.prepare("SELECT 1 FROM zalo_personal_overflow WHERE grantId=? AND sourceId='42'").get(grantId)).toBeDefined();
      expect(db.prepare("SELECT 1 FROM zalo_personal_oversized WHERE grantId=? AND sourceId='42'").get(grantId)).toBeUndefined();
    } finally { resumed.stop(); }
  } finally { first.stop(); db.close(); }
});

it("shares the sender quota when switching from direct chat to a group", async () => {
  const { db, grantId: directGrant, now } = fixture(), inbox = createZaloInbox(db, () => now);
  const scope = { adapter: "personal", accountId: "123", conversationId: "456", conversationType: "group", senderId: "321" } as const;
  const grantId = inbox.enroll({ ...scope, retentionDays: 1 });
  inbox.accept({ ...scope, messageId: "43", timestamp: now, text: "group fixture", direction: "incoming" }, grantId);
  const draft = vi.fn(async () => "reply"), send = vi.fn(async () => "sent");
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => now });
  const direct = createZaloPersonalAuto({ db, accountId: "123", grantId: directGrant, allowed: () => true, draft, send, now: () => now });
  try {
    const directScope = { adapter: "personal", accountId: "123", conversationId: "321", conversationType: "direct", senderId: "321" } as const;
    for (let i = 0; i < 10; i++) {
      const messageId = String(100 + i);
      inbox.accept({ ...directScope, messageId, timestamp: now, text: "fixture", direction: "incoming" }, directGrant);
      direct.enqueue(messageId);
    }
    direct.kick(); await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(10)); direct.stop();
    auto.enqueue("43"); auto.kick(); await Promise.resolve();
    expect(draft).toHaveBeenCalledTimes(10);
    expect(db.prepare("SELECT 1 FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId='43'").get(grantId)).toBeDefined();
  } finally { direct.stop(); auto.stop(); db.close(); }
});

it("resumes a rate-limited reply on its own after a clock rollback", async () => {
  vi.useFakeTimers();
  const { db, grantId, now } = fixture(), draft = vi.fn(async () => "reply"), send = vi.fn(async () => "sent");
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send });
  try {
    db.prepare("INSERT INTO zalo_personal_auto_quota VALUES(?,?,?,1)").run("123", "321", now + 3600000);
    auto.enqueue("41"); auto.kick(); await vi.advanceTimersByTimeAsync(0);
    expect(auto.status()).toBe("waiting"); expect(draft).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledOnce();
  } finally { auto.stop(); db.close(); vi.useRealTimers(); }
});

it("continues to later messages when a source expires while drafting", async () => {
  const { db, grantId, now } = fixture(); let time = now, finish!: (reply: string) => void;
  db.prepare("UPDATE zalo_events SET expires=? WHERE grantId=? AND messageId='41'").run(now + 1000, grantId);
  const draft = vi.fn().mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; })).mockResolvedValue("reply");
  const send = vi.fn(async () => "sent");
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => time });
  try {
    auto.enqueue("41"); auto.enqueue("42"); auto.kick(); await vi.waitFor(() => expect(draft).toHaveBeenCalledOnce());
    time += 1001; finish("stale reply");
    await vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith("42", "reply"));
    expect(db.prepare("SELECT 1 FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId='41'").get(grantId)).toBeUndefined();
  } finally { auto.stop(); db.close(); }
});

it("caps sustained draft work and marks excess messages for manual reply", async () => {
  const { db, grantId, now } = fixture();
  const draft = vi.fn(async () => "reply"), send = vi.fn(async () => "sent");
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => now });
  try {
    db.prepare("INSERT INTO zalo_personal_auto_daily VALUES(?,?,?,30)").run("123", "321", now - 3600000);
    auto.enqueue("41"); auto.kick(); await vi.waitFor(() => expect(db.prepare("SELECT 1 FROM zalo_personal_overflow WHERE grantId=? AND sourceId='41'").get(grantId)).toBeDefined());
    expect(draft).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
    expect(db.prepare("SELECT 1 FROM zalo_events WHERE grantId=? AND messageId='41'").get(grantId)).toBeDefined();
  } finally { auto.stop(); db.close(); }
});

it("preserves the daily budget after a backward clock adjustment", async () => {
  const { db, grantId, now } = fixture(), draft = vi.fn(async () => "reply"), send = vi.fn(async () => "sent");
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => now });
  try {
    db.prepare("INSERT INTO zalo_personal_auto_daily VALUES(?,?,?,1)").run("123", "321", now + 3600000);
    auto.enqueue("41"); auto.kick(); await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(db.prepare("SELECT count FROM zalo_personal_auto_daily WHERE accountId='123' AND senderId='321'").get()?.count).toBe(2);
  } finally { auto.stop(); db.close(); }
});

it("never auto-sends an item already marked for manual reply", async () => {
  const { db, grantId, now } = fixture(), draft = vi.fn(async () => "reply"), send = vi.fn(async () => "sent");
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => now });
  try {
    auto.enqueue("41"); db.prepare("INSERT INTO zalo_personal_overflow VALUES(?,?)").run(grantId, "41");
    auto.kick(); await vi.waitFor(() => expect(db.prepare("SELECT 1 FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId='41'").get(grantId)).toBeUndefined());
    expect(draft).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
  } finally { auto.stop(); db.close(); }
});

it("skips an oversized or already answered item and continues with later messages", async () => {
  const { db, grantId, now } = fixture(), draft = vi.fn(async (text: string) => text.includes("41") ? ZALO_CONTEXT_EXCEEDED : "reply"), send = vi.fn(async () => "sent");
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => now });
  try {
    auto.enqueue("41"); auto.enqueue("42"); auto.kick();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send).toHaveBeenCalledWith("42", "reply");
    expect(db.prepare("SELECT sourceId FROM zalo_personal_oversized WHERE grantId=?").get(grantId)?.sourceId).toBe("41");
    auto.enqueue("41"); db.prepare("INSERT INTO zalo_personal_send_receipts VALUES(?,?,?,'sent',?)").run("123", grantId, "41", now);
    auto.kick(); await vi.waitFor(() => expect(db.prepare("SELECT count(*) AS n FROM zalo_personal_auto_queue").get()?.n).toBe(0));
    expect(draft).toHaveBeenCalledTimes(2);
  } finally { auto.stop(); db.close(); }
});

it("waits for a provisional manual receipt before inspecting it", async () => {
  const { db, grantId, now } = fixture(); let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; }), draft = vi.fn(async () => "reply"), send = vi.fn(async () => "sent");
  let sending = true;
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, pendingSend: () => sending ? pending : undefined, now: () => now });
  try {
    db.prepare("INSERT INTO zalo_personal_send_receipts VALUES(?,?,?,'unknown',?)").run("123", grantId, "41", now);
    auto.enqueue("42"); auto.kick(); await Promise.resolve(); expect(auto.status()).not.toBe("unknown");
    db.prepare("UPDATE zalo_personal_send_receipts SET state='sent'").run(); sending = false; finish();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce()); expect(auto.status()).not.toBe("unknown");
  } finally { auto.stop(); db.close(); }
});

it("pauses without an unhandled rejection if scope validation fails", async () => {
  const { db, grantId, now } = fixture();
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => { throw Error("locked"); }, draft: async () => "reply", send: async () => "sent", now: () => now });
  try { auto.kick(); await vi.waitFor(() => expect(auto.status()).toBe("paused")); } finally { auto.stop(); db.close(); }
});

it("serializes authorized messages and removes a queue item only after a confirmed send", async () => {
  const { db, grantId, now } = fixture(), draft = vi.fn(async (text: string) => `reply ${text}`), send = vi.fn(async (_source: string, _text: string) => "sent");
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => now });
  try {
    expect(auto.enqueue("41")).toBe(true); expect(auto.enqueue("41")).toBe(true); expect(auto.enqueue("42")).toBe(true);
    auto.kick(); auto.kick(); await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls.map(call => call[0])).toEqual(["41", "42"]);
    expect(db.prepare("SELECT count(*) AS n FROM zalo_personal_auto_queue").get()?.n).toBe(0);
  } finally { auto.stop(); db.close(); }
});

it("holds the queue on an unknown send and does not retry", async () => {
  const { db, grantId, now } = fixture(), draft = vi.fn(async () => "reply"), send = vi.fn(async () => "unknown");
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => now });
  try {
    auto.enqueue("41"); auto.enqueue("42"); auto.kick();
    await vi.waitFor(() => expect(auto.status()).toBe("unknown")); auto.kick(); await Promise.resolve();
    expect(send).toHaveBeenCalledOnce(); expect(db.prepare("SELECT count(*) AS n FROM zalo_personal_auto_queue").get()?.n).toBe(2);
  } finally { auto.stop(); db.close(); }
});

it("does not send if permission is removed while the model is drafting", async () => {
  const { db, grantId, now } = fixture(); let finish!: (text: string) => void;
  const draft = vi.fn(async () => new Promise<string>(resolve => { finish = resolve; })), send = vi.fn(async () => "sent");
  const auto = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => now });
  try {
    auto.enqueue("41"); auto.kick(); await vi.waitFor(() => expect(draft).toHaveBeenCalledOnce());
    auto.stop(); finish("reply"); await Promise.resolve(); await Promise.resolve(); expect(send).not.toHaveBeenCalled();
  } finally { auto.stop(); db.close(); }
});

it("recognizes an uncertain receipt before drafting after a restart", async () => {
  const { db, grantId, now } = fixture(), draft = vi.fn(async () => "reply"), send = vi.fn(async () => "sent");
  const first = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => now });
  first.enqueue("42"); first.stop();
  db.prepare("INSERT INTO zalo_personal_send_receipts VALUES(?,?,?,'unknown',?)").run("123", grantId, "41", now);
  const resumed = createZaloPersonalAuto({ db, accountId: "123", grantId, allowed: () => true, draft, send, now: () => now });
  try {
    resumed.kick(); await vi.waitFor(() => expect(resumed.status()).toBe("unknown"));
    expect(draft).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
  } finally { resumed.stop(); db.close(); }
});

it("connects a permitted listener to a local draft and sends only once", async () => {
  const { EventEmitter } = await import("node:events");
  const { createZaloPersonalRuntime } = await import("./zalo-personal-runtime.ts");
  const { db, grantId, now } = fixture(), listener = Object.assign(new EventEmitter(), { start: () => listener.emit("connected"), stop() {} });
  const sendMessage = vi.fn(async () => ({ message: { msgId: 99 } }));
  const client = (() => ({ login: async () => ({ getOwnId: () => "123", listener, sendMessage }) })) as unknown as Parameters<typeof createZaloPersonalRuntime>[0]["client"];
  const credentials = { request: async () => ({ credential: "{}" }) } as unknown as import("./zalo-personal-desktop-credentials.ts").ZaloPersonalDesktopCredentials;
  const createDraft = (() => async (text: string) => `reply ${text}`) as typeof import("./zalo-owner-local-text.ts").createZaloOwnerDraft;
  const runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: () => db, acquireLease: () => () => {},
    client, now: () => now, autoConfig: () => "fixture-model", createDraft });
  try {
    await runtime.start("123", grantId, true);
    const message = { type: 0, threadId: "321", isSelf: false, data: { uidFrom: "321", idTo: "123", msgType: "webchat", msgId: "43", ts: String(now), content: "question" } };
    listener.emit("message", { ...message, threadId: "999" });
    listener.emit("message", message); listener.emit("message", message);
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith("reply question", "321", 0);
    await vi.waitFor(() => expect(runtime.autoStatus("123")).toBe("idle"));
  } finally { runtime.shutdown(); }
});

it("waits for a manual send to settle before automatically replying to another message", async () => {
  const { EventEmitter } = await import("node:events");
  const { createZaloPersonalRuntime } = await import("./zalo-personal-runtime.ts");
  const { db, grantId, now } = fixture(), listener = Object.assign(new EventEmitter(), { start: () => listener.emit("connected"), stop() {} });
  let finish!: (value: unknown) => void;
  const sendMessage = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({ msgId: "99" });
  const client = (() => ({ login: async () => ({ getOwnId: () => "123", listener, sendMessage }) })) as unknown as Parameters<typeof createZaloPersonalRuntime>[0]["client"];
  const credentials = { request: async () => ({ credential: "{}" }) } as unknown as import("./zalo-personal-desktop-credentials.ts").ZaloPersonalDesktopCredentials;
  const createDraft = (() => async () => "automatic reply") as typeof import("./zalo-owner-local-text.ts").createZaloOwnerDraft;
  const runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: () => db, acquireLease: () => () => {}, client, now: () => now, autoConfig: () => "fixture-model", createDraft });
  try {
    await runtime.start("123", grantId, true);
    listener.emit("message", { type: 0, threadId: "321", isSelf: false, data: { uidFrom: "321", idTo: "123", msgType: "webchat", msgId: "43", ts: String(now), content: "question" } });
    const manual = runtime.send("123", grantId, "41", "manual reply");
    await Promise.resolve(); expect(runtime.autoStatus("123")).not.toBe("unknown"); expect(sendMessage).toHaveBeenCalledOnce();
    finish({ msgId: "98" }); expect(await manual).toBe("sent");
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(runtime.autoStatus("123")).toBe("idle"));
  } finally { runtime.shutdown(); }
});

it("refuses automatic activation without an enabled local model", async () => {
  const { createZaloPersonalRuntime } = await import("./zalo-personal-runtime.ts");
  const { db, grantId } = fixture(), request = vi.fn();
  const credentials = { request } as unknown as import("./zalo-personal-desktop-credentials.ts").ZaloPersonalDesktopCredentials;
  const runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: () => db, acquireLease: () => () => {}, autoConfig: () => undefined });
  try {
    await expect(runtime.start("123", grantId, true)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled(); expect(runtime.autoAvailable()).toBe(false);
  } finally { runtime.shutdown(); db.close(); }
});

it("stops before a model draft can send when the owner revokes access", async () => {
  const { EventEmitter } = await import("node:events");
  const { createZaloPersonalRuntime } = await import("./zalo-personal-runtime.ts");
  const { db, grantId, now } = fixture(), listener = Object.assign(new EventEmitter(), { start: () => listener.emit("connected"), stop() {} });
  let finish!: (text: string) => void;
  const draft = vi.fn(() => new Promise<string>(resolve => { finish = resolve; })), sendMessage = vi.fn();
  const client = (() => ({ login: async () => ({ getOwnId: () => "123", listener, sendMessage }) })) as unknown as Parameters<typeof createZaloPersonalRuntime>[0]["client"];
  const credentials = { request: async () => ({ credential: "{}" }) } as unknown as import("./zalo-personal-desktop-credentials.ts").ZaloPersonalDesktopCredentials;
  const createDraft = (() => draft) as unknown as typeof import("./zalo-owner-local-text.ts").createZaloOwnerDraft;
  const runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: () => db, acquireLease: () => () => {},
    client, now: () => now, autoConfig: () => "fixture-model", createDraft });
  await runtime.start("123", grantId, true);
  listener.emit("message", { type: 0, threadId: "321", isSelf: false, data: { uidFrom: "321", idTo: "123", msgType: "webchat", msgId: "43", ts: String(now), content: "question" } });
  await vi.waitFor(() => expect(draft).toHaveBeenCalledOnce());
  const unblock = runtime.blockAccount("123"); finish("reply"); await Promise.resolve(); await Promise.resolve();
  expect(sendMessage).not.toHaveBeenCalled(); unblock(); runtime.shutdown();
});
