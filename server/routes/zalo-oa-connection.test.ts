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
  const call = () => fetch(`http://127.0.0.1:${address.port}/api/zalo-oa/connection`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "start", appId: "1", appSecret: "private-app", webhookSecret: "private-hook" }) });
  try {
    expect((await call()).status).toBe(403);
    enabled = true; auth = { ...owner, trust: "service" };
    expect((await call()).status).toBe(403);
    auth = { ...owner, companionDevice: "device" } as RequestAuth;
    expect((await call()).status).toBe(403);
    auth = owner;
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ state: "fixture-state" });
    expect(created).toBe(1);
    expect(JSON.stringify(bodies)).not.toContain("private-app");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
