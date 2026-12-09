import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import { createZaloOaRuntime } from "./zalo-oa-runtime.ts";

it("invalidates in-flight reply guards after credential refresh or receiver replacement", async () => {
  const db = new DatabaseSync(":memory:"); let expiresAt = Date.now() + 60000;
  const credentials = { request: async (action: string) => action === "get" ? { credential: { value: {
    accessToken: "token", webhookSecret: "secret", expiresAt } } } : {} } as unknown as ZaloOaDesktopCredentials;
  const runtime = createZaloOaRuntime({ db, credentials, enabled: () => true,
    request: async () => Response.json({ error: 0, data: { oaid: "2", name: "fixture" } }) });
  const signal = new AbortController().signal;
  try {
    expect(await runtime.activate("1", "2", signal)).toBeDefined();
    const beforeRefresh = runtime.receiverGuard("1", "2"); expect(beforeRefresh()).toBe(true);
    expiresAt += 60000; await runtime.refreshActive("1", "2", signal, expiresAt);
    expect(beforeRefresh()).toBe(false);
    const beforeReplacement = runtime.receiverGuard("1", "2"); expect(beforeReplacement()).toBe(true);
    runtime.stopAccount("1", "2"); expect(await runtime.activate("1", "2", signal)).toBeDefined();
    expect(beforeReplacement()).toBe(false);
  } finally { runtime.shutdown(); db.close(); }
});

