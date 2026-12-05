import { afterEach, expect, it, vi } from "vitest";
import { createZaloClawbotSession } from "./zalo-clawbot-session.ts";

afterEach(() => vi.unstubAllEnvs());

function fixture() {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  let time = 1000, enabled = true, pending = true;
  const request = vi.fn<typeof fetch>().mockImplementation(async input => {
    const url = new URL(String(input));
    if (url.pathname === "/agent/request-login") return Response.json({ loginUrl: "https://zalo.me/s/fixture", zbsk: "private-session" });
    if (url.pathname === "/agent/get-login-status") return pending ? Response.json({ error_code: 202 }) :
      Response.json({ result: { isLogin: true, botToken: "1:private-token" } });
    if (url.pathname.endsWith("/getMe")) return Response.json({ ok: true, result: { id: "owner-bot" } });
    throw Error("unexpected fixture request");
  });
  const session = createZaloClawbotSession({ allowed: () => enabled, request, now: () => time });
  return { request, session, ready: () => { pending = false; }, advance: (ms: number) => { time += ms; }, disable: () => { enabled = false; } };
}

it("returns only an opaque session handle after verifying the expected bot and clears it on cancel", async () => {
  const f = fixture(), signal = new AbortController().signal;
  const start = await f.session.begin("owner-bot", signal);
  expect(start.state).toBe("pending");
  if (start.state !== "pending") throw Error();
  expect(JSON.stringify(start)).not.toContain("private-session");
  expect(await f.session.check(start.id, "owner-bot", signal)).toEqual({ state: "pending" });
  f.ready();
  expect(await f.session.check(start.id, "owner-bot", signal)).toEqual({ state: "busy" });
  f.advance(2000);
  const verified = await f.session.check(start.id, "owner-bot", signal);
  expect(verified).toMatchObject({ state: "verified", accountId: "owner-bot" });
  expect(JSON.stringify(verified)).not.toContain("private-token");
  expect(f.session.token(start.id, "owner-bot")).toBe("1:private-token");
  expect(f.session.token(start.id, "different")).toBeUndefined();
  expect(f.session.token(start.id, "owner-bot")).toBeUndefined();
  f.session.cancel(start.id, "owner-bot");
  expect(f.session.token(start.id, "owner-bot")).toBeUndefined();
});

it.each(["cancel", "disable", "expire"])("does not retain a candidate when %s occurs during bot identity validation", async action => {
  const f = fixture(), signal = new AbortController().signal;
  const start = await f.session.begin("owner-bot", signal);
  if (start.state !== "pending") throw Error();
  f.ready();
  f.request.mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path === "/agent/get-login-status") return Response.json({ result: { isLogin: true, botToken: "1:private-token" } });
    if (action === "cancel") f.session.cancel(start.id, "owner-bot");
    if (action === "disable") f.disable();
    if (action === "expire") f.advance(300_001);
    return Response.json({ ok: true, result: { id: "owner-bot" } });
  });
  expect(await f.session.check(start.id, "owner-bot", signal)).toEqual({ state: "unavailable" });
  expect(f.session.token(start.id, "owner-bot")).toBeUndefined();
});

it("rejects a token for a different bot and does not expose provider errors", async () => {
  const f = fixture(), signal = new AbortController().signal;
  const start = await f.session.begin("owner-bot", signal);
  if (start.state !== "pending") throw Error();
  f.ready();
  f.request.mockImplementation(async input => new URL(String(input)).pathname === "/agent/get-login-status" ?
    Response.json({ result: { isLogin: true, botToken: "1:private-token" } }) : Response.json({ ok: true, result: { id: "other-bot" } }));
  expect(await f.session.check(start.id, "owner-bot", signal)).toEqual({ state: "unavailable" });
  expect(f.session.token(start.id, "owner-bot")).toBeUndefined();
});

it("expires a verified session without retaining its token", async () => {
  const f = fixture(), signal = new AbortController().signal;
  const start = await f.session.begin("owner-bot", signal);
  if (start.state !== "pending") throw Error();
  f.ready();
  expect((await f.session.check(start.id, "owner-bot", signal)).state).toBe("verified");
  f.advance(300_001);
  expect(f.session.token(start.id, "owner-bot")).toBeUndefined();
});

it("replaces an abandoned session when the owner begins again", async () => {
  const f = fixture(), signal = new AbortController().signal;
  const first = await f.session.begin("owner-bot", signal);
  const second = await f.session.begin("owner-bot", signal);
  if (first.state !== "pending" || second.state !== "pending") throw Error();
  expect(first.id).not.toBe(second.id);
  expect(await f.session.check(first.id, "owner-bot", signal)).toEqual({ state: "unavailable" });
  expect(await f.session.check(second.id, "owner-bot", signal)).toEqual({ state: "pending" });
});

it("rejects a login URL that cannot safely fit in the QR code", async () => {
  const f = fixture(), signal = new AbortController().signal;
  f.request.mockResolvedValue(Response.json({ loginUrl: `https://zalo.me/${"a".repeat(2100)}`, zbsk: "private-session" }));
  expect(await f.session.begin("owner-bot", signal)).toEqual({ state: "unavailable" });
});
