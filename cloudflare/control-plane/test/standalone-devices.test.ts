import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, it, expect } from "vitest";
import worker from "../../startupbot-accounts";
import { createAuth } from "../src/auth";
import { issueSession } from "../src/standalone-session";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_STANDALONE_MIGRATIONS);
});
const origin = env.BETTER_AUTH_URL;
const email = "founder@example.com";
const cookie = (res: Response) => res.headers.get("set-cookie")!.split(";")[0];
async function call(path: string, body?: object, jar = "", extra: Record<string, string> = {}) {
  const ctx = createExecutionContext();
  const request = new Request(origin + path, {
    method: body ? "POST" : "GET",
    headers: { origin, cookie: jar, "content-type": "application/json", ...extra },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
async function fixture() {
  const ctx = createExecutionContext();
  const auth = createAuth(
    env,
    ctx,
    { authBaseURL: origin, allowedOrigins: new Set([origin]), emailFrom: env.EMAIL_FROM },
    "test",
    "StartupBot",
  );
  const { internalAdapter } = await auth.$context;
  const user = await internalAdapter.createUser(
    { email, emailVerified: true, name: "Founder", image: null },
    { method: "email-otp" },
  );
  await env.DB.prepare("INSERT INTO sb_security (userId,password,revision) VALUES (?,?,?)")
    .bind(user.id, "test-only", crypto.randomUUID())
    .run();
  const login = await issueSession(new Request(origin), auth, user.id);
  await waitOnExecutionContext(ctx);
  return { jar: cookie(login), user };
}
it("only exchanges an approved matching email once and revokes delegated sessions and grants", async () => {
  const { jar, user } = await fixture();
  const start = async (address: string) =>
    (await call("/v1/device/start", { email: address })).json<{ code: string; secret: string }>();
  const attempt = await start(email);
  const { code } = attempt;
  expect(code).toMatch(/^[0-9A-F]{10}$/);
  expect((await call("/v1/device/poll", attempt)).status).toBe(202);
  expect((await call("/v1/device/approve", { code }, jar, { origin: "https://other.example" })).status).toBe(403);
  expect((await call("/v1/device/approve", { code: (await start("someone@example.com")).code }, jar)).status).toBe(
    410,
  );
  expect((await call("/v1/device/approve", { code }, jar)).status).toBe(200);
  expect((await call("/v1/device/poll", { code, secret: "0".repeat(64) })).status).toBe(410);
  const polls = await Promise.all([call("/v1/device/poll", attempt), call("/v1/device/poll", attempt)]);
  expect(polls.filter((r) => r.ok)).toHaveLength(1);
  const approved = polls.find((r) => r.ok)!;
  const authorization = "Bearer " + approved.headers.get("set-auth-token");
  expect((await call("/v1/me", undefined, "", { authorization })).status).toBe(200);
  expect((await call("/v1/passkey/register-options", {}, cookie(approved))).status).toBe(403);
  expect((await call("/v1/device/poll", attempt)).status).toBe(410);
  const { sessions } = await (
    await call("/v1/sessions", undefined, jar)
  ).json<{ sessions: { id: string; current: boolean }[] }>();
  expect(sessions).toHaveLength(2);
  expect(JSON.stringify(sessions)).not.toContain("token");
  const id = sessions.find((s) => !s.current)!.id;
  await env.DB.prepare("INSERT INTO mobile_schedule_sessions VALUES(?,?,?)")
    .bind(id, user.id, Date.now() + 10000)
    .run();
  expect((await call("/v1/sessions", { id }, jar)).status).toBe(200);
  expect((await call("/v1/me", undefined, "", { authorization })).status).toBe(401);
  expect(
    await env.DB.prepare("SELECT 1 FROM mobile_schedule_sessions WHERE session_id=?").bind(id).first(),
  ).toBeNull();
});
it("binds passkey options to the browser and consumes even failed challenges", async () => {
  const { jar } = await fixture();
  const res = await call("/v1/passkey/register-options", {}, jar);
  expect(res.status).toBe(200);
  const first = await res.json<{ challenge: string }>();
  expect(first).toMatchObject({
    rp: { id: new URL(origin).hostname },
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  const count = () => env.DB.prepare("SELECT count(*) n FROM sb_ceremony WHERE sessionId IS NOT NULL").first("n");
  const invalid = (challenge: string) => ({
    id: "invalid", response: { clientDataJSON: Buffer.from(JSON.stringify({challenge})).toString("base64url") },
  });
  expect((await call("/v1/passkey/register", invalid(first.challenge), jar)).status).toBe(400);
  expect(await count()).toBe(1);
  const other = await call("/v1/passkey/register-options", {}, jar);
  const second = await other.json<{ challenge: string }>();
  const cookies = [jar, cookie(other), cookie(res)].join("; ");
  expect(await count()).toBe(2);
  expect((await call("/v1/passkey/register", invalid(first.challenge), cookies)).status).toBe(400);
  expect(await count()).toBe(1);
  expect((await call("/v1/passkey/register", invalid(first.challenge), cookies)).status).toBe(400);
  expect(await count()).toBe(1);
  expect((await call("/v1/passkey/register", invalid(second.challenge), cookies)).status).toBe(400);
  expect(await count()).toBe(0);
});

it("registers an ES256 passkey, verifies a signed assertion, rejects replay and removes it", async () => {
  const { jar, user } = await fixture();
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const xy = new Uint8Array(await crypto.subtle.exportKey("raw", key.publicKey)).slice(1);
  const id = crypto.getRandomValues(new Uint8Array(32));
  const bytes = (s: string) => new TextEncoder().encode(s);
  const sha = async (b: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
  const encode = (b: Uint8Array) => Buffer.from(b).toString("base64url");
  const rpHash = await sha(bytes(new URL(origin).hostname));
  const register = await call("/v1/passkey/register-options", {}, jar);
  const create = await register.json<{ challenge: string }>();
  // COSE EC2 public key, then authenticator data and CBOR "none" attestation.
  const cose = [0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32, ...xy.slice(0, 32), 0x22, 0x58, 32, ...xy.slice(32)];
  const data = [...rpHash, 0x45, 0, 0, 0, 0, ...new Uint8Array(16), 0, id.length, ...id, ...cose];
  const attestation = new Uint8Array([
    0xa3,
    0x63,
    ...bytes("fmt"),
    0x64,
    ...bytes("none"),
    0x67,
    ...bytes("attStmt"),
    0xa0,
    0x68,
    ...bytes("authData"),
    0x58,
    data.length,
    ...data,
  ]);
  const descriptor = { id: encode(id), rawId: encode(id), type: "public-key", clientExtensionResults: {} };
  const added = await call(
    "/v1/passkey/register",
    {
      ...descriptor,
      response: {
        clientDataJSON: encode(
          bytes(JSON.stringify({ type: "webauthn.create", origin, challenge: create.challenge })),
        ),
        attestationObject: encode(attestation),
        transports: ["internal"],
      },
    },
    jar + "; " + cookie(register),
  );
  expect(added.status).toBe(200);
  async function assertion(flags: number) {
    const options = await call("/v1/passkey/login-options", {});
    const { challenge } = await options.json<{ challenge: string }>();
    const client = bytes(JSON.stringify({ type: "webauthn.get", origin, challenge }));
    const authData = new Uint8Array([...rpHash, flags, 0, 0, 0, 1]);
    const raw = new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key.privateKey,
        new Uint8Array([...authData, ...(await sha(client))]),
      ),
    );
    const integer = (part: Uint8Array) => {
      while (part.length > 1 && part[0] === 0) part = part.slice(1);
      const positive = part[0] >= 128 ? [0, ...part] : [...part];
      return [2, positive.length, ...positive];
    };
    const der = [...integer(raw.slice(0, 32)), ...integer(raw.slice(32))];
    const payload = {
      ...descriptor,
      response: {
        clientDataJSON: encode(client),
        authenticatorData: encode(authData),
        userHandle: encode(bytes(user.id)),
        signature: encode(new Uint8Array([0x30, der.length, ...der])),
      },
    };
    return () => call("/v1/passkey/login", payload, cookie(options), { "x-startupbot-web": "1" });
  }
  expect((await (await assertion(1))()).status).toBe(400);
  const login = await assertion(5);
  const authenticated = await login();
  expect(authenticated.status).toBe(200);
  expect(authenticated.headers.get("set-auth-token")).toBeNull();
  expect(await authenticated.json()).not.toHaveProperty("token");
  expect((await call("/api/auth/security", undefined, cookie(authenticated))).status).toBe(200);
  expect((await login()).status).toBe(400);
  expect((await call("/v1/passkey/remove", { id: encode(id) }, jar)).status).toBe(200);
  expect(await (await call("/v1/passkey/list", undefined, jar)).json()).toEqual({ passkeys: [] });
});

it("keeps mandatory verification closed if deployment loses the widget configuration", async () => {
  for (const bindings of [{}, { TURNSTILE_SITE_KEY: "site" }, { TURNSTILE_SECRET: "secret" }]) {
    const settings = { ...env, STARTUPBOT_REQUIRE_TURNSTILE: "on", ...bindings };
    const page = await worker.fetch(new Request(origin + "/account"), settings, createExecutionContext());
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('data-verification-unavailable="true"');
    const options = new Request(origin + "/v1/passkey/login-options", {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}",
    });
    expect((await worker.fetch(options, settings, createExecutionContext())).status).toBe(200);
    for (const path of ["email-otp/send-verification-otp", "email-otp/request-password-reset", "sign-in/email"]) {
      const req = new Request(origin + "/api/auth/" + path, { method: "POST" });
      expect((await worker.fetch(req, settings, createExecutionContext())).status).toBe(503);
    }
    const me = await worker.fetch(new Request(origin + "/v1/me"), settings, createExecutionContext());
    expect(me.status).toBe(401);
  }
});

it("guards both signup and password login when Turnstile is configured", async () => {
  const { checkTurnstile } = await import("../../startupbot-accounts/turnstile");
  const settings = { ...env, TURNSTILE_SITE_KEY: "public-test-key", TURNSTILE_SECRET: "fixture-secret" };
  const page = await worker.fetch(new Request(origin + "/account"), settings, createExecutionContext());
  const html = await page.text();
  expect(html).toContain("public-test-key");
  expect(html).not.toContain("fixture-secret");
  expect(page.headers.get("content-security-policy")).toContain("frame-src https://challenges.cloudflare.com");
  for (const endpoint of [
    "email-otp/send-verification-otp",
    "email-otp/request-password-reset",
    "sign-in/email",
  ]) {
    const url = origin + "/api/auth/" + endpoint;
    const req = new Request(url, { method: "POST", headers: { "x-startupbot-challenge": "test" } });
    await expect(checkTurnstile(new Request(url, { method: "POST" }), settings)).rejects.toMatchObject({
      status: 403,
    });
    const verify = (hostname: string) =>
      checkTurnstile(req, settings, async (_url, options) => {
        expect(options?.redirect).toBe("manual");
        return Response.json({ success: true, hostname, action: "account" });
      });
    await expect(checkTurnstile(req, settings, async () => Response.redirect("https://other.test/")))
      .rejects.toMatchObject({ status: 503 });
    await expect(verify("other.example")).rejects.toMatchObject({ status: 403 });
    await expect(verify(new URL(origin).hostname)).resolves.toBeUndefined();
  }
});

it("keeps the verified identity stable from first browser enrollment through app reopen", async () => {
  const inbox: string[] = [];
  const issuer = {
    ...env,
    STARTUPBOT_REQUIRE_PASSWORD: "on",
    EMAIL: {
      async send({ text }: { text: string }) {
        inbox.push(text);
      },
    },
  } as unknown as Env;
  async function web(path: string, body: object, jar = "") {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(origin + path, {
        method: "POST",
        headers: { origin, "content-type": "application/json", "x-startupbot-web": "1", cookie: jar },
        body: JSON.stringify(body),
      }),
      issuer,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return res;
  }
  const email = "signup-device@example.com";
  const password = "A unique test passphrase for this fixture";
  const grant = await (await call("/v1/device/start", { email })).json<{ code: string; secret: string }>();
  expect((await web("/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" })).status).toBe(200);
  expect(inbox).toHaveLength(1);
  expect(inbox[0]).toContain("Không chia sẻ mã");
  const otp = inbox[0].match(/\d{8}/)?.[0];
  const signup = await web("/api/auth/sign-in/email-otp", { email, otp, password });
  expect(signup.status).toBe(200);
  const jar = signup.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const identity = await signup.json<{ user: { id: string } }>();
  expect(identity).not.toHaveProperty("token");
  expect((await web("/v1/device/approve", { code: grant.code }, jar)).status).toBe(200);
  const app = await call("/v1/device/poll", grant);
  expect(app.status).toBe(200);
  const authorization = "Bearer " + app.headers.get("set-auth-token");
  const profile = await (await call("/v1/me", undefined, "", { authorization })).json();
  expect(profile).toMatchObject({ user: { id: identity.user.id, email } });
  expect(await (await call("/api/auth/get-session", undefined, cookie(app))).json()).toMatchObject({
    user: { id: identity.user.id, email },
  });
  expect((await web("/api/auth/sign-out", {}, jar)).status).toBe(200);
  expect((await call("/v1/me", undefined, "", { authorization })).status).toBe(200);
  const remembered = jar
    .split("; ")
    .filter((name) => name.startsWith("__Host-startupbot-device="))
    .join("");
  const login = await web("/api/auth/sign-in/email", { email, password }, remembered);
  expect(await login.json()).toMatchObject({ user: { id: identity.user.id, email } });
  expect(inbox).toHaveLength(1);
});

it("rejects retired routes before buffering and limits polls at the edge", async () => {
  const large = { data: "x".repeat(20000) };
  expect((await call("/api/auth/retired", large)).status).toBe(404);
  expect((await call("/v1/device/start", large)).status).toBe(413);
  const req = new Request(origin + "/v1/device/poll", {
    method: "POST", headers: { "cf-connecting-ip": "192.0.2.2", "content-type": "application/json" }, body: "{}",
  });
  const seen: string[] = [];
  const settings = { ...env, DEVICE_POLL_LIMITER: { async limit({key}: {key:string}) {
    seen.push(key);
    return {success:false};
  } } };
  expect((await worker.fetch(req, settings, createExecutionContext())).status).toBe(429);
  expect(seen).toEqual(["192.0.2.2"]);
});

it("only retries the original exchange with both secrets while the same delegated session is active", async () => {
  const { jar } = await fixture();
  const attempt = await (await call("/v1/device/start", { email })).json<{code:string;secret:string}>();
  expect((await call("/v1/device/approve", {code:attempt.code}, jar)).status).toBe(200);
  const key = crypto.randomUUID();
  const poll = (id = key) => call("/v1/device/poll", attempt, "", {"idempotency-key": id});
  const first = await poll();
  expect(first.status).toBe(200);
  expect((await call("/v1/device/poll", attempt)).status).toBe(410);
  expect((await poll(crypto.randomUUID())).status).toBe(410);
  const retry = await poll();
  expect(retry.status).toBe(200);
  expect(retry.headers.get("set-auth-token")).toBe(first.headers.get("set-auth-token"));
  const { sessions } = await (await call("/v1/sessions", undefined, jar)).json<{sessions:{id:string;current:boolean}[]}>();
  expect(sessions).toHaveLength(2);
  const id = sessions.find(s=>!s.current)!.id;
  expect((await call("/v1/sessions",{id},jar)).status).toBe(200);
  expect((await poll()).status).toBe(410);
});

it("serves an isolated human check without forms, credentials or a session", async () => {
  const settings = { ...env, TURNSTILE_SITE_KEY: "public-test-key", TURNSTILE_SECRET: "fixture-secret" };
  const url = origin + "/account/mobile-check";
  const get = () => worker.fetch(new Request(url), settings, createExecutionContext());
  const page = await get();
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain("public-test-key");
  expect(html).toContain('action: "account"');
  expect(html).not.toMatch(/fixture-secret|<form|<input|document.cookie|fetch\(|localStorage|\/api\/auth\//);
  expect(page.headers.get("set-cookie")).toBeNull();
  expect(page.headers.get("cache-control")).toBe("no-store");
  const csp = page.headers.get("content-security-policy")!;
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("form-action 'none'");
  expect(csp).toContain("frame-src https://challenges.cloudflare.com");
  expect(csp).not.toBe((await get()).headers.get("content-security-policy"));
  const misconfigured = { ...settings, TURNSTILE_SECRET: "" };
  expect((await worker.fetch(new Request(url), misconfigured, createExecutionContext())).status).toBe(503);
  expect((await worker.fetch(new Request(url, { method:"POST" }), settings, createExecutionContext())).status).toBe(404);
});
