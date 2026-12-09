import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it } from "vitest";
import { json, parsedBodyOf, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { createZaloOaConnectionManager } from "../zalo-oa-connection.ts";
import { ZaloOaDesktopCredentials } from "../zalo-oa-desktop-credentials.ts";
import { createZaloOaConnectionRoutes } from "./zalo-oa-connection.ts";

it("permits only the desktop owner to start a disabled-by-default OA connection", async () => {
  const credentials = new ZaloOaDesktopCredentials(() => false);
  let enabled = false, created = 0;
  const sessions = { start: () => ({ state: "fixture-state", challenge: "fixture-challenge", expires: 1 }), cancel: () => {} } as unknown as ReturnType<typeof createZaloOaConnectionManager>;
  const route = createZaloOaConnectionRoutes(true, credentials, undefined, () => enabled, () => { created++; return sessions; });
  const owner: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  let auth: RequestAuth = owner;
  const bodies: unknown[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json });
    bodies.push(parsedBodyOf(req));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error();
  const call = (redirectUri = "https://example.test/callback") => fetch(`http://127.0.0.1:${address.port}/api/zalo-oa/connection`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "start", appId: "1", appSecret: "private-app", webhookSecret: "private-hook", redirectUri }) });
  try {
    expect((await call()).status).toBe(403);
    enabled = true; auth = { ...owner, trust: "service" };
    expect((await call()).status).toBe(403);
    auth = { ...owner, companionDevice: "device" } as RequestAuth;
    expect((await call()).status).toBe(403);
    auth = owner;
    expect((await call("http://127.0.0.1/callback")).status).toBe(400);
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = await response.json() as { authorizationUrl: string };
    const authorization = new URL(result.authorizationUrl);
    expect(authorization.origin + authorization.pathname).toBe("https://oauth.zaloapp.com/v4/oa/permission");
    expect(authorization.searchParams.get("state")).toBe("fixture-state");
    expect(authorization.searchParams.get("redirect_uri")).toBe("https://example.test/callback");
    expect(result.authorizationUrl).not.toContain("private-app");
    expect(created).toBe(1);
    expect(JSON.stringify(bodies)).not.toContain("private-app");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

it("reports a saved account needing authorization only to the local owner", async () => {
  const credentials = { request: async () => ({ connections: [{ appId: "1", accountId: "2", expiresAt: 1800000000000 }] }) } as unknown as ZaloOaDesktopCredentials;
  const sessions = { needsReauthorization: (appId: string, accountId: string) => appId === "1" && accountId === "2" } as unknown as ReturnType<typeof createZaloOaConnectionManager>;
  const route = createZaloOaConnectionRoutes(true, credentials, undefined, () => true, () => sessions);
  let auth: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error();
  const call = () => fetch(`http://127.0.0.1:${address.port}/api/zalo-oa/connection`);
  try {
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ available: true, connections: [
      { appId: "1", accountId: "2", expiresAt: 1800000000000, reauthorizeRequired: true },
    ] });
    auth = { kind: "loopback", scopes: ["admin"], desktopOwner: true, trust: "service" };
    expect((await call()).status).toBe(403);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
