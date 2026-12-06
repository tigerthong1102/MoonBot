import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import type { ZaloPersonalDesktopCredentials } from "./zalo-personal-desktop-credentials.ts";
import { createZaloPersonalRuntime } from "./zalo-personal-runtime.ts";

async function fixture(sendMessage: (text: string, thread: string, type: number) => Promise<unknown>, kind: "direct" | "group" = "direct") {
  const now = Date.now(), db = new DatabaseSync(":memory:"), inbox = createZaloInbox(db, () => now);
  const scope = { adapter: "personal", accountId: "123", conversationId: "321", conversationType: kind, senderId: "321" } as const;
  const grantId = inbox.enroll({ ...scope, retentionDays: 1 });
  for (const messageId of ["41", "42"]) inbox.accept({ ...scope, messageId, timestamp: now, text: "fixture", direction: "incoming" }, grantId);
  const listener = Object.assign(new EventEmitter(), { start: () => listener.emit("connected"), stop() {} });
  const client = (() => ({ login: async () => ({ getOwnId: () => "123", listener, sendMessage }) })) as unknown as Parameters<typeof createZaloPersonalRuntime>[0]["client"];
  const credentials = { request: async () => ({ credential: "{}" }) } as unknown as ZaloPersonalDesktopCredentials;
  const runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: () => db, acquireLease: () => () => {}, client, now: () => now });
  await runtime.start("123", grantId);
  return { runtime, grantId };
}

it("sends once to the authorized conversation and will not repeat an acknowledged reply", async () => {
  const send = vi.fn(async () => ({ message: { msgId: 99 }, attachment: [] })), { runtime, grantId } = await fixture(send);
  try {
    expect(await runtime.send("123", grantId, "41", "reply")).toBe("sent");
    expect(send).toHaveBeenCalledExactlyOnceWith("reply", "321", 0);
    expect(await runtime.send("123", grantId, "41", "changed reply")).toBe("already-sent");
    expect(send).toHaveBeenCalledOnce();
  } finally { runtime.shutdown(); }
});

it("sends a group reply only to the authorized group", async () => {
  const send = vi.fn(async () => ({ message: { msgId: 99 } })), { runtime, grantId } = await fixture(send, "group");
  try {
    expect(await runtime.send("123", grantId, "41", "reply")).toBe("sent");
    expect(send).toHaveBeenCalledExactlyOnceWith("reply", "321", 1);
  } finally { runtime.shutdown(); }
});

it("holds the account after an uncertain result and does not retry any message", async () => {
  const send = vi.fn(async () => { throw Error("network"); }), { runtime, grantId } = await fixture(send);
  try {
    expect(await runtime.send("123", grantId, "41", "reply")).toBe("unknown");
    expect(await runtime.send("123", grantId, "41", "reply")).toBe("unknown");
    expect(await runtime.send("123", grantId, "42", "another")).toBe("held");
    expect(send).toHaveBeenCalledOnce();
  } finally { runtime.shutdown(); }
});

it("defers stopping and blocks revocation until an in-flight send has settled", async () => {
  let complete!: (result: unknown) => void;
  const send = vi.fn(() => new Promise(resolve => { complete = resolve; })), { runtime, grantId } = await fixture(send);
  const pending = runtime.send("123", grantId, "41", "reply");
  expect(runtime.status("123")).toBe("sending"); expect(runtime.stop("123")).toBe(false);
  expect(runtime.status("123")).toBe("stopping"); expect(() => runtime.blockAccount("123")).toThrow();
  complete({ msgId: "99" }); expect(await pending).toBe("sent"); expect(runtime.status("123")).toBe("stopped");
});

it("retains an uncertain receipt after restart", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-personal-send-")), file = join(home, "inbox.sqlite"), now = Date.now();
  const db = new DatabaseSync(file), inbox = createZaloInbox(db, () => now);
  const scope = { adapter: "personal", accountId: "123", conversationId: "321", conversationType: "direct", senderId: "321" } as const;
  const grantId = inbox.enroll({ ...scope, retentionDays: 1 });
  inbox.accept({ ...scope, messageId: "41", timestamp: now, text: "fixture", direction: "incoming" }, grantId); db.close();
  const send = vi.fn(async () => { throw Error("network"); });
  const credentials = { request: async () => ({ credential: "{}" }) } as unknown as ZaloPersonalDesktopCredentials;
  const client = (() => {
    const listener = Object.assign(new EventEmitter(), { start: () => listener.emit("connected"), stop() {} });
    return { login: async () => ({ getOwnId: () => "123", listener, sendMessage: send }) };
  }) as unknown as Parameters<typeof createZaloPersonalRuntime>[0]["client"];
  const make = () => createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: () => new DatabaseSync(file), acquireLease: () => () => {}, client, now: () => now });
  const first = make(), second = make();
  try {
    await first.start("123", grantId); expect(await first.send("123", grantId, "41", "reply")).toBe("unknown"); first.shutdown();
    expect(first.sendHeld("123")).toBe(true); expect(second.sendHeld("123")).toBe(true);
    await second.start("123", grantId); expect(second.sendHeld("123")).toBe(true); expect(await second.send("123", grantId, "41", "reply")).toBe("unknown");
    expect(send).toHaveBeenCalledOnce();
  } finally { first.shutdown(); second.shutdown(); rmSync(home, { recursive: true, force: true }); }
});
