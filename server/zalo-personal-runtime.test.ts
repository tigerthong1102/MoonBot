import { EventEmitter } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import type { ZaloPersonalDesktopCredentials } from "./zalo-personal-desktop-credentials.ts";
import { createZaloPersonalRuntime } from "./zalo-personal-runtime.ts";

it("stores only authorized inbound text and deduplicates before delivery", async () => {
  const now = 1800000000000, db = new DatabaseSync(":memory:"), inbox = createZaloInbox(db, () => now);
  const grant = inbox.enroll({ adapter: "personal", accountId: "123", conversationId: "321", conversationType: "direct", senderId: "321", retentionDays: 1 });
  const listener = Object.assign(new EventEmitter(), { start: () => listener.emit("connected"), stop() {} });
  const credentials = { request: vi.fn(async () => ({ credential: "{}" })) } as unknown as ZaloPersonalDesktopCredentials;
  const runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: () => db, acquireLease: () => () => {},
    client: (() => ({ login: async () => ({ getOwnId: () => "123", listener }) })) as unknown as Parameters<typeof createZaloPersonalRuntime>[0]["client"], now: () => now });
  await runtime.start("123", grant); expect(runtime.status("123")).toBe("listening");
  const message = { type: 0, threadId: "321", isSelf: false, data: { uidFrom: "321", idTo: "123", msgType: "webchat", msgId: "42", ts: String(now), content: "fixture" } };
  listener.emit("message", { ...message, threadId: "999" });
  listener.emit("message", { ...message, isSelf: true });
  expect(inbox.read(grant)).toHaveLength(0);
  listener.emit("message", message); listener.emit("message", message);
  expect(inbox.read(grant)).toHaveLength(1);
  db.prepare(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1999)
    INSERT INTO zalo_events(grantId,adapter,accountId,conversationId,conversationType,messageId,timestamp,text,direction,expires)
    SELECT ?, 'personal', '123', '321', 'direct', 'filler-' || x, ?, 'fixture', 'incoming', ? FROM n`).run(grant, now, now + 60000);
  listener.emit("message", message); expect(runtime.status("123")).toBe("listening");
  listener.emit("message", { ...message, data: { ...message.data, msgId: "99" } });
  expect(runtime.status("123")).toBe("coverage-unknown");
  expect(() => listener.emit("message", message)).not.toThrow();
});

it("does not attach a listener after a pending restore is stopped", async () => {
  const now = 1800000000000, db = new DatabaseSync(":memory:"), inbox = createZaloInbox(db, () => now);
  const grant = inbox.enroll({ adapter: "personal", accountId: "123", conversationId: "321", conversationType: "direct", senderId: "321", retentionDays: 1 });
  let complete!: (value: { credential: string }) => void;
  const credentials = { request: () => new Promise(resolve => { complete = resolve; }) } as unknown as ZaloPersonalDesktopCredentials;
  const connect = vi.fn();
  const runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: () => db, acquireLease: () => () => {}, client: () => ({ login: connect }) });
  const starting = runtime.start("123", grant); runtime.stop("123"); complete({ credential: "{}" });
  await expect(starting).rejects.toThrow(); expect(connect).not.toHaveBeenCalled(); expect(runtime.status("123")).toBe("stopped");
});
