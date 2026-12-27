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

it("expires token sessions, clears them on shutdown and keeps a reflected secret out of the candidate", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const token = "123:secret", signal = new AbortController().signal;
  let now = 1000;
  const discovery = createZaloOwnerDiscovery({ now: () => now, allowed: () => true, request: async input =>
    Response.json({ ok: true, result: String(input).endsWith("/getMe") ? { id: "123", account_name: token } : { url: "" } }) });
  expect(await discovery.connect("not-a-token", signal)).toEqual({ state: "invalid-token" });
  for (const operation of ["expire", "shutdown"]) {
    const result = await discovery.connect(token, signal);
    if (result.state !== "candidate") throw Error("missing candidate");
    expect(JSON.stringify(result)).not.toContain(token);
    expect(discovery.token(result.id, "123")).toBeUndefined();
    discovery.approve(result.id, "123");
    const lifetime = discovery.signal(result.id, "123");
    expect(lifetime?.aborted).toBe(false);
    if (operation === "expire") now = result.expires;
    else discovery.shutdown();
    expect(discovery.token(result.id, "123")).toBeUndefined();
    expect(lifetime?.aborted).toBe(true);
  }
});
