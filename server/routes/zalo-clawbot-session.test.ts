import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { json, parsedBodyOf, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createZaloClawbotSession } from "../zalo-clawbot-session.ts";
import { createZaloClawbotSessionRoutes } from "./zalo-clawbot-session.ts";
import { zaloOwnerQrEnabled } from "./zalo-official.ts";

afterEach(() => vi.unstubAllEnvs());

it.skipIf(process.platform !== "darwin")("exposes QR and a verified handle only to the local owner, without returning session secrets", async () => {
  for (const key of ["PILOT", "WEBHOOK_PILOT", "APPROVED_SEND_PILOT"]) vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_" + key, "1");
  for (const [key, value] of Object.entries({ OFFICIAL_ACCOUNT_ID: "bot", OWNER_SENDER_ID: "owner", OWNER_CHAT_ID: "chat",
    OWNER_LOCAL_MODEL: "model", OWNER_LOCAL_REPLY: "1", OWNER_ZERO_COST_CONFIRMED: "1", OWNER_QR_PILOT: "1" })) vi.stubEnv("STARTUPBOT_ZALO_" + key, value);
  const request: typeof fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/agent/request-login") return Response.json({ loginUrl: "https://zalo.me/s/fixture", zbsk: "fixture-session-secret" });
    if (url.pathname === "/agent/get-login-status") return Response.json({ result: { isLogin: true, botToken: "1:fixture-bot-token" } });
    return Response.json({ ok: true, result: { id: "bot" } });
  };
  const sessions = createZaloClawbotSession({ allowed: () => true, request });
  const route = createZaloClawbotSessionRoutes(true, sessions);
  const owner: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  let auth: RequestAuth = { ...owner, trust: "service" };
  const observed: unknown[] = [];
  const app = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json });
    observed.push(parsedBodyOf(req));
  });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const address = app.address();
  if (!address || typeof address === "string") throw Error();
  const url = `http://127.0.0.1:${address.port}/api/zalo-official/owner-qr`;
  const call = (body: object) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    expect((await call({ action: "begin" })).status).toBe(403);
    auth = owner;
    vi.stubEnv("STARTUPBOT_ZALO_OWNER_QR_PILOT", "");
    expect((await call({ action: "begin" })).status).toBe(403);
    vi.stubEnv("STARTUPBOT_ZALO_OWNER_QR_PILOT", "1");
    const begin = await call({ action: "begin" });
    expect(begin.headers.get("cache-control")).toBe("no-store");
    const first = await begin.json() as { state: string; id: string; loginUrl: string };
    expect(first).toMatchObject({ state: "pending", loginUrl: "https://zalo.me/s/fixture" });
    expect(JSON.stringify(first)).not.toContain("fixture-session-secret");
    const check = await (await call({ action: "check", id: first.id })).json();
    expect(check).toMatchObject({ state: "verified", accountId: "bot" });
    expect(JSON.stringify(check)).not.toContain("fixture-bot-token");
    expect(sessions.token(first.id, "bot")).toBe("1:fixture-bot-token");
    expect(await (await call({ action: "cancel", id: first.id })).json()).toEqual({ state: "cancelled" });
    expect(sessions.token(first.id, "bot")).toBeUndefined();
    expect(JSON.stringify(observed)).not.toContain("fixture-session-secret");
  } finally { await new Promise<void>(resolve => app.close(() => resolve())); }
});

it.skipIf(process.platform === "darwin")("keeps QR unavailable on platforms without a private model runner", () => {
  for (const key of ["PILOT", "WEBHOOK_PILOT", "APPROVED_SEND_PILOT"]) vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_" + key, "1");
  for (const [key, value] of Object.entries({ OFFICIAL_ACCOUNT_ID: "bot", OWNER_SENDER_ID: "owner", OWNER_CHAT_ID: "chat",
    OWNER_LOCAL_MODEL: "model", OWNER_LOCAL_REPLY: "1", OWNER_ZERO_COST_CONFIRMED: "1", OWNER_QR_PILOT: "1" })) vi.stubEnv("STARTUPBOT_ZALO_" + key, value);
  expect(zaloOwnerQrEnabled()).toBe(false);
});
