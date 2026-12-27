// Modified for StartupBot.
import { createOTP } from "@better-auth/utils/otp";
import { base32 } from "@better-auth/utils/base32";
import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { checkBreach } from "../../startupbot-accounts/password";
import worker from "../../startupbot-accounts/index";
import { digest } from "../src/standalone-crypto";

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

async function call(path: string, data?: unknown, cookie = "", overrides = {}, requirePassword = false, bindings = {}) {
  const ctx = createExecutionContext();
  const headers = new Headers({ origin, "content-type": "application/json", ...overrides });
  if (cookie) headers.set("cookie", cookie);
  const req = new Request(origin + (path.startsWith("/v1/") ? path : "/api/auth/" + path), {
    method: data ? "POST" : "GET", headers, body: JSON.stringify(data),
  });
  const testEnv = { ...env, ...bindings, STARTUPBOT_REQUIRE_PASSWORD: requirePassword ? "on" : "", EMAIL: { async send(message: { text: string }) { messages.push(message.text); } } } as unknown as Env;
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
  const verified = await call("two-factor/verify-totp", { code }, cookie);
  expect(verified.status).toBe(200);
  const stored = JSON.stringify(await env.DB.prepare("SELECT * FROM sb_security").first());
  expect(stored).not.toContain(secret);
  expect(stored).not.toContain(backupCodes[0]);
  expect(stored).not.toContain(password);
  return { code, backupCodes, secret, verified };
}

