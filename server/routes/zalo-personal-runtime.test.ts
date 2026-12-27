import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { createZaloPersonalLogin } from "../zalo-personal-login.ts";
import type { createZaloPersonalRuntime } from "../zalo-personal-runtime.ts";
import { createZaloPersonalRuntimeRoutes } from "./zalo-personal-runtime.ts";

it("requires an owner-authorized account and restricts each scope to its account", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-personal-route-"));
  let accounts = ["123"];
  const login = { list: async () => accounts } as unknown as ReturnType<typeof createZaloPersonalLogin>;
  const unblock = vi.fn(), start = vi.fn(async () => true), directory = vi.fn(async () => ({ friends: [{ id: "321", name: "Fixture" }], hasMore: false }));
  const selfConversation = vi.fn(async () => "456"), unblockIdle = vi.fn();
  const runtime = { stop: vi.fn(), status: () => "stopped", start, directory, selfConversation, autoStatus: () => "idle", autoAvailable: () => true, sendHeld: () => false,
    blockAccount: () => unblock, blockIdleAccount: () => unblockIdle } as unknown as ReturnType<typeof createZaloPersonalRuntime>;
  let auth: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  const open = () => new DatabaseSync(join(home, "inbox.sqlite"));
  const route = createZaloPersonalRuntimeRoutes(true, () => true, runtime, login, open, () => () => {});
  const server = createServer(async (req, res) => { const url = new URL(req.url!, "http://localhost");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json }); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error();
  const call = (body: object) => fetch(`http://127.0.0.1:${address.port}/api/zalo-personal/runtime`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    auth = { ...auth, trust: "service" }; expect((await call({ action: "list", accountId: "123" })).status).toBe(403);
    auth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
    expect((await call({ action: "self-enroll", accountId: "123" })).status).toBe(400);
    expect((await call({ action: "self-enroll", accountId: "999", confirmed: true })).status).toBe(409);
    expect(selfConversation).not.toHaveBeenCalled();
    const self = await (await call({ action: "self-enroll", accountId: "123", confirmed: true })).json() as { grantId: string; conversationId: string };
    expect(self.conversationId).toBe("456");
    expect(await (await call({ action: "self-enroll", accountId: "123", confirmed: true })).json()).toEqual(self);
    expect(unblockIdle).toHaveBeenCalledTimes(2);
    selfConversation.mockImplementationOnce(async () => { accounts = []; return "456"; });
    const removedDuringEnrollment = await call({ action: "self-enroll", accountId: "123", confirmed: true });
    expect(removedDuringEnrollment.status).toBe(409);
    expect(await removedDuringEnrollment.json()).toEqual({ error: "account-unavailable" });
    accounts = ["123"];
    expect((await call({ action: "directory", accountId: "123", page: 1 })).status).toBe(400);
    expect(await (await call({ action: "directory", accountId: "123", page: 1, confirmed: true })).json()).toEqual({ friends: [{ id: "321", name: "Fixture" }], hasMore: false });
    expect(directory).toHaveBeenCalledOnce();
    expect((await call({ action: "enroll", accountId: "123", conversationId: "321", senderId: "999", conversationType: "direct", confirmed: true })).status).toBe(400);
    const response = await call({ action: "enroll", accountId: "123", conversationId: "321", senderId: "321", conversationType: "direct", confirmed: true });
    expect(response.status).toBe(200); const { grantId } = await response.json() as { grantId: string };
    expect((await call({ action: "start", accountId: "123", grantId, automatic: true })).status).toBe(400);
    expect((await call({ action: "start", accountId: "123", grantId, automatic: true, autoConfirmed: true })).status).toBe(200);
    expect(start).toHaveBeenCalledExactlyOnceWith("123", grantId, true, expect.any(AbortSignal));
    expect((await call({ action: "read", accountId: "999", grantId })).status).toBe(409);
    expect(await (await call({ action: "read", accountId: "123", grantId })).json()).toEqual({ events: [] });
    expect(await (await call({ action: "revoke", accountId: "123", grantId, confirmed: true })).json()).toEqual({ removed: true });
    expect(unblock).toHaveBeenCalledOnce();
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("connects scoped messages through the owner route and stops on revocation", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-personal-flow-"));
  const { EventEmitter } = await import("node:events");
  const { createZaloPersonalRuntime } = await import("../zalo-personal-runtime.ts");
  const { acquireZaloPersonalLease } = await import("../zalo-personal-lease.ts");
  const listener = Object.assign(new EventEmitter(), { start: () => listener.emit("connected"), stop: vi.fn() });
  const credentials = { request: async () => ({ credential: "{}" }) } as unknown as import("../zalo-personal-desktop-credentials.ts").ZaloPersonalDesktopCredentials;
  const open = () => new DatabaseSync(join(home, "inbox.sqlite"));
  const lease = (accountId: string) => acquireZaloPersonalLease(home, accountId);
  const sendMessage = vi.fn(async () => ({ message: { msgId: 99 } }));
  const client = (() => ({ login: async () => ({ getOwnId: () => "123", listener, sendMessage }) })) as unknown as Parameters<typeof createZaloPersonalRuntime>[0]["client"];
  const runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: open, acquireLease: lease, client });
  const login = { list: async () => ["123"] } as unknown as ReturnType<typeof createZaloPersonalLogin>;
  const route = createZaloPersonalRuntimeRoutes(true, () => true, runtime, login, open, lease);
  const auth: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  const server = createServer(async (req, res) => { const url = new URL(req.url!, "http://localhost");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json }); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error();
  const call = (body: object) => fetch(`http://127.0.0.1:${address.port}/api/zalo-personal/runtime`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    const enrolled = await (await call({ action: "enroll", accountId: "123", conversationId: "321", senderId: "321", conversationType: "direct", confirmed: true })).json() as { grantId: string };
    const { grantId } = enrolled;
    expect(await (await call({ action: "start", accountId: "123", grantId })).json()).toEqual({ state: "listening" });
    const fixtureDb = open();
    fixtureDb.prepare(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<100)
      INSERT INTO zalo_events(grantId,adapter,accountId,conversationId,conversationType,messageId,timestamp,text,direction,expires)
      SELECT ?, 'personal', '123', '321', 'direct', 'filler-' || x, 1, 'older', 'incoming', ? FROM n`).run(grantId, Date.now() + 60000); fixtureDb.close();
    listener.emit("message", { type: 0, threadId: "321", isSelf: false, data: { uidFrom: "321", idTo: "123", msgType: "webchat", msgId: "42", ts: String(Date.now()), content: "fixture" } });
    const markerDb = open();
    markerDb.exec(`CREATE TABLE zalo_personal_oversized(grantId TEXT NOT NULL, sourceId TEXT NOT NULL, PRIMARY KEY(grantId,sourceId));
      CREATE TABLE zalo_personal_send_receipts(accountId TEXT NOT NULL, grantId TEXT NOT NULL REFERENCES zalo_grants ON DELETE CASCADE, sourceId TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(accountId,grantId,sourceId));`);
    markerDb.prepare("INSERT INTO zalo_personal_oversized VALUES(?,?)").run(grantId, "filler-1");
    markerDb.prepare("INSERT INTO zalo_personal_oversized VALUES(?,?)").run(grantId, "42"); markerDb.close();
    const read = await (await call({ action: "read", accountId: "123", grantId })).json() as { events: { text: string; needsManualReply: boolean }[] };
    expect(read.events.some(row => row.text === "older")).toBe(true);
    expect(read.events.find(row => row.text === "fixture")?.needsManualReply).toBe(true);
    expect((await call({ action: "send", accountId: "123", grantId, sourceId: "42", text: "reply" })).status).toBe(400);
    const sending = { action: "send", accountId: "123", grantId, sourceId: "42", text: "reply", confirmed: true };
    expect(await (await call(sending)).json()).toEqual({ state: "sent" });
    expect(await (await call(sending)).json()).toEqual({ state: "already-sent" });
    expect((await (await call({ action: "read", accountId: "123", grantId })).json() as { events: { text: string; needsManualReply: boolean }[] }).events.find(row => row.text === "fixture")?.needsManualReply).toBe(false);
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith("reply", "321", 0);
    const holdDb = open(); holdDb.prepare("UPDATE zalo_personal_send_receipts SET state='unknown' WHERE grantId=?").run(grantId); holdDb.close();
    expect(await (await call({ action: "revoke", accountId: "123", grantId, confirmed: true })).json()).toEqual({ removed: true, sendHeld: true });
    expect(listener.stop).toHaveBeenCalledOnce(); expect(runtime.status("123")).toBe("stopped");
    const second = await (await call({ action: "enroll", accountId: "123", conversationId: "654", senderId: "654", conversationType: "direct", confirmed: true })).json() as { grantId: string };
    await call({ action: "start", accountId: "123", grantId: second.grantId });
    expect((await (await call({ action: "status", accountId: "123" })).json() as { sendHeld: boolean }).sendHeld).toBe(true);
    listener.emit("message", { type: 0, threadId: "654", isSelf: false, data: { uidFrom: "654", idTo: "123", msgType: "webchat", msgId: "43", ts: String(Date.now()), content: "fixture" } });
    expect(await (await call({ action: "send", accountId: "123", grantId: second.grantId, sourceId: "43", text: "reply", confirmed: true })).json()).toEqual({ state: "held" });
    expect(sendMessage).toHaveBeenCalledOnce();
  } finally { runtime.stop(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("keeps receiving and exposes a manual reply when the automatic queue is full", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-personal-overflow-"));
  const { EventEmitter } = await import("node:events");
  const { createZaloPersonalRuntime } = await import("../zalo-personal-runtime.ts");
  const { acquireZaloPersonalLease } = await import("../zalo-personal-lease.ts");
  const { createZaloInbox } = await import("../zalo-inbox.ts");
  const listener = Object.assign(new EventEmitter(), { start: () => listener.emit("connected"), stop() {} });
  const credentials = { request: async () => ({ credential: "{}" }) } as unknown as import("../zalo-personal-desktop-credentials.ts").ZaloPersonalDesktopCredentials;
  const open = () => new DatabaseSync(join(home, "inbox.sqlite")), lease = (id: string) => acquireZaloPersonalLease(home, id);
  const client = (() => ({ login: async () => ({ getOwnId: () => "123", listener }) })) as unknown as Parameters<typeof createZaloPersonalRuntime>[0]["client"];
  const runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: open, acquireLease: lease, client,
    autoConfig: () => "fixture-model", createDraft: (() => async () => "reply") as typeof import("../zalo-owner-local-text.ts").createZaloOwnerDraft });
  const login = { list: async () => ["123"] } as unknown as ReturnType<typeof createZaloPersonalLogin>;
  const route = createZaloPersonalRuntimeRoutes(true, () => true, runtime, login, open, lease);
  const auth: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  const server = createServer(async (req, res) => { const url = new URL(req.url!, "http://localhost");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json }); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error();
  try {
    const db = open(); const grantId = createZaloInbox(db).enroll({ adapter: "personal", accountId: "123", conversationId: "321", senderId: "321", conversationType: "direct", retentionDays: 1 }); db.close();
    await runtime.start("123", grantId, true);
    const full = open();
    try {
      const result = full.prepare(`WITH RECURSIVE slots(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM slots WHERE n<999)
        INSERT INTO zalo_personal_auto_queue SELECT ?, 'fixture-' || n FROM slots`).run(grantId);
      expect(result.changes).toBe(1000);
    } finally { full.close(); }
    listener.emit("message", { type: 0, threadId: "321", isSelf: false, data: { uidFrom: "321", idTo: "123", msgType: "webchat", msgId: "42", ts: String(Date.now()), content: "new fixture" } });
    expect(runtime.status("123")).toBe("listening");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/zalo-personal/runtime`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "read", accountId: "123", grantId }) });
    const data = await response.json() as { events: { text: string; needsManualReply: boolean }[] };
    expect(data.events.find(row => row.text === "new fixture")?.needsManualReply).toBe(true);
    expect(runtime.oversizedCount("123")).toBe(0); expect(runtime.manualCount("123")).toBe(1);
  } finally { runtime.stop(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});
