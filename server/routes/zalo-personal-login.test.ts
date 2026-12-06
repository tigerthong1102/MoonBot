import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { createZaloPersonalLogin } from "../zalo-personal-login.ts";
import { createZaloPersonalLoginRoutes } from "./zalo-personal-login.ts";

it("limits personal login and session metadata to the enabled desktop owner", async () => {
  const manager = { list: vi.fn(async () => ["123"]), start: vi.fn(() => "20a5d54a-1129-410a-a0a5-ec5213da2d30") } as unknown as ReturnType<typeof createZaloPersonalLogin>;
  let enabled = false, auth: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  const route = createZaloPersonalLoginRoutes(true, manager, () => enabled);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error();
  const url = `http://127.0.0.1:${address.port}/api/zalo-personal/login`;
  try {
    expect((await fetch(url)).status).toBe(403);
    enabled = true; auth = { ...auth, trust: "service" };
    expect((await fetch(url)).status).toBe(403);
    auth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
    const response = await fetch(url); expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ available: true, accounts: ["123"] });
    expect((await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "begin", extra: true }) })).status).toBe(400);
    expect((await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "begin" }) })).status).toBe(200);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
