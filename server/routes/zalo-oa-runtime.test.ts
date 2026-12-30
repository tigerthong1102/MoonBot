import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { json, parsedBodyOf, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { createZaloOaRuntimeHost } from "../zalo-oa-runtime-host.ts";
import { createZaloOaRuntimeRoutes } from "./zalo-oa-runtime.ts";

it("requires the desktop owner and explicit consent before OA receiver activation", async () => {
  const observed: unknown[] = [];
  let starts = 0, replies = 0, cursor: unknown; const stopAccount = vi.fn();
  const runtime = { activate: async () => { starts++; return { url: "https://example.test/hooks/zalo-oa/fixture" }; },
    status: () => undefined, stopAccount,
    read: (_app: string, _account: string, _grant: string, after: unknown) => { cursor = after; return []; },
    sendReply: async () => { replies++; return { state: "acknowledged" }; } } as unknown as ReturnType<typeof createZaloOaRuntimeHost>;
  const route = createZaloOaRuntimeRoutes(true, runtime, () => true);
  const owner: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  let auth: RequestAuth = { ...owner, trust: "service" };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json });
    observed.push(parsedBodyOf(req));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error();
  const call = (body: object) => fetch(`http://127.0.0.1:${address.port}/api/zalo-oa/runtime`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const input = { action: "activate", appId: "1", accountId: "2", consent: true, acceptFirstMessageLoss: true };
  try {
    expect((await call(input)).status).toBe(403);
    auth = owner;
    expect((await call({ ...input, acceptFirstMessageLoss: false })).status).toBe(400);
    expect(starts).toBe(0);
    const response = await call(input);
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
    expect(starts).toBe(1);
    const after = { timestamp: 100, messageId: "m100" };
    expect((await call({ action: "read", appId: "1", accountId: "2", grantId: "09973775-cfe2-41dd-991a-7f364776b435", after })).status).toBe(200);
    expect(cursor).toEqual(after);
    const send = { action: "sendReply", appId: "1", accountId: "2", grantId: "09973775-cfe2-41dd-991a-7f364776b435",
      sourceId: "message", text: "reply", actionId: "68487dd3-1e4e-4146-bb35-c793f0487198", digest: "a".repeat(64), confirmed: true, acknowledgePossibleFees: true };
    expect((await call({ ...send, acknowledgePossibleFees: false })).status).toBe(400);
    expect((await call({ ...send, confirmed: false })).status).toBe(400);
    expect(replies).toBe(0);
    expect((await call(send)).status).toBe(200);
    expect(replies).toBe(1);
    expect(JSON.stringify(observed)).not.toContain(send.text);
    expect(await (await call({ action: "stop", appId: "1", accountId: "2" })).json()).toEqual({ state: "stopped" });
    expect(stopAccount).toHaveBeenCalledWith("1", "2");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

it("cancels only the requested account when an activation request closes", async () => {
  let started!: () => void, finish!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const completed = new Promise<void>(resolve => { finish = resolve; });
  const stop = vi.fn(), stopAccount = vi.fn(() => finish());
  const runtime = { activate: async (_app: string, _account: string, signal: AbortSignal) => {
    started(); await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true })); return undefined;
  }, stop, stopAccount } as unknown as ReturnType<typeof createZaloOaRuntimeHost>;
  const route = createZaloOaRuntimeRoutes(true, runtime, () => true);
  const auth: RequestAuth = { kind: "loopback", scopes: ["admin"], desktopOwner: true };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    await route({ req, res, url, path: url.pathname, method: req.method!, auth, readBody, json });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error();
  const controller = new AbortController();
  try {
    const request = fetch(`http://127.0.0.1:${address.port}/api/zalo-oa/runtime`, { method: "POST", signal: controller.signal,
      headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "activate", appId: "1", accountId: "3", consent: true, acceptFirstMessageLoss: true }) }).catch(() => undefined);
    await entered; controller.abort(); await request; await completed;
    expect(stopAccount).toHaveBeenCalledWith("1", "3"); expect(stop).not.toHaveBeenCalled();
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
