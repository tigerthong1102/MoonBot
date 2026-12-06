import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createZaloInbox } from "../zalo-inbox.ts";
import { createZaloOwnerDiscovery } from "../zalo-owner-discovery.ts";
import { runZaloOwnerPoll } from "../zalo-owner-poll-runner.ts";
import { openZaloPrivateDatabase } from "../zalo-private-database.ts";
import { createZaloOwnerRuntimeRoutes } from "./zalo-owner-runtime.ts";
import { ZaloDesktopCredentials } from "../zalo-desktop-credentials.ts";

afterEach(() => vi.unstubAllEnvs());

it.skipIf(process.platform === "win32")("does not launch a pending saved-credential start after stop or grant revocation", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OWNER_LOCAL_MODEL", "model");
  const home = mkdtempSync(join(tmpdir(), "zalo-pending-start-"));
  const db = openZaloPrivateDatabase(home, "inbox.sqlite", true);
  const grantId = createZaloInbox(db).enroll({ adapter: "official", accountId: "bot", senderId: "owner", conversationId: "chat", conversationType: "direct", retentionDays: 1 });
  db.close();
  let releaseCredential: (() => void) | undefined;
  let credentials: ZaloDesktopCredentials;
  credentials = new ZaloDesktopCredentials(message => {
    releaseCredential = () => credentials.receive({ type: "openmausbot:zalo-credential-result", requestId: message.requestId, ok: true, token: "1:private-token" });
    return true;
  });
  const run = vi.fn(async () => "disabled" as const);
  const route = createZaloOwnerRuntimeRoutes(true, createZaloOwnerDiscovery({ allowed: () => true }), () => home, () => true, run, credentials);
  const auth: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  const app = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json });
  });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const address = app.address(); if (!address || typeof address === "string") throw Error();
  const call = (body: object) => fetch(`http://127.0.0.1:${address.port}/api/zalo-official/owner-runtime`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    for (const cancel of [async () => { expect(await (await call({ action: "stop", accountId: "bot" })).json()).toEqual({ state: "stopped" }); },
      async () => { const release = route.blockGrant("bot", grantId); release(); }]) {
      releaseCredential = undefined;
      const starting = call({ action: "start", accountId: "bot", grantId, consent: true });
      await vi.waitFor(() => expect(releaseCredential).toBeDefined());
      await cancel();
      releaseCredential!();
      expect(await (await starting).json()).toEqual({ state: "unavailable" });
      expect(run).not.toHaveBeenCalled();
    }
    releaseCredential = undefined;
    const fresh = call({ action: "start", accountId: "bot", grantId, consent: true });
    await vi.waitFor(() => expect(releaseCredential).toBeDefined());
    releaseCredential!();
    expect(await (await fresh).json()).toEqual({ state: "running" });
    expect(run).toHaveBeenCalledOnce();
  } finally { await new Promise<void>(resolve => app.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("starts only for the verified owner and stops on session revocation", async () => {
  for (const [key, value] of Object.entries({ STARTUPBOT_ZALO_OFFICIAL_PILOT: "1", STARTUPBOT_ZALO_OWNER_LOCAL_MODEL: "model" })) vi.stubEnv(key, value);
  const home = mkdtempSync(join(tmpdir(), "zalo-runtime-route-"));
  const db = openZaloPrivateDatabase(home, "inbox.sqlite", true);
  const grantId = createZaloInbox(db).enroll({ adapter: "official", accountId: "bot", senderId: "owner", conversationId: "chat", conversationType: "direct", retentionDays: 1 });
  db.close();
  const request: typeof fetch = async input => {
    const path = new URL(String(input)).pathname;
    if (path === "/agent/request-login") return Response.json({ loginUrl: "https://zalo.me/s/fixture", zbsk: "private-session" });
    if (path === "/agent/get-login-status") return Response.json({ isLogin: true, botToken: "1:private-token", botId: "bot" });
    if (path.endsWith("/getMe")) return Response.json({ ok: true, result: { id: "bot" } });
    throw Error("unexpected request");
  };
  const discovery = createZaloOwnerDiscovery({ allowed: () => true, request });
  const session = await discovery.begin(new AbortController().signal);
  if (session.state !== "pending") throw Error("session");
  await discovery.check(session.id, new AbortController().signal);
  discovery.approve(session.id, "bot");
  let runs = 0, observedAbort = false, polls = 0;
  const delivered: string[] = [];
  const run: typeof import("../zalo-owner-poll-runner.ts").runZaloOwnerPoll = async options => {
    runs++; expect(options.token).toBe("1:private-token"); expect(options.allowed()).toBe(true);
    options.signal.addEventListener("abort", () => { observedAbort = true; }, { once: true });
    const zaloRequest: typeof fetch = async (input, init) => {
      const method = new URL(String(input)).pathname.split("/").pop();
      if (method === "getMe") return Response.json({ ok: true, result: { id: "bot" } });
      if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "" } });
      if (method === "getUpdates") {
        if (polls++) return await new Promise<Response>((_resolve, reject) => {
          if (init?.signal?.aborted) reject(Error("aborted"));
          else init?.signal?.addEventListener("abort", () => reject(Error("aborted")), { once: true });
        });
        return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
          message_id: "message-one", date: Date.now(), from: { id: "owner", is_bot: false }, chat: { id: "chat", chat_type: "PRIVATE" }, text: "Xin chào" } } });
      }
      if (method === "sendMessage") {
        const body = JSON.parse(String(init?.body)) as { chat_id: string; text: string };
        expect(body.chat_id).toBe("chat"); delivered.push(body.text);
        return Response.json({ ok: true, result: { message_id: "reply-one" } });
      }
      throw Error("unexpected provider request");
    };
    const localRequest: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { prompt: string };
      return body.prompt.startsWith("synthetic ") ? Response.json({ error: "request exceeds context" }, { status: 400 }) :
        Response.json({ response: "Chào bạn", done: true, done_reason: "stop" });
    };
    return await runZaloOwnerPoll({ ...options, zaloRequest, localRequest,
      startLocalServer: async () => ({ url: "http://127.0.0.1:1234/api/generate", async close() {} }) });
  };
  let credentials: ZaloDesktopCredentials;
  credentials = new ZaloDesktopCredentials(message => {
    queueMicrotask(() => credentials.receive({ type: "openmausbot:zalo-credential-result", requestId: message.requestId, ok: true,
      ...(message.action === "get" && message.accountId === "bot" && message.grantId === grantId ? { token: "1:private-token" } : {}) }));
    return true;
  });
  const route = createZaloOwnerRuntimeRoutes(true, discovery, () => home, () => true, run, credentials);
  const owner: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  let auth: RequestAuth = { ...owner, trust: "service" };
  const app = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json });
  });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const address = app.address(); if (!address || typeof address === "string") throw Error();
  const call = (body: object) => fetch(`http://127.0.0.1:${address.port}/api/zalo-official/owner-runtime`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const start = { action: "start", accountId: "bot", connectionId: session.id, grantId, consent: true };
  try {
    expect((await call(start)).status).toBe(403);
    auth = owner;
    expect((await call({ ...start, consent: false })).status).toBe(400);
    expect((await call({ ...start, accountId: "other" })).status).toBe(409);
    const started = await call(start);
    expect(await started.json()).toEqual({ state: "running" });
    expect(started.headers.get("cache-control")).toBe("no-store");
    expect(runs).toBe(1);
    expect((await call(start)).status).toBe(409);
    expect(await (await call({ action: "status", accountId: "bot" })).json()).toEqual({ state: "running" });
    await vi.waitFor(() => expect(delivered).toEqual(["Chào bạn"]), { timeout: 8000 });
    const readback = openZaloPrivateDatabase(home, "inbox.sqlite");
    try { expect(createZaloInbox(readback).read(grantId, 10)).toHaveLength(1); }
    finally { readback.close(); }
    discovery.cancel(session.id);
    await vi.waitFor(() => expect(observedAbort).toBe(true));
    await vi.waitFor(async () => expect(await (await call({ action: "status", accountId: "bot" })).json()).toEqual({ state: "disabled" }));
    expect((await call(start)).status).toBe(409);
    const restarted = await call({ action: "start", accountId: "bot", grantId, consent: true });
    expect(await restarted.json()).toEqual({ state: "running" });
    expect(runs).toBe(2);
    await vi.waitFor(() => expect(polls).toBeGreaterThan(1));
    const release = route.blockGrant("bot", grantId);
    expect(route.isBlocked("bot", grantId)).toBe(true);
    expect((await call({ action: "start", accountId: "bot", grantId, consent: true })).status).toBe(409);
    await vi.waitFor(async () => expect(await (await call({ action: "status", accountId: "bot" })).json()).toEqual({ state: "receipt-unknown" }));
    release(); expect(route.isBlocked("bot", grantId)).toBe(false);
  } finally { await new Promise<void>(resolve => app.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});
