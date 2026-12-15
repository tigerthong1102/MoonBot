import { createOTP } from "@better-auth/utils/otp";
import { base32 } from "@better-auth/utils/base32";
import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkBreach } from "../../startupbot-accounts/password";
import worker from "../../startupbot-accounts/index";

const origin = "https://auth.openmausbot.test";
const email = "person@example.test";
const password = "only a fixture password";
const newPassword = "also a fixture password";
const messages: string[] = [];

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_STANDALONE_MIGRATIONS);
});
beforeEach(async () => {
  messages.length = 0;
  await env.DB.batch([env.DB.prepare("DELETE FROM sb_auth_limit"), env.DB.prepare("DELETE FROM sb_challenge")]);
});

async function call(path: string, data?: unknown, cookie = "", overrides = {}, requirePassword = false) {
  const ctx = createExecutionContext();
  const headers = new Headers({ origin, "content-type": "application/json", ...overrides });
  if (cookie) headers.set("cookie", cookie);
  const req = new Request(origin + "/api/auth/" + path, {
    method: data ? "POST" : "GET", headers, body: JSON.stringify(data),
  });
  const testEnv = { ...env, STARTUPBOT_REQUIRE_PASSWORD: requirePassword ? "on" : "", EMAIL: { async send(message: { text: string }) { messages.push(message.text); } } } as unknown as Env;
  const res = await worker.fetch(req, testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

function otp() {
  const code = messages.at(-1)?.match(/\d{8}/)?.[0];
  if (!code) throw new Error("Missing fixture email");
  return code;
}

async function requestCode() {
  return call("email-otp/send-verification-otp", { email, type: "sign-in" });
}

function cookies(res: Response) {
  return res.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
}

async function signup(legacy = false) {
  expect((await requestCode()).status).toBe(200);
  const res = await call("sign-in/email-otp", { email, otp: otp(), password: legacy ? undefined : password });
  expect(res.status).toBe(200);
  return cookies(res);
}

async function expireCooldown() {
  await env.DB.prepare("UPDATE sb_auth_limit SET expires=expires-60000").run();
}

async function beginLogin() {
  const res = await call("sign-in/email", { email, password });
  expect(res.headers.has("set-auth-token")).toBe(false);
  expect(res.headers.has("set-cookie")).toBe(false);
  expect(res.status).toBe(200);
  return res.json<{ challenge: string; challengeId: string }>();
}

async function totpSetup(cookie: string) {
  const res = await call("two-factor/enable", { password }, cookie);
  expect(res.status).toBe(200);
  const { totpURI, backupCodes } = await res.json<{ totpURI: string; backupCodes: string[] }>();
  const secret = new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get("secret")!));
  const code = await createOTP(secret).totp();
  expect((await call("two-factor/verify-totp", { code }, cookie)).status).toBe(200);
  const stored = JSON.stringify(await env.DB.prepare("SELECT * FROM sb_security").first());
  expect(stored).not.toContain(secret);
  expect(stored).not.toContain(backupCodes[0]);
  expect(stored).not.toContain(password);
  return { code, backupCodes, secret };
}

