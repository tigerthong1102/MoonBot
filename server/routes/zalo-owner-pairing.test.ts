import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createZaloOwnerDiscovery } from "../zalo-owner-discovery.ts";
import { createZaloInbox } from "../zalo-inbox.ts";
import { openZaloPrivateDatabase } from "../zalo-private-database.ts";
import { claimZaloSendAccount } from "../zalo-send-receipts.ts";
import { createZaloOwnerDiscoveryRoutes } from "./zalo-owner-discovery.ts";
import { createZaloOwnerPairingRoutes } from "./zalo-owner-pairing.ts";
import { ZaloDesktopCredentials } from "../zalo-desktop-credentials.ts";
import { createZaloOwnerRuntimeRoutes } from "./zalo-owner-runtime.ts";

afterEach(() => vi.unstubAllEnvs());

it.skipIf(process.platform === "win32")("pairs an explicitly supervised private chat through owner-only routes", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  vi.stubEnv("STARTUPBOT_ZALO_OWNER_LOCAL_MODEL", "fixture");
  const home = mkdtempSync(join(tmpdir(), "zalo-pair-route-"));
  let code = "", webhookEnabled = false, webhookUnknown = false;
  const request: typeof fetch = async input => {
    const path = new URL(String(input)).pathname;
    if (path === "/agent/request-login") return Response.json({ loginUrl: "https://zalo.me/s/fixture", zbsk: "private-session" });
    if (path === "/agent/get-login-status") return Response.json({ isLogin: true, botToken: "1:private-token", botId: "bot" });
    if (path.endsWith("/getMe")) return Response.json({ ok: true, result: { id: "bot", account_name: "My Bot" } });
    if (path.endsWith("/getWebhookInfo")) return webhookUnknown ? Response.json({ ok: false, error_code: 404, description: "Not Found" }) :
      webhookEnabled ? Response.json({ ok: true, result: { url: "https://example.test/hook" } }) :
      Response.json({ ok: true, result: { url: "" } });
    if (path.endsWith("/getUpdates")) return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
      message_id: "message-1", date: Date.now(), from: { id: "owner", is_bot: false },
      chat: { id: "owner-chat", chat_type: "PRIVATE" }, text: code,
    } } });
    throw new Error("unexpected request");
  };
  const discovery = createZaloOwnerDiscovery({ allowed: () => true, request });
  const saved = new Map<string, string>();
  let failDelete = false, holdDelete = false, releaseDelete: (() => void) | undefined, puts = 0;
  let credentials: ZaloDesktopCredentials;
  credentials = new ZaloDesktopCredentials(message => {
    queueMicrotask(async () => {
      const key = `${message.accountId}/${message.grantId}`;
      if (message.action === "delete" && failDelete) {
        credentials.receive({ type: "openmausbot:zalo-credential-result", requestId: message.requestId, ok: false }); return;
      }
      if (message.action === "delete" && holdDelete) await new Promise<void>(resolve => { releaseDelete = resolve; });
      if (message.action === "put") { puts++; saved.set(key, message.token!); }
      if (message.action === "delete") saved.delete(key);
      credentials.receive({ type: "openmausbot:zalo-credential-result", requestId: message.requestId, ok: true,
        ...(message.action === "get" && saved.has(key) ? { token: saved.get(key) } : {}) });
    });
    return true;
  });
  let stopped = false;
  const run: typeof import("../zalo-owner-poll-runner.ts").runZaloOwnerPoll = async options => {
    await new Promise<void>(resolve => options.signal.addEventListener("abort", () => { stopped = true; resolve(); }, { once: true }));
    return "disabled";
  };
  const runtime = createZaloOwnerRuntimeRoutes(true, discovery, () => home, () => true, run, credentials);
  const blockGrant = vi.spyOn(runtime, "blockGrant");
  const routes = [createZaloOwnerDiscoveryRoutes(true, discovery, () => true),
    createZaloOwnerPairingRoutes(true, discovery, () => home, request, () => true, credentials, runtime), runtime];
  const owner: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  let auth: RequestAuth = { ...owner, trust: "service" };
  const app = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    for (const route of routes) { await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json }); if (res.writableEnded) break; }
  });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const address = app.address(); if (!address || typeof address === "string") throw Error();
  const call = (path: string, body: object) => fetch(`http://127.0.0.1:${address.port}${path}`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const qr = "/api/zalo-official/owner-discovery", pair = "/api/zalo-official/owner-pairing";
  try {
    expect((await call(qr, { action: "begin" })).status).toBe(403);
    expect((await call(pair, { action: "list" })).status).toBe(403);
    auth = owner;
    expect(await (await call(pair, { action: "list" })).json()).toEqual({ state: "list", items: [] });
    expect(await (await call(pair, { action: "inspect", accountId: "bot" })).json()).toEqual({ state: "unconfigured" });
    for (const path of [qr, pair]) {
      const malformed = await fetch(`http://127.0.0.1:${address.port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
      expect(malformed.status).toBe(400);
      const oversized = await fetch(`http://127.0.0.1:${address.port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(3000) });
      expect(oversized.status).toBe(413);
    }
    const session = await (await call(qr, { action: "begin" })).json() as { id: string };
    expect(await (await call(qr, { action: "check", id: session.id })).json()).toMatchObject({ state: "candidate", accountId: "bot" });
    await call(qr, { action: "approve", id: session.id, accountId: "bot" });
    expect((await call(pair, { action: "begin", connectionId: session.id, accountId: "bot" })).status).toBe(400);
    webhookEnabled = true;
    expect((await call(pair, { action: "begin", connectionId: session.id, accountId: "bot", dedicatedBot: true, supervised: true })).status).toBe(409);
    webhookEnabled = false;
    webhookUnknown = true;
    expect(await (await call(pair, { action: "begin", connectionId: session.id, accountId: "bot", dedicatedBot: true, supervised: true })).json())
      .toEqual({ state: "webhook-unknown" });
    webhookUnknown = false;
    const started = await (await call(pair, { action: "begin", connectionId: session.id, accountId: "bot", dedicatedBot: true, supervised: true })).json() as { id: string; code: string };
    expect(await (await call(pair, { action: "status", id: started.id })).json()).toEqual({ state: "preparing", id: started.id });
    const receiptDb = openZaloPrivateDatabase(home, "receipts.sqlite");
    try { expect(claimZaloSendAccount(receiptDb, "bot", Date.now(), Date.now() + 60_000)).toBeUndefined(); }
    finally { receiptDb.close(); }
    code = started.code;
    const candidate = await (await call(pair, { action: "check", id: started.id })).json();
    expect(candidate).toMatchObject({ state: "candidate", senderId: "owner", conversationId: "owner-chat" });
    expect(JSON.stringify(candidate)).not.toContain("private-token");
    expect(await (await call(pair, { action: "approve", id: started.id, senderId: "other", conversationId: "owner-chat", retentionDays: 1 })).json())
      .toEqual({ state: "unavailable" });
    const paired = await (await call(pair, { action: "approve", id: started.id, senderId: "owner", conversationId: "owner-chat", retentionDays: 1 })).json() as { state: string; grantId: string; credentialStored: boolean };
    expect(paired.state).toBe("paired");
    expect(paired.credentialStored).toBe(true);
    expect(saved.get(`bot/${paired.grantId}`)).toBe("1:private-token");
    expect(JSON.stringify(paired)).not.toContain("private-token");
    expect(await (await call(pair, { action: "list" })).json()).toMatchObject({ state: "list", items: [{ accountId: "bot", grantId: paired.grantId, senderId: "owner", conversationId: "owner-chat" }] });
    const db = openZaloPrivateDatabase(home, "inbox.sqlite");
    try { expect(createZaloInbox(db).grant(paired.grantId)).toMatchObject({ accountId: "bot", senderId: "owner", conversationId: "owner-chat" }); }
    finally { db.close(); }
    expect(await (await call(pair, { action: "inspect", accountId: "bot" })).json()).toMatchObject({ state: "paired", grantId: paired.grantId });
    expect(await (await call("/api/zalo-official/owner-runtime", { action: "start", accountId: "bot", grantId: paired.grantId, consent: true })).json()).toEqual({ state: "running" });
    failDelete = true;
    expect((await call(pair, { action: "revoke", accountId: "bot", grantId: paired.grantId })).status).toBe(503);
    expect(stopped).toBe(true);
    expect(saved.get(`bot/${paired.grantId}`)).toBe("1:private-token");
    expect(await (await call(pair, { action: "inspect", accountId: "bot" })).json()).toMatchObject({ state: "paired", grantId: paired.grantId });
    failDelete = false; holdDelete = true;
    const revoking = call(pair, { action: "revoke", accountId: "bot", grantId: paired.grantId });
    await vi.waitFor(() => expect(releaseDelete).toBeDefined());
    expect((await call("/api/zalo-official/owner-runtime", { action: "start", accountId: "bot", grantId: paired.grantId, consent: true })).status).toBe(409);
    expect(await (await call(pair, { action: "inspect", accountId: "bot", connectionId: session.id })).json()).toMatchObject({ state: "paired" });
    expect(puts).toBe(1);
    releaseDelete!();
    expect(await (await revoking).json()).toEqual({ state: "unconfigured" });
    expect(blockGrant).toHaveBeenCalledWith("bot", paired.grantId);
    expect(saved.size).toBe(0);
    expect(await (await call(pair, { action: "inspect", accountId: "bot" })).json()).toEqual({ state: "unconfigured" });
    expect(await (await call(pair, { action: "list" })).json()).toEqual({ state: "list", items: [] });
    const again = await (await call(pair, { action: "begin", connectionId: session.id, accountId: "bot", dedicatedBot: true, supervised: true })).json() as { id: string };
    const locked = openZaloPrivateDatabase(home, "receipts.sqlite");
    try {
      locked.exec("BEGIN IMMEDIATE");
      expect(await (await call(pair, { action: "cancel", id: again.id })).json()).toEqual({ state: "cancelled" });
      expect(await (await call(pair, { action: "inspect", accountId: "bot" })).json()).toEqual({ state: "unconfigured" });
    } finally { locked.exec("ROLLBACK"); locked.close(); }
    await call(qr, { action: "cancel", id: session.id });
    const paginationDb = openZaloPrivateDatabase(home, "inbox.sqlite");
    try {
      const inbox = createZaloInbox(paginationDb);
      for (let i = 0; i < 51; i++) inbox.enroll({ adapter: "official", accountId: `bot-${String(i).padStart(2, "0")}`,
        conversationType: "direct", senderId: "owner", conversationId: "chat", retentionDays: 1 });
    } finally { paginationDb.close(); }
    const first = await (await call(pair, { action: "list" })).json() as { items: unknown[]; next: string };
    expect(first.items).toHaveLength(50);
    const second = await (await call(pair, { action: "list", cursor: first.next })).json() as { items: unknown[]; next?: string };
    expect(second.items).toHaveLength(1);
    expect(second.next).toBeUndefined();
  } finally { await new Promise<void>(resolve => app.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});
