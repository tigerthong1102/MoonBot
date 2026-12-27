import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { json, parsedBodyOf, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { ZaloDesktopCredentials } from "../zalo-desktop-credentials.ts";
import { createZaloOwnerDiscovery } from "../zalo-owner-discovery.ts";
import { createZaloOwnerChatRoutes } from "./zalo-owner-chat.ts";
import { createZaloOwnerDiscoveryRoutes } from "./zalo-owner-discovery.ts";
import { createZaloOwnerPairingRoutes } from "./zalo-owner-pairing.ts";
import { createZaloOwnerRuntimeRoutes } from "./zalo-owner-runtime.ts";

afterEach(() => vi.unstubAllEnvs());

it.skipIf(process.platform === "win32")("pairs from a token, reopens, receives and approves once without a webhook, AI or OA", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const home = mkdtempSync(join(tmpdir(), "zalo-owner-chat-")), saved = new Map<string, string>();
  const token = "123:fixture-secret", accountId = "bot", senderId = "owner", conversationId = "chat";
  let enabled = true, canSend = false, webhook = "unknown", sent = 0, polls = 0, lost = false;
  let sender = senderId, text = "", messageId = "pair", date = Date.now();
  let suspend: (() => Promise<void>) | undefined;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://bot-api.zaloplatforms.com");
    expect(url.pathname.startsWith("/bot" + token + "/")).toBe(true);
    expect(init?.redirect).toBe("error");
    switch (url.pathname.split("/").at(-1)) {
      case "getMe": return Response.json({ ok: true, result: { id: accountId, account_name: "Bot thử" } });
      case "getWebhookInfo": return Response.json(webhook === "unknown" ? { ok: false, error_code: 404 } : { ok: true, result: { url: webhook } });
      case "getUpdates":
        polls++;
        if (suspend) await suspend();
        return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
          message_id: messageId, date, from: { id: sender, is_bot: false }, chat: { id: conversationId, chat_type: "PRIVATE" }, text,
        } } });
      case "sendMessage":
        expect(JSON.parse(String(init?.body))).toEqual({ chat_id: conversationId, text: "Đã nhận" });
        sent++;
        if (lost) throw Error("no response");
        return Response.json({ ok: true, result: { message_id: "receipt" } });
      default: throw Error("unexpected provider operation");
    }
  };
  const credentials = new ZaloDesktopCredentials(message => {
    const key = message.accountId + "/" + message.grantId;
    if (message.action === "put") saved.set(key, message.token!);
    if (message.action === "delete") saved.delete(key);
    queueMicrotask(() => credentials.receive({ type: "openmausbot:zalo-credential-result", requestId: message.requestId,
      ok: true, ...(message.action === "get" ? { token: saved.get(key) } : {}) }));
    return true;
  });
  const available = () => enabled;
  function open() {
    const discovery = createZaloOwnerDiscovery({ allowed: available, request });
    const runtime = createZaloOwnerRuntimeRoutes(true, discovery, () => home, () => false, undefined, credentials);
    return [createZaloOwnerDiscoveryRoutes(true, discovery, available),
      createZaloOwnerPairingRoutes(true, discovery, () => home, request, available, credentials, runtime),
      createZaloOwnerChatRoutes(true, discovery, runtime, credentials, () => home, request, available, () => canSend)];
  }
  let routes = open();
  const auth: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  const observed: unknown[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    for (const route of routes) {
      await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json });
      if (res.writableEnded) break;
    }
    observed.push(parsedBodyOf(req));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error("missing address");
  const call = async (path: string, body: object, status = 200) => {
    const res = await fetch("http://127.0.0.1:" + address.port + "/api/zalo-official/owner-" + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(res.status).toBe(status);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const data = await res.text();
    expect(data).not.toContain(token);
    return JSON.parse(data);
  };
  try {
    const connect = { action: "connect", token };
    expect(await call("discovery", connect)).toEqual({ state: "webhook-unknown" });
    webhook = "https://example.test/owned";
    expect(await call("discovery", connect)).toEqual({ state: "webhook-managed" });
    expect(polls).toBe(0);
    webhook = "";
    const session = await call("discovery", connect);
    expect(session).toMatchObject({ state: "candidate", accountId });
    const begin = { action: "begin", connectionId: session.id, accountId, dedicatedBot: true, supervised: true };
    await call("pairing", begin, 409);
    await call("discovery", { action: "approve", id: session.id, accountId });
    const challenge = await call("pairing", begin);
    text = challenge.code; date = Date.now();
    expect(await call("pairing", { action: "check", id: challenge.id })).toMatchObject({ state: "candidate", senderId, conversationId });
    expect(saved.size).toBe(0);
    const paired = await call("pairing", { action: "approve", id: challenge.id, senderId, conversationId, retentionDays: 7 });
    expect(paired).toMatchObject({ state: "paired", credentialStored: true });
    await call("discovery", { action: "cancel", id: session.id });
    routes = open();
    const scope = { grantId: paired.grantId, accountId };
    const listen = () => ({ ...scope, action: "listen", pollId: randomUUID() });
    delete auth.desktopOwner; await call("chat", listen(), 403); auth.desktopOwner = true;
    enabled = false; await call("chat", listen(), 403); enabled = true;
    await call("chat", { ...listen(), accountId: "other" }, 409);
    await call("chat", { ...listen(), connectionId: session.id }, 409);
    await call("chat", { ...listen(), token }, 400);
    expect(polls).toBe(1);
    sender = "stranger"; text = "không lưu"; date = Date.now();
    expect(await call("chat", listen())).toEqual({ state: "ignored", source: null });
    sender = senderId; text = "Chào bạn"; messageId = "first"; date = Date.now();
    const incoming = await call("chat", listen());
    expect(incoming).toMatchObject({ state: "persisted", source: { ...scope, sourceId: "first", sourceText: text, senderId, conversationId } });
    expect(await call("chat", listen())).toEqual({ state: "duplicate", source: null });
    const review = { ...scope, action: "preview", sourceId: messageId, text: "Đã nhận" };
    await call("chat", review, 403);
    canSend = true;
    const send = async (sourceId: string) => {
      const preview = await call("chat", { ...review, sourceId });
      return { ...review, sourceId, action: "send", approvedByOwner: true, digest: preview.digest, actionId: preview.actionId };
    };
    const approved = await send(messageId);
    await call("chat", { ...approved, approvedByOwner: false }, 400);
    expect(await call("chat", { ...approved, text: "changed" })).toEqual({ status: "changed" });
    webhook = "https://example.test/new";
    expect(await call("chat", approved)).toEqual({ status: "changed" });
    expect(sent).toBe(0); webhook = "";
    const results = await Promise.all([call("chat", approved), call("chat", approved)]);
    expect(results.map(item => item.status).sort()).toEqual(["acknowledged", "changed"]);
    expect(sent).toBe(1);
    expect(await call("chat", { ...scope, action: "read" })).toMatchObject({ source: { delivery: "acknowledged", receiptId: "receipt" } });
    messageId = "second"; date = Date.now(); await call("chat", listen());
    lost = true;
    const uncertain = await send(messageId);
    expect(await call("chat", uncertain)).toEqual({ status: "unknown" });
    routes = open();
    expect(await call("chat", uncertain)).toEqual({ status: "changed" });
    expect(sent).toBe(2);
    expect(await call("chat", { ...scope, action: "read" })).toMatchObject({ source: { accountHeld: true } });
    let resume!: () => void, signalStarted!: () => void;
    const started = new Promise<void>(resolve => { signalStarted = resolve; });
    suspend = () => new Promise(resolve => { resume = resolve; signalStarted(); });
    const poll = listen(), inflight = call("chat", poll);
    await started;
    expect(await call("chat", { ...poll, action: "status" })).toEqual({ listening: true });
    await call("pairing", { ...scope, action: "revoke" });
    resume();
    expect((await inflight).source).toBeNull();
    expect(saved.size).toBe(0);
    await call("chat", { ...scope, action: "read" }, 409);
    expect(JSON.stringify(observed)).not.toContain(token);
    expect(JSON.stringify(observed)).not.toContain(review.text);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  }
});