describe("standalone account protection", () => {
  it("throttles resends, bounds attempts and rejects reused, expired and cross-origin codes", async () => {
    expect((await requestCode()).status).toBe(200);
    expect((await requestCode()).status).toBe(429);
    expect(messages).toHaveLength(1);
    const valid = otp();
    const wrong = valid === "12345678" ? "87654321" : "12345678";
    for (let n = 0; n < 5; n++) expect((await call("sign-in/email-otp", { email, otp: wrong })).status).toBe(401);
    expect((await call("sign-in/email-otp", { email, otp: valid })).status).toBe(401);
    await expireCooldown();
    await requestCode();
    await env.DB.prepare("UPDATE sb_challenge SET expires=0").run();
    expect((await call("sign-in/email-otp", { email, otp: otp() })).status).toBe(401);
    expect((await call("sign-in/email-otp", { email, otp: otp() }, "", { origin: "https://other.test" })).status).toBe(403);
  });

  it("requires a password after enrollment and verifies a new device before issuing a session", async () => {
    const cookie = await signup();
    expect(cookie).toContain("__Host-startupbot-device=");
    expect((await call("sign-in/email-otp", { email, otp: otp() })).status).toBe(401);
    expect((await call("sign-in/email", { email, password: "wrong" }, cookie)).status).toBe(401);
    const known = await call("sign-in/email", { email, password }, cookie);
    expect(known.headers.has("set-auth-token")).toBe(true);
    await expireCooldown();
    const { challenge, challengeId } = await beginLogin();
    expect(challenge).toBe("email-otp");
    const code = otp();
    expect((await call("sign-in/email-otp", { email, otp: code })).status).toBe(401);
    const replies = await Promise.all([1, 2].map(() => call("two-factor/verify", { challengeId, code })));
    expect(replies.map(r => r.status).sort()).toEqual([200, 401]);
    const accepted = replies.find(r => r.ok)!;
    expect(accepted.headers.getSetCookie().join()).toContain("HttpOnly");
    const status = await call("security", undefined, cookies(accepted));
    expect(await status.json()).toMatchObject({ hasPassword: true, twoFactorEnabled: false });
    await expireCooldown();
    expect((await requestCode()).status).toBe(200);
    expect(messages).toHaveLength(2);
  });

  it("lets a fresh legacy OTP session enroll once, revoking prior sessions", async () => {
    const cookie = await signup(true);
    expect(await (await call("security", undefined, cookie)).json()).toMatchObject({ hasPassword: false });
    const res = await call("set-password", { newPassword }, cookie);
    expect(res.status).toBe(200);
    expect((await call("security", undefined, cookie)).status).toBe(401);
    expect((await call("set-password", { newPassword }, cookies(res))).status).toBe(400);
  });

  it("rejects replayed TOTP and consumes recovery codes exactly once, even on trusted devices", async () => {
    const cookie = await signup();
    const { code, backupCodes } = await totpSetup(cookie);
    const res = await call("sign-in/email", { email, password }, cookie);
    const { challenge, challengeId } = await res.json<{ challenge: string; challengeId: string }>();
    expect(challenge).toBe("totp");
    expect((await call("two-factor/verify", { challengeId, code })).status).toBe(401);
    const attempts = await Promise.all([1, 2].map(() => call("two-factor/verify", { challengeId, code: backupCodes[0] })));
    expect(attempts.map(r => r.status).sort()).toEqual([200, 401]);
    const next = await beginLogin();
    expect((await call("two-factor/verify", { challengeId: next.challengeId, code: backupCodes[0] })).status).toBe(401);
    const replacement = await call("two-factor/generate-backup-codes", { password, code: backupCodes[1] }, cookie);
    expect(replacement.status).toBe(200);
    const regenerated = await replacement.json<{ backupCodes: string[] }>();
    expect((await call("two-factor/disable", { password, code: backupCodes[2] }, cookie)).status).toBe(401);
    expect((await call("two-factor/disable", { password, code: regenerated.backupCodes[0] }, cookie)).status).toBe(200);
  });

  it("requires both factors for password recovery and revokes sessions, challenges, passkeys and schedules", async () => {
    const cookie = await signup();
    const { backupCodes } = await totpSetup(cookie);
    const { challengeId } = await beginLogin();
    await env.DB.prepare("INSERT INTO sb_passkey SELECT 'k', id, x'11', 0, 0 FROM user").run();
    await env.DB.prepare("INSERT INTO mobile_schedule_sessions SELECT id, userId, 9999999999999 FROM session").run();
    await expireCooldown();
    expect((await call("email-otp/request-password-reset", { email })).status).toBe(200);
    const body = { email, otp: otp(), password: newPassword };
    expect((await call("email-otp/reset-password", body)).status).toBe(401);
    expect((await call("email-otp/reset-password", { ...body, code: backupCodes[0] })).status).toBe(200);
    expect((await call("security", undefined, cookie)).status).toBe(401);
    expect((await call("two-factor/verify", { challengeId, code: backupCodes[1] })).status).toBe(401);
    expect(await env.DB.prepare("SELECT * FROM sb_passkey").first()).toBeNull();
    expect(await env.DB.prepare("SELECT * FROM mobile_schedule_sessions").first()).toBeNull();
    expect((await call("sign-in/email", { email, password })).status).toBe(401);
    expect(await (await call("sign-in/email", { email, password: newPassword })).json()).toMatchObject({ challenge: "totp" });
  });

  it("protects security changes from delegated sessions and enforces the current password", async () => {
    const cookie = await signup();
    const data = { currentPassword: password, newPassword };
    await env.DB.prepare("INSERT INTO sb_device_session SELECT id FROM session").run();
    expect((await call("change-password", data, cookie)).status).toBe(403);
    await env.DB.prepare("DELETE FROM sb_device_session").run();
    expect((await call("change-password", { ...data, currentPassword: "wrong" }, cookie)).status).toBe(401);
    expect((await call("change-password", data, cookie)).status).toBe(200);
    expect((await call("security", undefined, cookie)).status).toBe(401);
  });
});

