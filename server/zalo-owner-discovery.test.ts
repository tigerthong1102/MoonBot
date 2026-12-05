import { afterEach, expect, it, vi } from "vitest";
import { createZaloOwnerDiscovery } from "./zalo-owner-discovery.ts";

afterEach(() => vi.unstubAllEnvs());

function fixture(botId = "bot-1") {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  let now = 1000, enabled = true;
  const request: typeof fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/agent/request-login") return Response.json({ loginUrl: "https://zalo.me/s/fixture", zbsk: "private-session" });
    if (url.pathname === "/agent/get-login-status") return Response.json({ isLogin: true, botToken: "123:private-token", botId });
    if (url.pathname.endsWith("/getMe")) return Response.json({ ok: true, result: { id: "bot-1", account_name: "My Bot" } });
    if (url.pathname.endsWith("/getWebhookInfo")) return Response.json({ ok: false, error_code: 404 });
    throw new Error("unexpected request");
  };
  return { session: createZaloOwnerDiscovery({ allowed: () => enabled, request, now: () => now }),
    advance: (ms: number) => { now += ms; }, disable: () => { enabled = false; } };
}

it("requires owner confirmation of the provider-verified bot before a token is usable", async () => {
  const f = fixture(), signal = new AbortController().signal;
  const started = await f.session.begin(signal);
  expect(started.state).toBe("pending");
  if (started.state !== "pending") return;
  const candidate = await f.session.check(started.id, signal);
  expect(candidate).toEqual({ state: "candidate", id: started.id, accountId: "bot-1", accountName: "My Bot", expires: started.expires });
  expect(JSON.stringify(candidate)).not.toContain("private");
  expect(f.session.token(started.id, "bot-1")).toBeUndefined();
  expect(f.session.approve(started.id, "other")).toEqual({ state: "unavailable" });
  expect(f.session.approve(started.id, "bot-1")).toEqual({ state: "verified", id: started.id, accountId: "bot-1", expires: started.expires });
  expect(f.session.approve(started.id, "bot-1")).toEqual({ state: "verified", id: started.id, accountId: "bot-1", expires: started.expires });
  expect(f.session.approve(started.id, "other")).toEqual({ state: "unavailable" });
  expect(f.session.token(started.id, "bot-1")).toBe("123:private-token");
  expect(f.session.token(started.id, "other")).toBeUndefined();
  f.session.cancel(started.id);
  expect(f.session.token(started.id, "bot-1")).toBeUndefined();
});

it("rejects a QR result that names a different bot from the provider identity", async () => {
  const f = fixture("other"), signal = new AbortController().signal;
  const started = await f.session.begin(signal);
  if (started.state !== "pending") throw new Error("fixture failed");
  expect(await f.session.check(started.id, signal)).toEqual({ state: "unavailable" });
  expect(f.session.token(started.id, "bot-1")).toBeUndefined();
});

it.each(["expiration", "disable"])("clears the credential on %s", async reason => {
  const f = fixture(), signal = new AbortController().signal;
  const started = await f.session.begin(signal);
  if (started.state !== "pending") throw new Error("fixture failed");
  await f.session.check(started.id, signal);
  f.session.approve(started.id, "bot-1");
  if (reason === "expiration") f.advance(300_000); else f.disable();
  expect(f.session.token(started.id, "bot-1")).toBeUndefined();
});

it("discards a login response that arrives after cancellation", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  let resolveStatus!: (response: Response) => void;
  const request: typeof fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/agent/request-login") return Response.json({ loginUrl: "https://zalo.me/s/fixture", zbsk: "private-session" });
    if (url.pathname === "/agent/get-login-status") return await new Promise<Response>(resolve => { resolveStatus = resolve; });
    throw new Error("unexpected request");
  };
  const f = createZaloOwnerDiscovery({ allowed: () => true, request }), signal = new AbortController().signal;
  const started = await f.begin(signal);
  if (started.state !== "pending") throw new Error("fixture failed");
  const waiting = f.check(started.id, signal);
  f.cancel(started.id);
  resolveStatus(Response.json({ isLogin: true, botToken: "123:private-token", botId: "bot-1" }));
  expect(await waiting).toEqual({ state: "unavailable" });
  expect(f.token(started.id, "bot-1")).toBeUndefined();
});
