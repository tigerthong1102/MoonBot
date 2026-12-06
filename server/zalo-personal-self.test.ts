import { EventEmitter } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import type { ZaloPersonalDesktopCredentials } from "./zalo-personal-desktop-credentials.ts";
import { createZaloPersonalRuntime } from "./zalo-personal-runtime.ts";

function setup(cloud = "456", automatic = false, answer = "fixture answer") {
  const now = 1800000000000, db = new DatabaseSync(":memory:"), inbox = createZaloInbox(db, () => now);
  const grant = inbox.enroll({ adapter: "personal", accountId: "123", conversationId: "456", conversationType: "direct", senderId: "123", retentionDays: 1 });
  const listener = Object.assign(new EventEmitter(), { start: () => listener.emit("connected"), stop() {} });
  const sendMessage = vi.fn(async (_text: string, _threadId: string, _type: number) => ({ message: { msgId: "99" } }));
  const client = vi.fn(() => ({ login: async () => ({ getOwnId: () => "123", getContext: () => ({ loginInfo: { send2me_id: cloud } }), listener, sendMessage }) }));
  const credentials = { request: async () => ({ credential: "{}" }) } as unknown as ZaloPersonalDesktopCredentials;
  const runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: () => db, acquireLease: () => () => {},
    client: client as unknown as Parameters<typeof createZaloPersonalRuntime>[0]["client"], now: () => now,
    ...(automatic ? { autoConfig: () => "fixture", createDraft: (() => async () => answer) as unknown as typeof import("./zalo-owner-local-text.ts").createZaloOwnerDraft } : {}) });
  const message = { type: 0, threadId: "456", isSelf: true, data: { uidFrom: "123", idTo: "456", msgType: "webchat", msgId: "42", ts: String(now), content: "/startupbot hello" } };
  return { runtime, inbox, grant, listener, sendMessage, client, message };
}

it("accepts only explicit self commands in the provider-authenticated cloud and cannot loop on replies", async () => {
  const { runtime, inbox, grant, listener, sendMessage, client, message } = setup();
  await runtime.start("123", grant); expect(client).toHaveBeenCalledWith(true);
  expect(() => runtime.blockIdleAccount("123")).toThrow();
  expect(runtime.status("123")).toBe("listening");
  listener.emit("message", { ...message, threadId: "999" });
  listener.emit("message", { ...message, isSelf: false });
  listener.emit("message", { ...message, data: { ...message.data, content: "ordinary personal text" } });
  listener.emit("message", { ...message, data: { ...message.data, content: "/startupbot " } });
  expect(inbox.read(grant)).toHaveLength(0);
  listener.emit("message", message); listener.emit("message", message);
  expect(inbox.read(grant).map(event => event.text)).toEqual(["hello"]);
  expect(await runtime.send("123", grant, "42", "/startupbot loop")).toBe("sent");
  expect(sendMessage).toHaveBeenCalledWith("StartupBot: /startupbot loop", "456", 0);
  listener.emit("message", { ...message, data: { ...message.data, msgId: "99", content: "StartupBot: /startupbot loop" } });
  expect(inbox.read(grant)).toHaveLength(1);
  runtime.stop();
});

it("sends exactly one automatic response to an explicitly addressed self command", async () => {
  const { runtime, grant, listener, sendMessage, message } = setup("456", true);
  try {
    await runtime.start("123", grant, true);
    listener.emit("message", message); listener.emit("message", message);
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledExactlyOnceWith("StartupBot: fixture answer", "456", 0));
    listener.emit("message", { ...message, data: { ...message.data, msgId: "99", content: "StartupBot: fixture answer" } });
    await vi.waitFor(() => expect(runtime.autoStatus("123")).toBe("idle"));
    expect(sendMessage).toHaveBeenCalledOnce();
  } finally { runtime.stop(); }
});

it("fits a long automatic answer and its prefix into the provider limit", async () => {
  const { runtime, grant, listener, sendMessage, message } = setup("456", true, `${"a".repeat(1986)}😀more`);
  try {
    await runtime.start("123", grant, true);
    listener.emit("message", message);
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    const text = sendMessage.mock.calls[0][0];
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text.endsWith("…")).toBe(true);
    expect(/[\uD800-\uDBFF]…$/.test(text)).toBe(false);
  } finally { runtime.stop(); }
});

it("refuses an invented cloud ID before attaching a listener", async () => {
  const { runtime, grant, listener } = setup("777");
  await expect(runtime.start("123", grant)).rejects.toThrow();
  expect(listener.listenerCount("message")).toBe(0);
});

it("discovers only the authenticated own cloud ID without reading contacts", async () => {
  const { runtime, client } = setup();
  await expect(runtime.selfConversation("123", new AbortController().signal)).resolves.toBe("456");
  expect(client).toHaveBeenCalledWith(false);
  const invalid = setup("0");
  await expect(invalid.runtime.selfConversation("123", new AbortController().signal)).rejects.toThrow();
});