it.skipIf(process.platform === "win32")("does not enroll a scope while account removal owns the lease or after credentials disappear", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-enroll-removal-"));
  const { acquireZaloPersonalLease } = await import("../zalo-personal-lease.ts");
  const lease = (accountId: string) => acquireZaloPersonalLease(home, accountId);
  let listed = true, calls = 0;
  const login = { list: async () => listed || ++calls === 1 ? ["123"] : [] } as unknown as ReturnType<typeof createZaloPersonalLogin>;
  const runtime = {} as ReturnType<typeof createZaloPersonalRuntime>;
  const open = () => new DatabaseSync(join(home, "inbox.sqlite"));
  const route = createZaloPersonalRuntimeRoutes(true, () => true, runtime, login, open, lease);
  const auth: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  const server = createServer(async (req, res) => { const url = new URL(req.url!, "http://localhost");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json }); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error();
  const call = () => fetch(`http://127.0.0.1:${address.port}/api/zalo-personal/runtime`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "enroll", accountId: "123", conversationId: "321", senderId: "321", conversationType: "direct", confirmed: true }) });
  try {
    const release = lease("123");
    expect((await call()).status).toBe(503);
    listed = false; release();
    expect((await call()).status).toBe(409);
    const db = open();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='zalo_grants'").get()).toBeUndefined(); db.close();
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});
