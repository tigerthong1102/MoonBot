import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { json, parsedBodyOf, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createZaloOwnerDiscovery } from "../zalo-owner-discovery.ts";
import { createZaloOwnerDiscoveryRoutes } from "./zalo-owner-discovery.ts";

afterEach(() => vi.unstubAllEnvs());

it("limits bot identity discovery and confirmation to the local desktop owner", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const request: typeof fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/agent/request-login") return Response.json({ loginUrl: "https://zalo.me/s/fixture", zbsk: "private-session" });
    if (url.pathname === "/agent/get-login-status") return Response.json({ isLogin: true, botToken: "1:private-token", botId: "bot" });
    if (url.pathname.endsWith("/getMe")) return Response.json({ ok: true, result: { id: "bot", account_name: "My Bot" } });
    throw new Error("unexpected request");
  };
  let enabled = true;
  const sessions = createZaloOwnerDiscovery({ allowed: () => enabled, request });
  const route = createZaloOwnerDiscoveryRoutes(true, sessions, () => enabled);
  const owner: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  let auth: RequestAuth = { ...owner, trust: "service" };
  const observed: unknown[] = [];
  const app = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json });
    observed.push(parsedBodyOf(req));
  });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const address = app.address(); if (!address || typeof address === "string") throw Error();
  const url = `http://127.0.0.1:${address.port}/api/zalo-official/owner-discovery`;
  const call = (body: object) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    expect((await call({ action: "begin" })).status).toBe(403);
    auth = owner; enabled = false;
    expect((await call({ action: "begin" })).status).toBe(403);
    enabled = true;
    const begin = await call({ action: "begin" });
    expect(begin.headers.get("cache-control")).toBe("no-store");
    const first = await begin.json() as { id: string; state: string };
    expect(first.state).toBe("pending");
    const candidate = await (await call({ action: "check", id: first.id })).json();
    expect(candidate).toMatchObject({ state: "candidate", accountId: "bot", accountName: "My Bot" });
    expect(JSON.stringify(candidate)).not.toContain("private-token");
    expect(sessions.token(first.id, "bot")).toBeUndefined();
    expect(await (await call({ action: "approve", id: first.id, accountId: "wrong" })).json()).toEqual({ state: "unavailable" });
    expect(await (await call({ action: "approve", id: first.id, accountId: "bot" })).json()).toMatchObject({ state: "verified", accountId: "bot" });
    expect(sessions.token(first.id, "bot")).toBe("1:private-token");
    await call({ action: "cancel", id: first.id });
    expect(sessions.token(first.id, "bot")).toBeUndefined();
    expect(JSON.stringify(observed)).not.toContain("private");
  } finally { await new Promise<void>(resolve => app.close(() => resolve())); }
});
