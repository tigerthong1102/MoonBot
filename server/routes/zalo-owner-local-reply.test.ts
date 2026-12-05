import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { json, parsedBodyOf, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createZaloInbox } from "../zalo-inbox.ts";
import { createZaloWebhookPilot } from "../zalo-webhook.ts";
import { createZaloOwnerLocalReplyRoutes } from "./zalo-owner-local-reply.ts";
import { createZaloReplyRoutes } from "./zalo-approved-send.ts";
import { createZaloClawbotSession } from "../zalo-clawbot-session.ts";

afterEach(() => vi.unstubAllEnvs());

it.skipIf(process.platform !== "darwin")("allows only the desktop owner with explicit pilot and zero-cost gates to reply to the bound chat", async () => {
  for (const key of ["PILOT", "WEBHOOK_PILOT", "APPROVED_SEND_PILOT"]) vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_" + key, "1");
  for (const [key, value] of Object.entries({ OFFICIAL_ACCOUNT_ID: "bot", OWNER_SENDER_ID: "owner", OWNER_CHAT_ID: "chat",
    OWNER_LOCAL_MODEL: "fixture-model", OWNER_LOCAL_REPLY: "1", OWNER_ZERO_COST_CONFIRMED: "1" })) vi.stubEnv("STARTUPBOT_ZALO_" + key, value);
  const home = mkdtempSync(join(tmpdir(), "zalo-owner-route-"));
  const dir = join(home, ".startupbot-qualification", "zalo-official");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "inbox.sqlite"), db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  const scope = { adapter: "official", accountId: "bot", senderId: "owner", conversationId: "chat", conversationType: "direct" } as const;
  const pilot = createZaloWebhookPilot(db), endpoint = pilot.register("bot"), inbox = createZaloInbox(db);
  const grant = inbox.enroll({ ...scope, retentionDays: 1 });
  db.prepare("UPDATE zalo_webhook_endpoints SET grantId=? WHERE endpoint=?").run(grant, endpoint.endpoint);
  inbox.accept({ ...scope, timestamp: Date.now(), direction: "incoming", messageId: "message", text: "Chào" }, grant);
  const model = vi.fn<typeof fetch>().mockImplementation(async (_input, init) =>
    String(JSON.parse(String(init?.body)).prompt).startsWith("synthetic ") ?
      Response.json({ error: "request exceeds the available context size" }, { status: 400 }) :
      Response.json({ response: "Xin chào!", done: true, done_reason: "stop" }));
  const zalo = vi.fn<typeof fetch>().mockImplementation(async input => Response.json({ ok: true,
    result: String(input).endsWith("/getMe") ? { id: "bot" } : { message_id: "receipt" } }));
  const qrRequest: typeof fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/agent/request-login") return Response.json({ loginUrl: "https://zalo.me/s/fixture", zbsk: "fixture-session" });
    if (url.pathname === "/agent/get-login-status") return Response.json({ result: { isLogin: true, botToken: "1:fixture-secret" } });
    return Response.json({ ok: true, result: { id: "bot" } });
  };
  const sessions = createZaloClawbotSession({ allowed: () => true, request: qrRequest });
  const login = await sessions.begin("bot", new AbortController().signal);
  if (login.state !== "pending") throw Error();
  expect((await sessions.check(login.id, "bot", new AbortController().signal)).state).toBe("verified");
  const route = createZaloOwnerLocalReplyRoutes(true, () => home, undefined, zalo,
    async () => ({ url: "http://127.0.0.1:1234/api/generate", request: model, async close() {} }), sessions);
  const replyRoute = createZaloReplyRoutes(true, () => home, zalo);
  const owner: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  let auth: RequestAuth = { ...owner, trust: "service" };
  const observed: unknown[] = [];
  const app = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    await (url.pathname.endsWith("/reply") ? replyRoute : route)({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json });
    observed.push(parsedBodyOf(req));
  });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const address = app.address();
  if (!address || typeof address === "string") throw Error();
  const url = `http://127.0.0.1:${address.port}/api/zalo-official/owner-local-reply`;
  const call = (body: object) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const body = { token: "1:fixture-secret", approvedByOwner: true, grantId: grant, sourceId: "message" };
  try {
    expect((await call(body)).status).toBe(403);
    auth = owner;
    vi.stubEnv("STARTUPBOT_ZALO_OWNER_ZERO_COST_CONFIRMED", "");
    expect((await call(body)).status).toBe(403);
    vi.stubEnv("STARTUPBOT_ZALO_OWNER_ZERO_COST_CONFIRMED", "1");
    const readUrl = `http://127.0.0.1:${address.port}/api/zalo-official/reply`;
    expect(await (await fetch(readUrl)).json()).toMatchObject({ ownerLocalEligible: true });
    vi.stubEnv("STARTUPBOT_ZALO_OWNER_SENDER_ID", "other");
    expect(await (await fetch(readUrl)).json()).not.toHaveProperty("ownerLocalEligible");
    vi.stubEnv("STARTUPBOT_ZALO_OWNER_SENDER_ID", "owner");
    expect((await call({ ...body, conversationId: "different" })).status).toBe(400);
    const response = await call({ connectionId: login.id, approvedByOwner: true, grantId: grant, sourceId: "message" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "acknowledged", receiptId: "receipt" });
    expect(await (await call(body)).json()).toEqual({ status: "already-replied", receiptId: "receipt" });
    expect(model).toHaveBeenCalledTimes(2);
    expect(zalo).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(observed)).not.toContain(body.token);
  } finally {
    sessions.cancel(login.id, "bot");
    await new Promise<void>(resolve => app.close(() => resolve())); db.close(); rmSync(home, { recursive: true, force: true });
  }
});