describe("standalone account protection", () => {
  it.each([["public-mail-minute", 30], ["public-mail-hour", 300]] as const)(
    "a later signup from another source cannot detect account existence at the %s boundary",
    async (name, maximum) => {
      await signup();
      await expireCooldown();
      const key = await digest(env, "limit", name, "signup");
      const request = (address: string, ip: string) => call("email-otp/send-verification-otp",
        { email: address, type: "sign-in" }, "", { "CF-Connecting-IP": ip });
      const lastSlot = async (address: string, probe: string) => {
        messages.length = 0;
        await env.DB.prepare("INSERT OR REPLACE INTO sb_auth_limit VALUES (?,?,?)")
          .bind(key, maximum - 1, Date.now() + 600000).run();
        const first = await request(address, "192.0.2.1");
        const next = await request(probe, "192.0.2.2");
        expect(first.status).toBe(200);
        expect(next.status).toBe(429);
        return [await first.json(), await next.json()];
      };
      const known = await lastSlot(email, "one@example.test");
      expect(messages).toHaveLength(0);
      const unknown = await lastSlot("new@example.test", "two@example.test");
      expect(messages).toHaveLength(1);
      expect(known).toEqual(unknown);
    },
  );

  it("limits recovery by source regardless of eligibility and keeps other sources independent", async () => {
    await signup();
    await expireCooldown();
    messages.length = 0;
    const reset = (address: string, ip: string) => call("email-otp/request-password-reset",
      { email: address }, "", { "CF-Connecting-IP": ip });
    const sources = ["192.0.2.1", "192.0.2.2"];
    for (const ip of sources) {
      const key = await digest(env, "limit", "reset-source", ip);
      await env.DB.prepare("INSERT OR REPLACE INTO sb_auth_limit VALUES (?,?,?)")
        .bind(key, 29, Date.now() + 600000).run();
    }
    const unknown = await reset("unknown@example.test", sources[0]);
    expect(unknown.status).toBe(200);
    expect(messages).toHaveLength(0);
    const blocked = await reset(email, sources[0]);
    expect(blocked.status).toBe(429);
    const known = await reset(email, sources[1]);
    expect(known.status).toBe(200);
    expect(messages).toHaveLength(1);
    const decoy = await reset("unused@example.test", sources[1]);
    expect(decoy.status).toBe(429);
    expect(await blocked.json()).toEqual(await decoy.json());
    expect(await known.json()).toEqual(await unknown.json());
  });

  it("throttles resends, bounds attempts and rejects reused, expired and cross-origin codes", async () => {
    expect((await requestCode()).status).toBe(200);
    expect((await requestCode()).status).toBe(429);
    expect(messages).toHaveLength(1);
    const valid = otp();
    const wrong = valid === "12345678" ? "87654321" : "12345678";
    for (let n = 0; n < 5; n++) expect((await call("sign-in/email-otp", { email, otp: wrong })).status).toBe(401);
    expect((await call("sign-in/email-otp", { email, otp: valid })).status).toBe(401);
    await expireCooldown();
    expect((await requestCode()).status).toBe(200);
    expect(messages).toHaveLength(2);
    const freshCode = otp();
    const expired = await env.DB.prepare("UPDATE sb_challenge SET expires=0 WHERE attempts=0 AND expires>?").bind(Date.now()).run();
    expect(expired.meta.changes).toBe(1);
    expect((await call("sign-in/email-otp", { email, otp: freshCode })).status).toBe(401);
    expect((await call("sign-in/email-otp", { email, otp: freshCode }, "", { origin: "https://other.test" })).status).toBe(403);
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

  // Several real workerd authentication round trips can exceed five seconds on hosted runners.
  it("rejects replayed TOTP and consumes recovery codes exactly once, even on trusted devices", async () => {
    const cookie = await signup();
    const { code, backupCodes, verified } = await totpSetup(cookie);
    const res = await call("sign-in/email", { email, password }, cookie);
    const { challenge, challengeId } = await res.json<{ challenge: string; challengeId: string }>();
    expect(challenge).toBe("totp");
    expect((await call("two-factor/verify", { challengeId, code })).status).toBe(401);
    const attempts = await Promise.all([1, 2].map(() => call("two-factor/verify", { challengeId, code: backupCodes[0] })));
    expect(attempts.map(r => r.status).sort()).toEqual([200, 401]);
    const next = await beginLogin();
    expect((await call("two-factor/verify", { challengeId: next.challengeId, code: backupCodes[0] })).status).toBe(401);
    const replacement = await call("two-factor/generate-backup-codes", { password, code: backupCodes[1] }, cookies(verified));
    expect(replacement.status).toBe(200);
    const regenerated = await replacement.json<{ backupCodes: string[] }>();
    expect((await call("two-factor/disable", { password, code: backupCodes[2] }, cookies(replacement))).status).toBe(401);
    expect((await call("two-factor/disable", { password, code: regenerated.backupCodes[0] }, cookies(replacement))).status).toBe(200);
  }, 20_000);

  it("requires both factors for password recovery and revokes sessions, challenges, passkeys and schedules", async () => {
    const cookie = await signup();
    const { backupCodes, verified } = await totpSetup(cookie);
    const { challengeId } = await beginLogin();
    await env.DB.prepare("INSERT INTO sb_passkey SELECT 'k', id, x'11', 0, 0 FROM user").run();
    await env.DB.prepare("INSERT INTO mobile_schedule_sessions SELECT id, userId, 9999999999999 FROM session").run();
    await expireCooldown();
    expect((await call("email-otp/request-password-reset", { email })).status).toBe(200);
    const body = { email, otp: otp(), password: newPassword };
    expect((await call("email-otp/reset-password", body)).status).toBe(401);
    expect((await call("email-otp/reset-password", { ...body, code: backupCodes[0] })).status).toBe(200);
    expect((await call("security", undefined, cookies(verified))).status).toBe(401);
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
    const { backupCodes, secret, verified } = await totpSetup(cookie);
    const old = await beginLogin();
    await assign();
    expect((await call("security", undefined, cookies(verified))).status).toBe(401);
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

async function withRejectedWrite(on: string, action: () => Promise<Response>, ignore = false) {
  const fail = ignore ? "RAISE(IGNORE)" : "RAISE(ABORT, 'fixture write failure')";
  await env.DB.prepare(`CREATE TRIGGER fixture_fail BEFORE ${on} BEGIN SELECT ${fail}; END`).run();
  try {
    return await action();
  } finally {
    await env.DB.prepare("DROP TRIGGER fixture_fail").run();
  }
}

describe("transactional credential changes", () => {
  it.each([true, false])("preserves a signup code after a failed insert (legacy=%s)", async legacy => {
    expect((await requestCode()).status).toBe(200);
    const data = { email, otp: otp(), password: legacy ? undefined : password };
    const submit = () => call("sign-in/email-otp", data);
    await env.DB.prepare("UPDATE sb_challenge SET attempts=4").run();
    const failed = await withRejectedWrite(legacy ? "INSERT ON user" : "INSERT ON sb_security", submit);
    expect(failed.status).toBe(500);
    expect(await env.DB.prepare("SELECT 1 FROM user").first()).toBeNull();
    const replies = await Promise.all([submit(), submit()]);
    expect(replies.map(r => r.status).sort()).toEqual([200, 401]);
    expect(await env.DB.prepare("SELECT count(*) FROM session").first("count(*)")).toBe(1);
    expect(await env.DB.prepare("SELECT 1 FROM sb_challenge").first()).toBeNull();
  });

  it("keeps both the email OTP and final recovery code after a failed reset", async () => {
    const { backupCodes, verified } = await totpSetup(await signup());
    await env.DB.prepare("UPDATE sb_security SET backups=json_array(json_extract(backups,'$[0]'))").run();
    await expireCooldown();
    expect((await call("email-otp/request-password-reset", { email })).status).toBe(200);
    const data = { email, otp: otp(), password: newPassword, code: backupCodes[0] };
    const submit = () => call("email-otp/reset-password", data);
    await env.DB.prepare("UPDATE sb_challenge SET attempts=4").run();
    const failed = await withRejectedWrite("DELETE ON session", submit);
    expect(failed.status).toBe(500);
    expect((await call("security", undefined, cookies(verified))).status).toBe(200);
    const replies = await Promise.all([submit(), submit()]);
    expect(replies.map(r => r.status).sort()).toEqual([200, 401]);
    expect(await env.DB.prepare("SELECT backups FROM sb_security").first("backups")).toBe("[]");
    expect(await env.DB.prepare("SELECT 1 FROM sb_challenge").first()).toBeNull();
  });

  it.each(["change-password", "two-factor/generate-backup-codes", "two-factor/disable"])(
    "allows retry with the same factor when the guarded write loses for %s", async path => {
      const { backupCodes, verified } = await totpSetup(await signup());
      const data = path === "change-password"
        ? { currentPassword: password, newPassword, code: backupCodes[0] }
        : { password, code: backupCodes[0] };
      const submit = () => call(path, data, cookies(verified));
      const failed = await withRejectedWrite("UPDATE OF revision ON sb_security", submit, true);
      expect(failed.status).toBe(401);
      expect(await env.DB.prepare("SELECT count(*) FROM session").first("count(*)")).toBe(1);
      const retry = await submit();
      expect(retry.status).toBe(200);
      expect((await call("security", undefined, cookies(verified))).status).toBe(401);
      if (path !== "change-password") expect((await call("security", undefined, cookies(retry))).status).toBe(200);
    },
  );

  it("returns the committed result without a device cookie if optional trust storage fails", async () => {
    expect((await requestCode()).status).toBe(200);
    const signed = await withRejectedWrite("INSERT ON sb_trusted_device",
      () => call("sign-in/email-otp", { email, otp: otp(), password }));
    expect(signed.status).toBe(200);
    expect(cookies(signed)).not.toContain("__Host-startupbot-device");
    const { verified, backupCodes } = await totpSetup(cookies(signed));
    const disabled = await withRejectedWrite("INSERT ON sb_trusted_device",
      () => call("two-factor/disable", { password, code: backupCodes[0] }, cookies(verified)), true);
    expect(disabled.status).toBe(200);
    expect(cookies(disabled)).not.toContain("__Host-startupbot-device");
    const changed = await withRejectedWrite("INSERT ON sb_trusted_device",
      () => call("change-password", { currentPassword: password, newPassword }, cookies(disabled)));
    expect(changed.status).toBe(200);
    expect(cookies(changed)).toBe("");
    await expireCooldown();
    const login = await call("sign-in/email", { email, password: newPassword });
    expect(await login.json()).toMatchObject({ challenge: "email-otp" });
  });
});

describe("independent password challenges", () => {
  it("supports two pending TOTP prompts and spends a challenge and code together", async () => {
    const { backupCodes } = await totpSetup(await signup());
    const [one, two] = await Promise.all([beginLogin(), beginLogin()]);
    expect(one.challengeId).not.toBe(two.challengeId);
    const verify = (challengeId: string, code: string) => call("two-factor/verify", { challengeId, code });
    expect((await verify(one.challengeId, backupCodes[0])).status).toBe(200);
    expect((await verify(one.challengeId, backupCodes[1])).status).toBe(401);
    expect((await verify(two.challengeId, backupCodes[1])).status).toBe(200);
  });

  it("allows a second email login after cooldown without losing the first", async () => {
    await signup();
    await expireCooldown();
    const first = await beginLogin();
    const firstCode = otp();
    await expireCooldown();
    const second = await beginLogin();
    expect(messages).toHaveLength(3);
    expect((await call("two-factor/verify", { challengeId: first.challengeId, code: firstCode })).status).toBe(200);
    expect((await call("two-factor/verify", { challengeId: second.challengeId, code: otp() })).status).toBe(200);
  });
});

it("never reactivates an older persistent proof after MFA setup, code rotation or disable", async () => {
  async function grant(response: Response) {
    const authorization = "Bearer " + response.headers.get("set-auth-token");
    const issued = await call("/v1/mobile-schedule-proof", { afterLogout: true }, "", { authorization });
    expect(issued.status).toBe(200);
    return (await issued.json<{ proof: string }>()).proof;
  }
  async function active(proof: string) {
    const check = await call("/v1/mobile-schedule-proof/check", { proof });
    expect(check.status).toBe(200);
    return (await check.json<{ active: boolean }>()).active;
  }
  expect((await requestCode()).status).toBe(200);
  const signed = await call("sign-in/email-otp", { email, password, otp: otp() });
  const initial = await grant(signed);
  expect(await active(initial)).toBe(true);
  const { verified, backupCodes } = await totpSetup(cookies(signed));
  const enabled = await grant(verified);
  expect(await active(initial)).toBe(false);
  expect(await active(enabled)).toBe(true);
  const rotated = await call("two-factor/generate-backup-codes", { password, code: backupCodes[0] }, cookies(verified));
  expect(await active(enabled)).toBe(false);
  const replacement = await grant(rotated);
  expect(await active(enabled)).toBe(false);
  expect(await active(replacement)).toBe(true);
  const regenerated = await rotated.json<{ backupCodes: string[] }>();
  const disabled = await call("two-factor/disable", { password, code: regenerated.backupCodes[0] }, cookies(rotated));
  const final = await grant(disabled);
  expect(await active(replacement)).toBe(false);
  expect(await active(final)).toBe(true);
});

it("binds deletion intent to a signed-in session and receipt without creating another login", async () => {
  const cookie = await signup();
  const proof = "d".repeat(64);
  const request = "account-deletion/request-code";
  const verify = "account-deletion/verify-code";
  expect((await call(request, { proof })).status).toBe(401);
  expect((await call(request, { proof }, cookie)).status).toBe(200);
  expect(messages.at(-1)).toContain("account deletion");
  const code = otp();
  expect((await call(verify, { proof:"c".repeat(64), otp:code }, cookie)).status).toBe(401);
  expect((await call("sign-in/email-otp", { email, otp:code })).status).toBe(401);
  const result = await call(verify, { proof, otp:code }, cookie);
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ proof, verified:true, email });
  expect(result.headers.has("set-cookie")).toBe(false);
  expect(result.headers.has("set-auth-token")).toBe(false);
  expect((await call(verify, { proof, otp:code }, cookie)).status).toBe(401);
});

it("checks a deletion code only on the original session, including after TOTP enrollment", async () => {
  const { verified, backupCodes } = await totpSetup(await signup());
  const headers = { authorization:"Bearer " + verified.headers.get("set-auth-token") };
  const { challengeId } = await beginLogin();
  const other = await call("two-factor/verify", { challengeId, code:backupCodes[0] });
  expect(other.status).toBe(200);
  const proof = "f".repeat(64);
  const start = () => call("account-deletion/request-code", { proof }, "", headers);
  expect((await start()).status).toBe(200);
  const body = { proof, otp:otp() };
  expect((await start()).status).toBe(429);
  expect((await call("account-deletion/verify-code", body, cookies(other))).status).toBe(401);
  const results = await Promise.all([1, 2].map(() => call("account-deletion/verify-code", body, "", headers)));
  expect(results.map(result => result.status).sort()).toEqual([200, 401]);
  expect(await (await call("security", undefined, "", headers)).json()).toMatchObject({twoFactorEnabled:true});
});

async function legacy(path: "code" | "verify", body: unknown) {
  const { LegacySignIn } = await import("../../startupbot-accounts/legacy");
  const ctx = createExecutionContext();
  const testEnv = { ...env, EMAIL: { async send(m: {text: string}) { messages.push(m.text); } } } as unknown as Env;
  const res = await new LegacySignIn(ctx, testEnv).fetch(new Request("https://legacy.internal/" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  await waitOnExecutionContext(ctx);
  return res;
}

it("keeps invited sign-in independent of public OTP replacement and quota exhaustion", async () => {
  expect((await legacy("code", email)).status).toBe(403);
  await signup(true);
  expect((await legacy("code", email)).status).toBe(200);
  const code = otp();
  expect((await legacy("code", email)).status).toBe(429);
  expect((await call("sign-in/email-otp", {email, otp:code})).status).toBe(401);
  for (const status of [200, 200, 429]) {
    await expireCooldown();
    expect((await requestCode()).status).toBe(status);
  }
  const verify = () => legacy("verify", {email, otp:code});
  const results = await Promise.all([verify(), verify()]);
  expect(results.map(r => r.status).sort()).toEqual([200, 401]);
  expect(results.find(r => r.ok)?.headers.get("set-auth-token")).toBeTruthy();
  expect((await verify()).status).toBe(401);
  expect((await legacy("code", email)).status).toBe(200);
});

it("rejects pending private codes and new sends after password enrollment", async () => {
  const cookie = await signup(true);
  expect((await legacy("code", email)).status).toBe(200);
  const code = otp();
  expect((await call("set-password", {newPassword}, cookie)).status).toBe(200);
  expect((await legacy("verify", {email, otp:code})).status).toBe(401);
  expect((await legacy("code", email)).status).toBe(403);
  expect(messages).toHaveLength(2);
});

it.each(["signup", "login"])("exchanges native %s for a revocable chat-only device session", async flow => {
  const started = await call("/v1/device/start", { email });
  const { code, secret } = await started.json<{ code: string; secret: string }>();
  let verified: Response;
  if (flow === "signup") {
    expect((await call("email-otp/send-verification-otp", { email, type: "sign-in" }, "", {}, true)).status).toBe(200);
    expect((await call("/v1/device/poll", { code, secret })).status).toBe(202);
    verified = await call("sign-in/email-otp", { email, password, otp: otp() }, "", {}, true);
  } else {
    await signup();
    await expireCooldown();
    const { challengeId, challenge } = await beginLogin();
    expect(challenge).toBe("email-otp");
    verified = await call("two-factor/verify", { challengeId, code: otp() });
  }
  expect(verified.status).toBe(200);
  const profile = await verified.json<{ user: { email: string; emailVerified: boolean } }>();
  expect(profile.user).toMatchObject({ email, emailVerified: true });
  const signed = verified.headers.get("set-auth-token");
  expect(signed).toBeTruthy();
  const authority = { authorization: "Bearer " + signed };
  const approved = await call("/v1/device/approve", {code}, "", authority);
  expect(approved.status).toBe(200);
  expect(await approved.json()).toEqual({ok:true});
  const issued = await call("/v1/device/poll", {code, secret});
  expect(issued.status).toBe(200);
  const delegated = { authorization: "Bearer " + issued.headers.get("set-auth-token") };
  expect((await call("sign-out", {}, "", authority)).status).toBe(200);
  expect((await call("/v1/me", undefined, "", authority)).status).toBe(401);
  expect((await call("/v1/me", undefined, "", delegated)).status).toBe(200);
  expect((await call("/v1/device/approve", {code}, "", delegated)).status).toBe(403);
  expect((await call("/v1/device/poll", {code, secret})).status).toBe(410);
  expect((await call("sign-out", {}, "", delegated)).status).toBe(200);
  expect((await call("/v1/me", undefined, "", delegated)).status).toBe(401);
});

async function inviter() {
  await env.DB.prepare(`INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt)
    VALUES('ref-owner','','inviter@example.test',1,datetime('now'),datetime('now'))`).run();
  const owner = await env.DB.prepare("SELECT code FROM sb_friend_codes WHERE owner='ref-owner'").first<{code:string}>();
  return owner!.code;
}

async function expectReferral(ref: string, email: string) {
  const row = await env.DB.prepare(`SELECT j.code, j.notice FROM sb_friend_joins j
    JOIN user u ON u.id=j.buyer WHERE u.email=?`).bind(email).first();
  expect(row).toEqual({ code: ref, notice: "accepted" });
  expect(messages).toHaveLength(2);
  expect(messages[1]).toContain("•••on@example.test");
  expect(messages[1]).not.toContain(email);
}

it("binds web signup to the original invitation and sends just one masked receipt", async () => {
  // Deleted mailboxes retain their anti-abuse claim. Use distinct identities per registration.
  const email = "webperson@example.test";
  const ref = await inviter();
  expect((await call("email-otp/send-verification-otp", {email, type:"sign-in", ref})).status).toBe(200);
  const proof = {email, otp:otp(), password};
  for (const value of [undefined, "A123456780"]) {
    expect((await call("sign-in/email-otp", {...proof, ref:value})).status).toBe(401);
  }
  expect(await env.DB.prepare("SELECT buyer FROM sb_friend_joins").first()).toBeNull();
  expect((await call("sign-in/email-otp", {...proof, ref})).status).toBe(200);
  expect((await call("sign-in/email-otp", {...proof, ref})).status).toBe(401);
  await expectReferral(ref, email);
});

describe("native email sign-in", () => {
  async function start() {
    const response = await call("/v1/device/start", { email });
    const { code, secret } = await response.json<{ code: string; secret: string }>();
    return { email, device: code, secret };
  }

  const keys = { TURNSTILE_SITE_KEY: "fixture-key", TURNSTILE_SECRET: "fixture-secret" };
  function checked(path: string, body: unknown, requirePassword = false) {
    return call(path, body, "", { "x-startupbot-challenge": "proof" }, requirePassword, keys);
  }

  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
      if (String(url) !== "https://challenges.cloudflare.com/turnstile/v0/siteverify" ||
          options?.method !== "POST" || options.redirect !== "manual" ||
          String(options.body) !== "secret=fixture-secret&response=proof") throw new Error("Unexpected verification");
      return Response.json({ success: true, hostname: new URL(origin).hostname, action: "account" });
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(["mobile/send-code", "mobile/password"])("requires a verified native human check for %s", async path => {
    const body = { ...await start(), password };
    expect((await call(path, body)).status).toBe(503);
    expect((await call(path, body, "", {}, false, keys)).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
    for (const [hostname, action] of [["other.test", "account"], [new URL(origin).hostname, "other"]]) {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ success: true, hostname, action }));
      expect((await checked(path, body)).status).toBe(403);
    }
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 302 }));
    expect((await checked(path, body)).status).toBe(503);
    expect(messages).toHaveLength(0);
  });

  it.each([
    ["public-mail-minute", "signup", 30],
    ["public-mail-hour", "signup", 300],
    ["signup-source", "local", 30],
  ] as const)("shares %s capacity across browser and native requests", async (window, subject, ceiling) => {
    const device = await start();
    const bucket = await digest(env, "limit", window, subject);
    await env.DB.prepare("INSERT INTO sb_auth_limit(bucket,attempts,expires) VALUES(?,?,?)")
      .bind(bucket, ceiling - 1, Date.now() + 60_000).run();
    expect((await checked("mobile/send-code", device)).status).toBe(200);
    const browser = () => call("email-otp/send-verification-otp", { email: "browser@example.test", type: "sign-in" });
    expect((await browser()).status).toBe(429);
    expect(messages).toHaveLength(1);
    await env.DB.prepare("DELETE FROM sb_auth_limit").run();
    await env.DB.prepare("INSERT INTO sb_auth_limit(bucket,attempts,expires) VALUES(?,?,?)")
      .bind(bucket, ceiling - 1, Date.now() + 60_000).run();
    expect((await browser()).status).toBe(200);
    expect((await checked("mobile/send-code", device)).status).toBe(429);
    expect(messages).toHaveLength(2);
  });

  it("credits the original invitation only after native verification, never on replay", async () => {
    const ref = await inviter();
    const grant = await start();
    expect((await checked("mobile/send-code", { ...grant, ref })).status).toBe(200);
    const proof = { ...grant, otp: otp() };
    for (const value of [undefined, "A123456780"]) {
      expect((await call("mobile/confirm", { ...proof, ref:value })).status).toBe(401);
    }
    expect(await env.DB.prepare("SELECT buyer FROM sb_friend_joins").first()).toBeNull();
    expect((await call("mobile/confirm", { ...proof, ref })).status).toBe(200);
    expect((await call("mobile/confirm", { ...proof, ref })).status).toBe(410);
    await expectReferral(ref, email);
  });

  it("creates a verified chat account only after proof and grants one matching device", async () => {
    const first = await start();
    const other = await start();
    expect((await checked("mobile/send-code", { ...first, email: "other@example.test" })).status).toBe(410);
    expect(messages).toHaveLength(0);
    expect((await checked("mobile/send-code", first, true)).status).toBe(200);
    expect((await checked("mobile/send-code", first)).status).toBe(429);
    expect(messages).toHaveLength(1);
    const proof = otp();
    expect((await call("mobile/confirm", { ...other, otp: proof })).status).toBe(401);
    expect((await call("mobile/confirm", { ...first, otp: proof, secret: other.secret })).status).toBe(410);
    expect(await env.DB.prepare("SELECT id FROM user WHERE email=?").bind(email).first()).toBeNull();
    const approved = await call("mobile/confirm", { ...first, otp: proof }, "", {}, true);
    expect(approved.status).toBe(200);
    expect(approved.headers.has("set-auth-token")).toBe(false);
    expect(approved.headers.has("set-cookie")).toBe(false);
    expect((await call("mobile/confirm", { ...first, otp: proof })).status).toBe(410);
    const poll = { code: first.device, secret: first.secret };
    expect((await call("/v1/device/poll", poll)).status).toBe(200);
    expect((await call("/v1/device/poll", poll)).status).toBe(410);
    expect((await call("/v1/device/poll", { code: other.device, secret: other.secret })).status).toBe(202);
    expect(await env.DB.prepare("SELECT * FROM sb_security").first()).toBeNull();
    await expireCooldown();
    expect((await checked("mobile/send-code", other)).status).toBe(200);
    expect((await call("mobile/confirm", { ...other, otp: otp() })).status).toBe(200);
  });

  it("accepts either proof for chat and requires the enrolled authenticator on both paths", async () => {
    const cookie = await signup();
    const device = await start();
    expect((await checked("mobile/password", { ...device, password: newPassword })).status).toBe(401);
    expect((await checked("mobile/password", { ...device, password })).status).toBe(200);
    const { backupCodes } = await totpSetup(cookie);
    const next = await start();
    await expireCooldown();
    expect((await checked("mobile/send-code", next)).status).toBe(200);
    const protectedBody = { ...next, otp: otp() };
    expect(await (await call("mobile/confirm", protectedBody)).json()).toEqual({ challenge: "totp" });
    expect((await call("mobile/confirm", { ...protectedBody, code: "invalid" })).status).toBe(401);
    expect((await call("/v1/device/poll", { code: next.device, secret: next.secret })).status).toBe(202);
    expect((await call("mobile/confirm", { ...protectedBody, code: backupCodes[0] })).status).toBe(200);
    const third = { ...await start(), password };
    expect(await (await checked("mobile/password", third)).json()).toEqual({ challenge: "totp" });
    expect((await checked("mobile/password", { ...third, code: backupCodes[0] })).status).toBe(401);
    expect((await checked("mobile/password", { ...third, code: backupCodes[1] })).status).toBe(200);
  });

  it("never approves a stale code after credential changes", async () => {
    const cookie = await signup();
    const device = await start();
    await expireCooldown();
    expect((await checked("mobile/send-code", device)).status).toBe(200);
    const proof = otp();
    await totpSetup(cookie);
    expect((await call("mobile/confirm", { ...device, otp: proof })).status).toBe(401);
  });
});

it("web enrollment previews a QR but requires this session, password and a fresh authenticator code before activation",async()=>{
  const cookie=await signup();
  const web={"x-startupbot-web":"1"};
  const {viewId}=await (await call("security",undefined,cookie,web)).json<{viewId:string}>();
  const prepare=(session:string)=>call("two-factor/prepare",{viewId},session,web);
  expect((await call("two-factor/prepare",{viewId:"old"},cookie,web)).status).toBe(409);
  expect((await prepare("")).status).toBe(403);
  expect((await call("two-factor/prepare",{},cookie)).status).toBe(403);
  const preview=await prepare(cookie);
  expect(preview.status).toBe(200);
  expect(preview.headers.get("cache-control")).toContain("no-store");
  const data=await preview.json<{qr:string;secret:string;challengeId:string}>();
  expect(data.qr).toMatch(/^iVBORw0KGgo/);
  expect(Object.keys(data).sort()).toEqual(["challengeId","qr","secret"]);
  const state=await env.DB.prepare("SELECT totp,backups,pendingBackups,pendingTotp FROM sb_security").first();
  expect(state).toMatchObject({totp:null,backups:null,pendingBackups:null});
  expect(JSON.stringify(state)).not.toContain(data.secret);
  const token=createOTP(new TextDecoder().decode(base32.decode(data.secret)));
  const code=await token.totp();
  const input={challengeId:data.challengeId,code,saved:true};
  const confirm=(payload:object)=>call("two-factor/confirm",payload,cookie,web);
  expect((await call("two-factor/verify-totp",{code},cookie,web)).status).toBe(401);
  expect((await confirm({challengeId:data.challengeId,password,code})).status).toBe(400);
  expect((await confirm({...input,password,saved:false})).status).toBe(400);
  expect((await confirm({...input,password,saved:"true"})).status).toBe(400);
  expect((await confirm(input)).ok).toBe(false);
  expect((await confirm({...input,password:"incorrect"})).ok).toBe(false);
  expect((await confirm({...input,password,challengeId:"a".repeat(40)})).ok).toBe(false);
  expect((await confirm({...input,password,code:"no-code"})).ok).toBe(false);
  expect((await (await call("security",undefined,cookie)).json())).toMatchObject({twoFactorEnabled:false});
  const success=await confirm({...input,password,code:await token.totp()});
  expect(success.status).toBe(200);
  const result=await success.json<{backupCodes:string[];viewId:string}>();
  expect(result.viewId).toBeTruthy();
  expect(result.viewId).not.toBe(viewId);
  expect(result.backupCodes).toHaveLength(10);
  expect(result).not.toHaveProperty("qr");
  expect(result).not.toHaveProperty("secret");
  expect(success.headers.has("set-auth-token")).toBe(false);
  const signed=cookies(success);
  expect(await (await call("security",undefined,signed,web)).json()).toMatchObject({twoFactorEnabled:true,viewId:result.viewId});
  expect((await prepare(signed)).ok).toBe(false);
  expect((await prepare(cookie)).ok).toBe(false);
  expect((await confirm({...input,password})).ok).toBe(false);
},30000);