describe("trusted browsers and issuer compatibility", () => {
  it("requires 15-character signup on the hosted flow and conceals tokens in browser responses", async () => {
    const headers = { "x-startupbot-web": "1" };
    await requestCode();
    const data = { email, otp: otp() };
    expect((await call("sign-in/email-otp", data, "", headers)).status).toBe(400);
    for (const weak of ["short", "123456789012345", "password123456789"]) {
      const res = await call("sign-in/email-otp", { ...data, password: weak }, "", headers);
      expect(await res.json()).toEqual({ error: "weak_password" });
    }
    const signed = await call("sign-in/email-otp", { ...data, password }, "", headers);
    const cookie = cookies(signed);
    expect(signed.headers.has("set-auth-token")).toBe(false);
    expect(await signed.json()).not.toHaveProperty("token");
    const me = await call("get-session", undefined, cookie, headers);
    expect(me.headers.has("set-auth-token")).toBe(false);
    expect(await me.json()).toMatchObject({ user: { email }, session: { userId: expect.any(String) } });
    const list = await call("list-sessions", undefined, cookie, headers);
    expect(await list.text()).not.toContain('"token"');
    const devices = await (await call("trusted-devices", undefined, cookie)).json<{devices:{id:string}[]}>();
    expect(devices.devices).toHaveLength(1);
    expect(await (await call("trusted-devices", { id: devices.devices[0].id }, cookie)).json()).toEqual({ success: true });
    await expireCooldown();
    const login = await call("sign-in/email", { email, password }, cookie);
    expect(await login.json()).toMatchObject({ challenge: "email-otp" });
  });

  it("preserves signed bearer and JSON session shape for gateway clients", async () => {
    await requestCode();
    const signed = await call("sign-in/email-otp", { email, otp: otp() });
    const authorization = "Bearer " + signed.headers.get("set-auth-token");
    const profile = await signed.json<{ user: { id: string }; token: string }>();
    expect(profile.token).toBeTruthy();
    const me = await call("get-session", undefined, "", { authorization });
    expect(await me.json()).toMatchObject({ user: { email, emailVerified: true }, session: {
      userId: profile.user.id, id: expect.any(String), expiresAt: expect.any(String),
    } });
    const list = await call("list-sessions", undefined, "", { authorization });
    expect(await list.json()).toMatchObject([{ token: profile.token }]);
  });

  it("only sends a padded five-hex prefix when enabled and fails closed on malformed results", async () => {
    const enabled = { ...env, STARTUPBOT_PWNED_PASSWORDS: "on" };
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(password))),
      n => n.toString(16).padStart(2, "0")).join("").toUpperCase();
    const padding = ("0".repeat(35) + ":0\r\n").repeat(799);
    const mock = (count: number): typeof fetch => async (url, options) => {
      expect(url).toBe("https://api.pwnedpasswords.com/range/" + hash.slice(0, 5));
      expect(new Headers(options?.headers).get("Add-Padding")).toBe("true");
      expect(options?.redirect).toBe("manual");
      expect(options?.body).toBeUndefined();
      return new Response(padding + hash.slice(5) + ":" + count);
    };
    await expect(checkBreach(env, password, async () => { throw new Error(); })).resolves.toBeUndefined();
    await expect(checkBreach(enabled, password, mock(0))).resolves.toBeUndefined();
    await expect(checkBreach(enabled, password, mock(1))).rejects.toMatchObject({ code: "weak_password" });
    await expect(checkBreach(enabled, password, async () => Response.redirect("https://other.test/")))
      .rejects.toMatchObject({ code: "password_check_unavailable" });
    await expect(checkBreach(enabled, password, async () => new Response("truncated")))
      .rejects.toMatchObject({ code: "password_check_unavailable" });
  });
});

