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
  const login = { list: async () => ["123"] } as unknown as ReturnType<typeof createZaloPersonalLogin>;
  const unblock = vi.fn(), runtime = { stop: vi.fn(), status: () => "stopped", blockAccount: () => unblock } as unknown as ReturnType<typeof createZaloPersonalRuntime>;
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
    expect((await call({ action: "enroll", accountId: "123", conversationId: "321", senderId: "999", conversationType: "direct", confirmed: true })).status).toBe(400);
    const response = await call({ action: "enroll", accountId: "123", conversationId: "321", senderId: "321", conversationType: "direct", confirmed: true });
    expect(response.status).toBe(200); const { grantId } = await response.json() as { grantId: string };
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
    const read = await (await call({ action: "read", accountId: "123", grantId })).json() as { events: { text: string }[] };
    expect(read.events).toHaveLength(100); expect(read.events.at(-1)?.text).toBe("fixture");
    expect((await call({ action: "send", accountId: "123", grantId, sourceId: "42", text: "reply" })).status).toBe(400);
    const sending = { action: "send", accountId: "123", grantId, sourceId: "42", text: "reply", confirmed: true };
    expect(await (await call(sending)).json()).toEqual({ state: "sent" });
    expect(await (await call(sending)).json()).toEqual({ state: "already-sent" });
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith("reply", "321", 0);
    const holdDb = open(); holdDb.prepare("UPDATE zalo_personal_send_receipts SET state='unknown' WHERE grantId=?").run(grantId); holdDb.close();
    expect(await (await call({ action: "revoke", accountId: "123", grantId, confirmed: true })).json()).toEqual({ removed: true });
    expect(listener.stop).toHaveBeenCalledOnce(); expect(runtime.status("123")).toBe("stopped");
    const second = await (await call({ action: "enroll", accountId: "123", conversationId: "654", senderId: "654", conversationType: "direct", confirmed: true })).json() as { grantId: string };
    await call({ action: "start", accountId: "123", grantId: second.grantId });
    listener.emit("message", { type: 0, threadId: "654", isSelf: false, data: { uidFrom: "654", idTo: "123", msgType: "webchat", msgId: "43", ts: String(Date.now()), content: "fixture" } });
    expect(await (await call({ action: "send", accountId: "123", grantId: second.grantId, sourceId: "43", text: "reply", confirmed: true })).json()).toEqual({ state: "held" });
    expect(sendMessage).toHaveBeenCalledOnce();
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