it("keeps an expired receiver eligible for reconciliation when a webhook arrives", async () => {
  const db = new DatabaseSync(":memory:"); let time = Date.now(), expiresAt = time + 60000;
  const credentials = { request: async (action: string) => action === "get" ? { credential: { value: {
    accessToken: "token", webhookSecret: "secret", expiresAt } } } : {} } as unknown as ZaloOaDesktopCredentials;
  const runtime = createZaloOaRuntime({ db, credentials, enabled: () => true, now: () => time,
    request: async () => Response.json({ error: 0, data: { oaid: "2", name: "fixture" } }) });
  const signal = new AbortController().signal;
  const active = await runtime.activate("1", "2", signal); expect(active).toBeDefined();
  const server = createServer((req, res) => { void runtime.door(req, res, new URL(req.url!, "http://localhost")); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    time += 61000;
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${active!.path}`, { method: "POST", headers: { "content-type": "application/json", "x-zevent-signature": `mac=${"0".repeat(64)}` }, body: "{}" });
    expect(response.status).toBe(404);
    expiresAt = time + 60000; await runtime.refreshActive("1", "2", signal, expiresAt);
    expect(runtime.status("1", "2")).toBeDefined();
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); runtime.shutdown(); db.close(); }
});

it("admits OA messages only after a verified sender is explicitly approved", async () => {
  const db = new DatabaseSync(":memory:"); let time = Date.now();
  const credentials = { request: async () => ({ credential: { appId: "1", accountId: "2", revision: "revision",
    value: { accessToken: "token", refreshToken: "refresh", appSecret: "app", webhookSecret: "hook", expiresAt: time + 60000 } } }) } as unknown as ZaloOaDesktopCredentials;
  const request: typeof fetch = async () => Response.json({ error: 0, data: { oaid: "2", name: "Fixture" } });
  const runtime = createZaloOaRuntime({ db, credentials, enabled: () => true, now: () => time, request });
  const active = await runtime.activate("1", "2", new AbortController().signal);
  expect(active).toBeDefined();
  const server = createServer((req, res) => { void runtime.door(req, res, new URL(req.url!, "http://localhost")); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${active!.path}`;
    const send = (messageId: string, secret = "hook") => {
      const raw = JSON.stringify({ app_id: "1", recipient: { id: "2" }, sender: { id: "3" }, event_name: "user_send_text",
        timestamp: String(time), message: { msg_id: messageId, text: "private fixture" } });
      const signature = "mac=" + createHash("sha256").update("1").update(raw).update(String(time)).update(secret).digest("hex");
      return fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-zevent-signature": signature }, body: raw });
    };
    expect((await send("invalid", "wrong")).status).toBe(403);
    expect(runtime.candidates("1")).toEqual([]);
    expect((await send("before")).status).toBe(200);
    expect(runtime.candidates("1")).toEqual(["3"]);
    const grant = runtime.approve("1", "2", "3", 7)!;
    expect(grant).toBeTruthy();
    expect(createZaloInbox(db, () => time).read(grant)).toEqual([]);
    time++;
    expect((await send("after")).status).toBe(200);
    expect((await send("after")).status).toBe(200);
    expect(createZaloInbox(db, () => time).read(grant)).toHaveLength(1);
    expect(runtime.read("1", "2", grant)).toHaveLength(1);
    expect(runtime.read("9", "2", grant)).toBeUndefined();
    expect(runtime.status("1", "2")?.grants).toMatchObject([{ grantId: grant, senderId: "3" }]);
    expect(runtime.remove("9", "2")).toBe(true);
    expect(createZaloInbox(db, () => time).read(grant)).toHaveLength(1);
    expect(runtime.status("1", "2")?.grants).toHaveLength(1);
    db.prepare(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1999)
      INSERT INTO zalo_events(grantId,adapter,accountId,conversationId,conversationType,messageId,timestamp,text,direction,expires)
      SELECT ?, 'oa', '2', '3', 'direct', 'filler-' || x, ?, 'fixture', 'incoming', ? FROM n`).run(grant, time, time + 60000);
    expect((await send("after")).status).toBe(200); // A duplicate remains acknowledged at the limit.
    expect((await send("over-quota")).status).toBe(503); // Never acknowledge a message we could not store.
    expect(db.prepare("SELECT count(*) AS count FROM zalo_events").get()).toMatchObject({ count: 2000 });
    expect(runtime.remove("1", "2")).toBe(true);
    expect(createZaloInbox(db, () => time).read(grant)).toEqual([]);
    expect((await send("revoked")).status).toBe(404);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); db.close(); }
});

it("cannot start a receiver after it has been stopped while credential loading is pending", async () => {
  const db = new DatabaseSync(":memory:"); let release!: (value: unknown) => void;
  try {
    const credentials = { request: () => new Promise(resolve => { release = resolve; }) } as unknown as ZaloOaDesktopCredentials;
    const runtime = createZaloOaRuntime({ db, credentials, enabled: () => true, now: () => 1800000000000 });
    const starting = runtime.activate("1", "2", new AbortController().signal);
    runtime.stop("1");
    release({ credential: { appId: "1", accountId: "2", revision: "revision",
      value: { accessToken: "token", refreshToken: "refresh", appSecret: "app", webhookSecret: "hook", expiresAt: 1800000060000 } } });
    expect(await starting).toBeUndefined();
  } finally { db.close(); }
});

it("applies an atomic OA message quota while still accepting duplicates", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const time = 1800000000000, inbox = createZaloInbox(db, () => time);
    const grant = inbox.enroll({ adapter: "oa", accountId: "2", conversationId: "3", conversationType: "direct", senderId: "3", retentionDays: 7 });
    const event = { adapter: "oa" as const, accountId: "2", conversationId: "3", conversationType: "direct" as const,
      senderId: "3", messageId: "1", timestamp: time, direction: "incoming" as const, text: "hello" };
    const quota = { perGrant: 1, total: 2, bytes: 10, grantBytes: 10 };
    expect(inbox.accept(event, grant, undefined, undefined, false, quota)).toBe("persisted");
    expect(inbox.accept(event, grant, undefined, undefined, false, quota)).toBe("duplicate");
    expect(inbox.accept({ ...event, messageId: "2" }, grant, undefined, undefined, false, quota)).toBe("quota");
    expect(inbox.read(grant)).toHaveLength(1);
    const other = inbox.enroll({ adapter: "oa", accountId: "2", conversationId: "4", conversationType: "direct", senderId: "4", retentionDays: 7 });
    const second = { ...event, conversationId: "4", senderId: "4", messageId: "3" };
    expect(inbox.accept(second, other, undefined, undefined, false, { perGrant: 2, total: 1, bytes: 20, grantBytes: 20 })).toBe("quota");
    expect(inbox.accept(second, other, undefined, undefined, false, { perGrant: 2, total: 2, bytes: 9, grantBytes: 20 })).toBe("quota");
    expect(inbox.accept({ ...event, messageId: "4" }, grant, undefined, undefined, false, { perGrant: 2, total: 2, bytes: 20, grantBytes: 9 })).toBe("quota");
    expect(inbox.accept(second, other, undefined, undefined, false, { perGrant: 2, total: 2, bytes: 20, grantBytes: 9 })).toBe("persisted");
    expect(inbox.read(other)).toHaveLength(1);
  } finally { db.close(); }
});

it("updates an active receiver after token rotation without starting a paused one", async () => {
  const db = new DatabaseSync(":memory:"); let time = 1800000000000, expiresAt = time + 1000;
  const credentials = { request: async (action: string) => action === "get" ? { credential: { value: {
    accessToken: "token", webhookSecret: "secret", expiresAt } } } : {} } as unknown as ZaloOaDesktopCredentials;
  const request: typeof fetch = async () => Response.json({ error: 0, data: { oaid: "2", name: "fixture" } });
  const runtime = createZaloOaRuntime({ db, credentials, enabled: () => true, now: () => time, request });
  try {
    expect(await runtime.activate("1", "2", new AbortController().signal)).toBeDefined();
    expiresAt = time + 60000;
    await runtime.refreshActive("1", "2", new AbortController().signal);
    time += 2000; expect(runtime.status("1", "2")).toBeDefined();
    runtime.stop("1");
    await runtime.refreshActive("1", "2", new AbortController().signal);
    expect(runtime.status("1", "2")).toBeUndefined();
  } finally { db.close(); }
});

it("does not revive a receiver stopped during credential refresh", async () => {
  const db = new DatabaseSync(":memory:"); let block = false, release!: (value: unknown) => void, began!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; });
  const credentials = { request: async (action: string) => {
    if (action !== "get") return {};
    if (block) return await new Promise(resolve => { release = resolve; began(); });
    return { credential: { value: { accessToken: "token", webhookSecret: "secret", expiresAt: Date.now() + 60000 } } };
  } } as unknown as ZaloOaDesktopCredentials;
  const request: typeof fetch = async () => Response.json({ error: 0, data: { oaid: "2", name: "fixture" } });
  const runtime = createZaloOaRuntime({ db, credentials, enabled: () => true, request });
  try {
    expect(await runtime.activate("1", "2", new AbortController().signal)).toBeDefined();
    block = true; const pending = runtime.refreshActive("1", "2", new AbortController().signal); await started;
    runtime.stop("1"); release({ credential: { value: { accessToken: "token", webhookSecret: "secret", expiresAt: Date.now() + 60000 } } });
    await pending; expect(runtime.status("1", "2")).toBeUndefined();
  } finally { db.close(); }
});

it("reconciles a rotation that finishes while receiver activation is pending", async () => {
  const db = new DatabaseSync(":memory:"); let now = 1800000000000;
  let expiresAt = now + 1000, release!: (value: unknown) => void, began!: () => void, first = true;
  const started = new Promise<void>(resolve => { began = resolve; });
  const credentials = { request: async (action: string) => {
    if (action !== "get") return {};
    const value = { credential: { value: { accessToken: "token", webhookSecret: "secret", expiresAt } } };
    if (first) { first = false; return await new Promise(resolve => { release = resolve; began(); }); }
    return value;
  } } as unknown as ZaloOaDesktopCredentials;
  const request: typeof fetch = async () => Response.json({ error: 0, data: { oaid: "2", name: "fixture" } });
  const runtime = createZaloOaRuntime({ db, credentials, enabled: () => true, now: () => now, request });
  try {
    const starting = runtime.activate("1", "2", new AbortController().signal); await started;
    expiresAt = now + 60000;
    const refreshing = runtime.refreshActive("1", "2", new AbortController().signal);
    release({ credential: { value: { accessToken: "old", webhookSecret: "secret", expiresAt: now + 1000 } } });
    expect(await starting).toBeDefined(); await refreshing;
    now += 2000; expect(runtime.status("1", "2")).toBeDefined();
  } finally { db.close(); }
});