describe("issuer policy", () => {
  it("requires a password on first signup without depending on a web header", async () => {
    await requestCode();
    const data = { email, otp: otp() };
    const denied = await call("sign-in/email-otp", data, "", {}, true);
    expect(await denied.json()).toEqual({ error: "password_required" });
    expect(await env.DB.prepare("SELECT id FROM user").first()).toBeNull();
    expect((await call("sign-in/email-otp", { ...data, password }, "", {}, true)).status).toBe(200);
  });

  it("permits legacy OTP only until password enrollment when the flag is on", async () => {
    await signup(true);
    await expireCooldown();
    await requestCode();
    const legacy = await call("sign-in/email-otp", { email, otp: otp() }, "", {}, true);
    expect(legacy.status).toBe(200);
    await expireCooldown();
    await requestCode();
    const outstanding = otp();
    const enrolled = await call("set-password", { newPassword }, cookies(legacy));
    expect(enrolled.status).toBe(200);
    expect((await call("sign-in/email-otp", { email, otp: outstanding }, "", {}, true)).status).toBe(401);
  });


  it("requires enrolled MFA, revokes old sessions on assignment and prevents downgrade", async () => {
    const cookie = await signup();
    const assign = () => env.DB.prepare("INSERT INTO sb_require_mfa SELECT id FROM user").run();
    await expect(assign()).rejects.toThrow(/totp_enrollment_required/);
    const { backupCodes, secret } = await totpSetup(cookie);
    const old = await beginLogin();
    await assign();
    expect((await call("security", undefined, cookie)).status).toBe(401);
    expect((await call("two-factor/verify", { challengeId: old.challengeId, code: backupCodes[0] })).status).toBe(401);
    const { challengeId, challenge } = await beginLogin();
    expect(challenge).toBe("totp");
    const code = await createOTP(secret).hotp(Math.floor(Date.now() / 30_000) + 1);
    const signed = await call("two-factor/verify", { challengeId, code });
    expect(signed.status).toBe(200);
    const fresh = cookies(signed);
    expect(await (await call("security", undefined, fresh)).json()).toMatchObject({ twoFactorRequired: true });
    const disable = await call("two-factor/disable", { password, code: backupCodes[1] }, fresh);
    expect(disable.status).toBe(403);
    expect(await disable.json()).toEqual({ error: "mfa_required" });
    await expect(env.DB.prepare("UPDATE sb_security SET totp=NULL").run()).rejects.toThrow(/mfa_required/);
  });

  it("steps up a remembered browser on an agent change or three failed password attempts", async () => {
    const cookie = await signup();
    await expireCooldown();
    const changed = await call("sign-in/email", { email, password }, cookie, { "user-agent": "new browser" });
    expect(await changed.json()).toMatchObject({ challenge: "email-otp" });
    for (let i = 0; i < 2; i++) {
      expect((await call("sign-in/email", { email, password: "wrong" })).status).toBe(401);
    }
    const second = await call("sign-in/email", { email, password }, cookie);
    expect(second.headers.has("set-auth-token")).toBe(true);
    expect((await call("sign-in/email", { email, password: "wrong" })).status).toBe(401);
    await expireCooldown();
    const third = await call("sign-in/email", { email, password }, cookie);
    expect(await third.json()).toMatchObject({ challenge: "email-otp" });
    expect(third.headers.has("set-auth-token")).toBe(false);
  });
});
