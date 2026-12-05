import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

import { sha256 } from "../src/installations";
import { createAuth } from "../src/auth";
import { readConfig } from "../src/config";
import { createWorker } from "../src/index";
import {
  APNS_TOKEN_WINDOW_MS,
  PUSH_DEVICE_SEND_LIMIT,
  PUSH_SEND_LIMIT,
  apnsProviderToken,
  forgetApnsToken,
  readApnsConfig,
} from "../src/push";

const BASE_URL = "https://auth.openmausbot.test";
const TOKEN_A = "a1".repeat(32);
const TOKEN_B = "b2".repeat(32);

type TestWorker = ReturnType<typeof createWorker>;

interface ApnsCall {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeApns(answers: Array<{ status: number; reason?: string; timestamp?: number }> = []) {
  const calls: ApnsCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push({
      url: request.url,
      headers: (() => {
        const headers: Record<string, string> = {};
        request.headers.forEach((value, name) => {
          headers[name] = value;
        });
        return headers;
      })(),
      body: await request.json<Record<string, unknown>>(),
    });
    const answer = answers.shift() ?? { status: 200 };
    const body = answer.reason ? JSON.stringify({ reason: answer.reason, timestamp: answer.timestamp }) : null;
    return new Response(body, { status: answer.status });
  }) as typeof fetch;
  return { calls, fetch: fetchImpl };
}

function pem(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  const body = btoa(binary).match(/.{1,64}/g)!.join("\n");
  return `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
}

async function apnsKey() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  return { publicKey: pair.publicKey, privateKeyPem: pem(await crypto.subtle.exportKey("pkcs8", pair.privateKey) as ArrayBuffer) };
}

async function pushEnv(privateKeyPem: string, extra: Record<string, string> = {}): Promise<Env> {
  return {
    ...env,
    APNS_KEY_ID: "KEY1234567",
    APNS_TEAM_ID: "TEAM123456",
    APNS_BUNDLE_ID: "com.example.mausbot",
    APNS_PRIVATE_KEY: privateKeyPem,
    APNS_ENVIRONMENTS: "production,sandbox",
    ...extra,
  } as unknown as Env;
}

async function call(worker: TestWorker, testEnv: Env, path: string, options: { body?: unknown; token?: string; method?: string } = {}) {
  const headers = new Headers();
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  const request = new Request(`${BASE_URL}${path}`, {
    method: options.method ?? "POST",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function installation(worker: TestWorker, testEnv: Env, email: string) {
  const ctx = createExecutionContext();
  const auth = createAuth(env, ctx, readConfig(env), crypto.randomUUID());
  const otp = await auth.api.createVerificationOTP({ body: { email, type: "sign-in" } });
  await waitOnExecutionContext(ctx);
  const signedIn = await call(worker, testEnv, "/api/auth/sign-in/email-otp", { body: { email, name: "Push owner", otp } });
  expect(signedIn.status).toBe(200);
  const accountToken = signedIn.headers.get("set-auth-token")!;
  const created = await call(worker, testEnv, "/v1/installations", {
    token: accountToken,
    body: { clientInstanceId: crypto.randomUUID(), name: "Test computer", platform: "linux" },
  });
  expect(created.status).toBe(201);
  const body = await created.json<{ credential: string; installation: { id: string } }>();
  return { accountToken, credential: body.credential, id: body.installation.id };
}

const notification = {
  kind: "approval",
  title: "Scout in Launch needs approval",
  botId: "bot_1",
  botName: "Scout",
  threadId: "th_1",
  roomId: "grp_1",
  roomName: "Launch",
};

const register = (worker: TestWorker, testEnv: Env, credential: string, token = TOKEN_A, environment = "production") =>
  call(worker, testEnv, "/v1/installations/self/push/register", { token: credential, body: { v: 1, token, environment } });
const send = (worker: TestWorker, testEnv: Env, credential: string, body: Record<string, unknown> = {}) =>
  call(worker, testEnv, "/v1/installations/self/push/send", {
    token: credential,
    body: { v: 1, token: TOKEN_A, pairing: "pair-tag-1", notification, ...body },
  });

describe("phone push relay", () => {
  it("is unavailable, and says so, until the APNs secrets are set", async () => {
    const apns = fakeApns();
    const worker = createWorker(fetch, apns.fetch);
    const { credential } = await installation(worker, env, "unset@example.test");
    expect(readApnsConfig(env)).toBeNull();
    const response = await register(worker, env, credential);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "push_unavailable" });
    expect(apns.calls).toEqual([]);
  });

  it("pushes only for an installation credential, and only to a token that installation registered", async () => {
    const key = await apnsKey();
    const testEnv = await pushEnv(key.privateKeyPem);
    const apns = fakeApns();
    const worker = createWorker(fetch, apns.fetch);
    const mine = await installation(worker, testEnv, "mine@example.test");
    const theirs = await installation(worker, testEnv, "theirs@example.test");

    // no credential, or an account bearer instead of an installation credential
    expect((await register(worker, testEnv, "")).status).toBe(401);
    expect((await register(worker, testEnv, mine.accountToken)).status).toBe(401);
    expect((await send(worker, testEnv, mine.accountToken)).status).toBe(401);

    expect((await register(worker, testEnv, mine.credential)).status).toBe(200);
    // another installation cannot push to my phone without registering it itself
    const foreign = await send(worker, testEnv, theirs.credential);
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual({ error: "push_device_unknown" });
    expect(apns.calls).toEqual([]);

    expect((await send(worker, testEnv, mine.credential)).status).toBe(202);
    expect(apns.calls).toHaveLength(1);
  });

  it("signs an ES256 provider token and sends a content-free alert", async () => {
    const key = await apnsKey();
    const testEnv = await pushEnv(key.privateKeyPem);
    const apns = fakeApns();
    const worker = createWorker(fetch, apns.fetch);
    const { credential } = await installation(worker, testEnv, "content@example.test");
    expect((await register(worker, testEnv, credential, TOKEN_A, "sandbox")).status).toBe(200);
    const response = await send(worker, testEnv, credential);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ sent: true });

    const [sent] = apns.calls;
    expect(sent!.url).toBe(`https://api.sandbox.push.apple.com/3/device/${TOKEN_A}`);
    expect(sent!.headers).toMatchObject({
      "apns-topic": "com.example.mausbot",
      "apns-push-type": "alert",
      "apns-priority": "10",
    });
    expect(sent!.headers["apns-collapse-id"]).toMatch(/^[0-9a-f]{32}$/);
    expect(sent!.body).toEqual({
      aps: {
        alert: { title: "Scout in Launch needs approval" },
        sound: "default",
        "thread-id": "th_1",
        category: "OPENMAUS_APPROVAL",
        "interruption-level": "time-sensitive",
      },
      omb: { v: 1, kind: "approval", botId: "bot_1", botName: "Scout", threadId: "th_1", roomId: "grp_1", roomName: "Launch", pairing: "pair-tag-1" },
      body: { v: 1, kind: "approval", botId: "bot_1", botName: "Scout", threadId: "th_1", roomId: "grp_1", roomName: "Launch", pairing: "pair-tag-1" },
    });

    const jwt = sent!.headers.authorization!.replace(/^bearer /, "");
    const [header, claims, signature] = jwt.split(".");
    const decode = (part: string) => JSON.parse(atob(part.replaceAll("-", "+").replaceAll("_", "/")));
    expect(decode(header!)).toEqual({ alg: "ES256", kid: "KEY1234567" });
    expect(decode(claims!)).toMatchObject({ iss: "TEAM123456", iat: expect.any(Number) });
    const raw = Uint8Array.from(atob(signature!.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key.publicKey, raw, new TextEncoder().encode(`${header}.${claims}`))).toBe(true);
  });

  it("refuses any field that could carry message text instead of dropping it", async () => {
    const key = await apnsKey();
    const testEnv = await pushEnv(key.privateKeyPem);
    const apns = fakeApns();
    const worker = createWorker(fetch, apns.fetch);
    const { credential } = await installation(worker, testEnv, "strict@example.test");
    await register(worker, testEnv, credential);
    for (const body of [
      { notification: { ...notification, body: "rm -rf / and the API key" } },
      { notification: { ...notification, title: "line one\nline two" } },
      { notification: { ...notification, title: "x".repeat(201) } },
      { notification: { ...notification, botName: "x".repeat(81) } },
      { message: "hello" },
      { v: 2 },
    ]) {
      const response = await send(worker, testEnv, credential, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(apns.calls).toEqual([]);
  });

  it("drops a token APNs says is dead, for every installation, and tells the harness", async () => {
    const key = await apnsKey();
    const testEnv = await pushEnv(key.privateKeyPem);
    const apns = fakeApns([{ status: 410, reason: "Unregistered" }, { status: 400, reason: "BadDeviceToken" }]);
    const worker = createWorker(fetch, apns.fetch);
    const first = await installation(worker, testEnv, "dead-1@example.test");
    const second = await installation(worker, testEnv, "dead-2@example.test");
    await register(worker, testEnv, first.credential);
    await register(worker, testEnv, second.credential);
    const dead = await send(worker, testEnv, first.credential);
    expect(dead.status).toBe(410);
    expect(await dead.json()).toEqual({ error: "push_device_unregistered" });
    expect((await send(worker, testEnv, second.credential)).status).toBe(404);

    await register(worker, testEnv, first.credential, TOKEN_B);
    expect((await send(worker, testEnv, first.credential, { token: TOKEN_B })).status).toBe(410);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM installation_push_devices").first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it("drops a dead token only in the environment APNs judged, and keeps registrations newer than a 410", async () => {
    const key = await apnsKey();
    const testEnv = await pushEnv(key.privateKeyPem);
    const apns = fakeApns([
      { status: 400, reason: "BadDeviceToken" },
      { status: 410, reason: "Unregistered", timestamp: 1 },
      { status: 410, reason: "Unregistered", timestamp: Date.now() + 60_000 },
    ]);
    const worker = createWorker(fetch, apns.fetch);
    const sandbox = await installation(worker, testEnv, "env-sandbox@example.test");
    const production = await installation(worker, testEnv, "env-production@example.test");
    await register(worker, testEnv, sandbox.credential, TOKEN_A, "sandbox");
    await register(worker, testEnv, production.credential, TOKEN_A, "production");

    expect((await send(worker, testEnv, production.credential)).status).toBe(410);
    expect(apns.calls[0]!.url).toBe(`https://api.push.apple.com/3/device/${TOKEN_A}`);
    expect((await send(worker, testEnv, production.credential)).status).toBe(404);

    expect((await send(worker, testEnv, sandbox.credential)).status).toBe(410);
    const kept = await env.DB.prepare("SELECT COUNT(*) AS n FROM installation_push_devices WHERE installation_id = ?").bind(sandbox.id).first<{ n: number }>();
    expect(kept?.n).toBe(1);

    expect((await send(worker, testEnv, sandbox.credential)).status).toBe(410);
    expect((await send(worker, testEnv, sandbox.credential)).status).toBe(404);
    expect(apns.calls).toHaveLength(3);
  });

  it("retries once with a fresh provider token when APNs refuses it", async () => {
    const key = await apnsKey();
    const testEnv = await pushEnv(key.privateKeyPem);
    const apns = fakeApns([{ status: 403, reason: "ExpiredProviderToken" }, { status: 200 }]);
    const worker = createWorker(fetch, apns.fetch);
    const { credential } = await installation(worker, testEnv, "expired@example.test");
    await register(worker, testEnv, credential);
    expect((await send(worker, testEnv, credential)).status).toBe(202);
    expect(apns.calls).toHaveLength(2);

    const refused = fakeApns([{ status: 403, reason: "InvalidProviderToken" }, { status: 403, reason: "InvalidProviderToken" }]);
    const refusing = createWorker(fetch, refused.fetch);
    const response = await send(refusing, testEnv, credential, { notification: { ...notification, threadId: "th_2" } });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "push_unavailable" });
  });

  it("rate-limits each phone, and refuses environments it is not configured for", async () => {
    const key = await apnsKey();
    const testEnv = await pushEnv(key.privateKeyPem, { APNS_ENVIRONMENTS: "production" });
    const apns = fakeApns();
    const worker = createWorker(fetch, apns.fetch);
    const { credential } = await installation(worker, testEnv, "limits@example.test");
    const sandbox = await register(worker, testEnv, credential, TOKEN_B, "sandbox");
    expect(sandbox.status).toBe(400);
    expect(await sandbox.json()).toEqual({ error: "push_environment_not_allowed" });
    await register(worker, testEnv, credential);
    for (let index = 0; index < PUSH_DEVICE_SEND_LIMIT; index += 1) {
      expect((await send(worker, testEnv, credential)).status).toBe(202);
    }
    const limited = await send(worker, testEnv, credential);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(apns.calls).toHaveLength(PUSH_DEVICE_SEND_LIMIT);
    // The refused send took nothing from the installation's own window.
    const workspace = await env.DB.prepare("SELECT attempts FROM installation_action_rate_limits WHERE action = 'push_send' ORDER BY updated_at DESC").first<{ attempts: number }>();
    expect(workspace?.attempts).toBe(PUSH_DEVICE_SEND_LIMIT);
  });

  it("treats a signing key that will not import as the relay being unavailable", async () => {
    const garbage = new Uint8Array(138);
    crypto.getRandomValues(garbage);
    const testEnv = await pushEnv(pem(garbage.buffer));
    const apns = fakeApns();
    const worker = createWorker(fetch, apns.fetch);
    const { credential } = await installation(worker, testEnv, "badkey@example.test");
    expect((await register(worker, testEnv, credential)).status).toBeLessThan(300);
    const response = await send(worker, testEnv, credential);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "push_unavailable" });
    expect(apns.calls).toHaveLength(0);
  });

  it("forgets an unregistered token, and every token of a revoked installation", async () => {
    const key = await apnsKey();
    const testEnv = await pushEnv(key.privateKeyPem);
    const worker = createWorker(fetch, fakeApns().fetch);
    const owner = await installation(worker, testEnv, "revoke@example.test");
    await register(worker, testEnv, owner.credential, TOKEN_A);
    await register(worker, testEnv, owner.credential, TOKEN_B);
    const removed = await call(worker, testEnv, "/v1/installations/self/push/unregister", { token: owner.credential, body: { v: 1, token: TOKEN_A } });
    expect(removed.status).toBe(204);
    expect((await send(worker, testEnv, owner.credential)).status).toBe(404);

    const revoked = await call(worker, testEnv, `/v1/installations/${owner.id}`, { method: "DELETE", token: owner.accountToken });
    expect(revoked.status).toBe(204);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM installation_push_devices WHERE installation_id = ?").bind(owner.id).first<{ n: number }>();
    expect(rows?.n).toBe(0);
    expect((await send(worker, testEnv, owner.credential, { token: TOKEN_B })).status).toBe(401);
  });

  it("signs once per 50-minute window and reuses the token inside it", async () => {
    const key = await apnsKey();
    const config = readApnsConfig(await pushEnv(key.privateKeyPem))!;
    forgetApnsToken();
    const start = Math.ceil(Date.now() / APNS_TOKEN_WINDOW_MS) * APNS_TOKEN_WINDOW_MS;
    const first = await apnsProviderToken(config, start);
    expect(await apnsProviderToken(config, start + APNS_TOKEN_WINDOW_MS - 1)).toBe(first);
    const next = await apnsProviderToken(config, start + APNS_TOKEN_WINDOW_MS);
    expect(next).not.toBe(first);
    const claims = JSON.parse(atob(next.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/")));
    expect(claims.iat).toBe((start + APNS_TOKEN_WINDOW_MS) / 1_000);
  });

  it("accepts the .p8 key with escaped newlines, and nothing malformed", async () => {
    const key = await apnsKey();
    expect(readApnsConfig(await pushEnv(key.privateKeyPem.replaceAll("\n", "\\n")))).not.toBeNull();
    expect(readApnsConfig(await pushEnv("not a key"))).toBeNull();
    expect(readApnsConfig(await pushEnv(key.privateKeyPem, { APNS_KEY_ID: "short" }))).toBeNull();
    expect(readApnsConfig(await pushEnv(key.privateKeyPem, { APNS_BUNDLE_ID: "nodots" }))).toBeNull();
    expect(readApnsConfig(await pushEnv(key.privateKeyPem, { APNS_ENVIRONMENTS: "production,staging" }))).toBeNull();
    expect(readApnsConfig(await pushEnv(key.privateKeyPem, { APNS_ENVIRONMENTS: "" }))?.environments).toEqual(new Set(["production"]));
  });
});

it("admits only the configured installation and claims one anonymous reminder across concurrent retries", async () => {
  const base = await pushEnv((await apnsKey()).privateKeyPem);
  const apns = fakeApns();
  const worker = createWorker(fetch, apns.fetch);
  const mine = await installation(worker, base, "reminder@example.test");
  const peer = await installation(worker, base, "other-reminder@example.test");
  const enabled = { ...base, REMINDER_PUSH_INSTALLATION: mine.id };
  const body = { v: 1, token: TOKEN_A, occurrence: crypto.randomUUID(), scheduledFor: Date.now() - 2000 };
  const path = "/v1/installations/self/push/reminder";
  const post = (token = mine.credential, change = {}, environment: Env = enabled) =>
    call(worker, environment, path, { token, body: { ...body, ...change } });
  expect((await post(mine.accountToken)).status).toBe(401);
  expect((await post()).status).toBe(404);
  await register(worker, base, mine.credential);
  await register(worker, base, peer.credential);
  expect((await post(peer.credential)).status).toBe(503);
  expect((await post(mine.credential, {}, base)).status).toBe(503);
  for (const change of [{ owner: "private" }, { title: "private" }, { occurrence: "owner" },
    { scheduledFor: Date.now() - 301000 }, { scheduledFor: Date.now() + 60000 }]) {
    expect((await post(mine.credential, change)).status).toBe(400);
  }
  const results = await Promise.all([post(), post()]);
  expect(results.map(r => r.status).sort()).toEqual([202, 409]);
  expect(await results.find(r => r.status === 202)!.json()).toEqual({ sent: true });
  expect(apns.calls).toHaveLength(1);
  const first = apns.calls[0]!;
  const event = first.headers["apns-collapse-id"];
  expect(event).toMatch(/^[a-f0-9]{64}$/);
  expect(Number(first.headers["apns-expiration"])).toBe(Math.floor(body.scheduledFor / 1000) + 300);
  expect(first.body).toEqual({ aps: { alert: { title: "You have a reminder in Today" }, sound: "default" },
    omb: { kind: "reminder", destination: "today", event } });
  await register(worker, base, mine.credential, TOKEN_B);
  expect((await post(mine.credential, { token: TOKEN_B })).status).toBe(202);
  expect(apns.calls[1]!.headers["apns-collapse-id"]).not.toBe(event);
  await call(worker, base, "/v1/installations/self/push/unregister", { token: mine.credential, body: { v: 1, token: TOKEN_A } });
  expect((await post()).status).toBe(404);
});

it("keeps an uncertain provider attempt claimed without reporting acceptance", async () => {
  const base = await pushEnv((await apnsKey()).privateKeyPem);
  const apns = fakeApns([{ status: 500, reason: TOKEN_A }]);
  const worker = createWorker(fetch, apns.fetch);
  const mine = await installation(worker, base, "uncertain-reminder@example.test");
  const enabled = { ...base, REMINDER_PUSH_INSTALLATION: mine.id };
  await register(worker, base, mine.credential);
  const body = { v: 1, token: TOKEN_A, occurrence: crypto.randomUUID(), scheduledFor: Date.now() };
  const post = () => call(worker, enabled, "/v1/installations/self/push/reminder", { token: mine.credential, body });
  const failed = await post();
  expect(failed.status).toBe(502);
  expect(await failed.text()).not.toContain(TOKEN_A);
  expect((await post()).status).toBe(409);
  expect(apns.calls).toHaveLength(1);
});

it("keeps legacy reminder frames on the chat route and rejects injected Today fields", async () => {
  const base = await pushEnv((await apnsKey()).privateKeyPem);
  const apns = fakeApns();
  const worker = createWorker(fetch, apns.fetch);
  const mine = await installation(worker, base, "legacy-reminder@example.test");
  await register(worker, base, mine.credential);
  const legacy = { ...notification, kind: "reminder" };
  expect((await send(worker, base, mine.credential, { notification: legacy })).status).toBe(202);
  const target = { destination: "today", event: "a".repeat(64) };
  for (const change of [{ ...target, notification: legacy }, { notification: { ...legacy, ...target } }]) {
    expect((await send(worker, base, mine.credential, change)).status).toBe(400);
  }
  expect(apns.calls).toHaveLength(1);
  const payload = apns.calls[0]!.body;
  expect(payload.omb).toMatchObject({ kind: "reminder", threadId: legacy.threadId, botId: legacy.botId });
  expect(payload.body).toEqual(payload.omb);
  expect(payload.omb).not.toHaveProperty("destination");
  expect(payload.omb).not.toHaveProperty("event");
});

const grantPath = "/v1/installations/self/push/reminder-grant";
const reminderPath = "/v1/installations/self/push/reminder";

async function grantFixture() {
  const base = await pushEnv((await apnsKey()).privateKeyPem);
  const apns = fakeApns();
  const worker = createWorker(fetch, apns.fetch);
  const service = await installation(worker, base, "service@example.test");
  const phone = await installation(worker, base, "phone@example.test");
  const user = async (token: string) => {
    const response = await call(worker, base, "/v1/me", { method: "GET", token });
    return (await response.json<{ user: { id: string } }>()).user.id;
  };
  const owner = await user(phone.accountToken);
  const peer = await user(service.accountToken);
  const enabled = { ...base, REMINDER_GRANT_INSTALLATION: service.id, REMINDER_GRANTS_ENABLED: "1" };
  expect((await register(worker, enabled, service.credential)).status).toBe(200);
  const tokenHash = await sha256(TOKEN_A);
  const request = { action: "issue", owner, accountToken: phone.accountToken, tokenHash, generation: 1, expires: Date.now() + 600000 };
  const grant = (body: unknown = request, token = service.credential, bindings: Env = enabled) =>
    call(worker, bindings, grantPath, { token, body });
  const issue = async (body = request) => {
    const response = await grant(body);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return response.json<{ grantId: string; generation: number; expires: number; issuerSession: string }>();
  };
  const message = ({ grantId, generation }: { grantId: string; generation: number }) => ({
    v: 2, owner, grantId, generation, token: TOKEN_A, occurrence: crypto.randomUUID(), scheduledFor: Date.now(),
  });
  const post = (body: unknown, bindings: Env = enabled) => call(worker, bindings, reminderPath, { token: service.credential, body });
  return { apns, worker, service, phone, owner, peer, enabled, request, grant, issue, message, post };
}

it("requires both proofs, keeps service push separate and claims only once across retries", async () => {
  const f = await grantFixture();
  const disabled = { ...f.enabled, REMINDER_GRANTS_ENABLED: "0", REMINDER_PUSH_INSTALLATION: f.service.id };
  expect((await f.grant(f.request, f.service.credential, disabled)).status).toBe(404);
  expect((await f.grant(f.request, f.phone.credential)).status).toBe(403);
  expect((await f.grant({ ...f.request, owner: f.peer })).status).toBe(401);
  expect((await f.grant({ ...f.request, accountToken: f.service.credential })).status).toBe(401);
  const grant = await f.issue();
  expect(grant.expires).toBe(f.request.expires);
  expect(await f.issue()).toEqual(grant);
  const body = f.message(grant);
  expect((await f.post(body, disabled)).status).toBe(503);
  expect((await f.post({ v: 1, token: TOKEN_A, occurrence: body.occurrence, scheduledFor: body.scheduledFor }, disabled)).status).toBe(503);
  expect((await send(f.worker, disabled, f.service.credential)).status).toBe(403);
  for (const change of [{ owner: f.peer }, { generation: 2 }, { grantId: crypto.randomUUID() }, { scheduledFor: body.scheduledFor - 60000 }])
    expect((await f.post({ ...body, ...change })).status).toBe(409);
  const results = await Promise.all([f.post(body), f.post(body)]);
  expect(results.map(r => r.status).sort()).toEqual([202,409]);
  expect(f.apns.calls).toHaveLength(1);
  expect(JSON.stringify(f.apns.calls[0].body)).not.toContain(f.owner);
  expect(JSON.stringify(f.apns.calls[0].body)).not.toContain(grant.grantId);
});

it("fences old enrollments and delayed revokes when the same token switches owners", async () => {
  const f = await grantFixture();
  const first = await f.issue();
  const secondRequest = { ...f.request, owner: f.peer, accountToken: f.service.accountToken, generation: 2 };
  const second = await f.issue(secondRequest);
  const revoke = { action: "revoke", tokenHash: f.request.tokenHash, generation: 1 };
  expect((await f.grant(revoke)).status).toBe(409);
  expect((await f.grant()).status).toBe(409);
  expect((await f.post(f.message(first))).status).toBe(409);
  expect((await f.post(f.message(second))).status).toBe(409);
  expect((await f.post({ ...f.message(second), owner: f.peer })).status).toBe(202);
  expect((await f.grant({ ...revoke, generation: 2 }, f.service.credential,
    { ...f.enabled, REMINDER_GRANTS_ENABLED: "0" } as Env)).status).toBe(200);
  expect((await f.grant(secondRequest)).status).toBe(409);
  expect((await f.post({ ...f.message(second), owner: f.peer })).status).toBe(409);
  await Promise.all([f.grant({ ...revoke, generation: 3 }), f.grant({ ...f.request, generation: 3 })]);
  expect((await f.grant({ ...f.request, generation: 3 })).status).toBe(409);
  expect(f.apns.calls).toHaveLength(1);
});

it.each(["sign-out", "unverified", "session-expired", "grant-expired", "device-replaced", "credential-rotated"])(
  "checks live authority on dispatch after %s", async reason => {
    const f = await grantFixture();
    const grant = await f.issue();
    const body = f.message(grant);
    if (reason === "sign-out") {
      const response = await call(f.worker, f.enabled, "/api/auth/sign-out", { token: f.phone.accountToken, body: {} });
      expect(response.status).toBe(200);
    } else if (reason === "unverified") {
      await env.DB.prepare("UPDATE user SET emailVerified=0 WHERE id=?").bind(f.owner).run();
    } else if (reason === "session-expired") {
      await env.DB.prepare("UPDATE session SET expiresAt=? WHERE id=?").bind(new Date(0).toISOString(), grant.issuerSession).run();
    } else if (reason === "grant-expired") {
      await env.DB.prepare("UPDATE reminder_grants SET expires=0 WHERE grant_id=?").bind(grant.grantId).run();
    } else if (reason === "device-replaced") {
      await env.DB.prepare("DELETE FROM installation_push_devices WHERE installation_id=?").bind(f.service.id).run();
      await register(f.worker, f.enabled, f.service.credential);
      expect((await f.grant()).status).toBe(409);
    } else {
      const rotated = await call(f.worker, f.enabled, `/v1/installations/${f.service.id}/credentials/rotate`, { token: f.service.accountToken, body: {} });
      expect(rotated.status).toBe(201);
      const token = (await rotated.json<{ credential: string }>()).credential;
      expect((await call(f.worker, f.enabled, reminderPath, { token, body })).status).toBe(409);
      expect((await f.post(body)).status).toBe(401);
      expect(f.apns.calls).toHaveLength(0);
      return;
    }
    expect((await f.post(body)).status).toBe(409);
    expect(f.apns.calls).toHaveLength(0);
  },
);

it("does not echo or log the forwarded bearer or persist it in the grant", async () => {
  const f = await grantFixture();
  const spies = (["log", "warn", "error", "info", "debug"] as const).map(level => vi.spyOn(console, level));
  try {
    const good = await f.grant();
    const bad = await f.grant({ ...f.request, owner: f.peer });
    const stored = await env.DB.prepare("SELECT * FROM reminder_grants").all();
    const observed = JSON.stringify([await good.text(), await bad.text(), stored.results, spies.map(s => s.mock.calls)]);
    expect(observed).not.toContain(f.phone.accountToken);
    expect(observed).not.toContain(f.service.credential);
    expect(observed).not.toContain(TOKEN_A);
  } finally {
    spies.forEach(s => s.mockRestore());
  }
});

it("bounds grants by the gateway, credential and eight-hour ceiling without extending retries", async () => {
  const f = await grantFixture();
  expect((await f.grant({ ...f.request, expires: Date.now() - 1 })).status).toBe(409);
  const long = { ...f.request, expires: Date.now() + 86400000 };
  const first = await f.issue(long);
  expect(first.expires).toBeLessThanOrEqual(Date.now() + 8 * 3600000);
  expect(await f.issue(long)).toEqual(first);
  const expires = Date.now() + 60000;
  await env.DB.prepare("UPDATE installation_credentials SET expires_at=? WHERE installation_id=?")
    .bind(expires, f.service.id).run();
  expect((await f.issue({ ...long, generation: 2 })).expires).toBe(expires);
});

it("checks the same token and rechecks the issuer session after planning, before the D1 claim", async () => {
  const f = await grantFixture();
  const grant = await f.issue();
  await register(f.worker, f.enabled, f.service.credential, TOKEN_B);
  expect((await f.post({ ...f.message(grant), token: TOKEN_B })).status).toBe(409);
  let claiming = false;
  const DB = new Proxy(env.DB, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => {
        if (sql.includes("INSERT OR IGNORE INTO reminder_push_attempts")) claiming = true;
        return target.prepare(sql);
      };
      if (key === "batch") return async (statements: D1PreparedStatement[]) => {
        if (claiming) await target.prepare("DELETE FROM session WHERE id=?").bind(grant.issuerSession).run();
        return target.batch(statements);
      };
      return Reflect.get(target, key);
    },
  });
  expect((await f.post(f.message(grant), { ...f.enabled, DB })).status).toBe(409);
  expect(claiming).toBe(true);
  expect(f.apns.calls).toHaveLength(0);
});

it("refuses plaintext enrollment and oversized account proof without writing a grant", async () => {
  const f = await grantFixture();
  const ctx = createExecutionContext();
  const req = new Request("http://auth.openmausbot.test" + grantPath, {
    method: "POST",
    headers: { authorization: "Bearer " + f.service.credential, "content-type": "application/json" },
    body: JSON.stringify(f.request),
  });
  expect((await f.worker.fetch(req, f.enabled, ctx)).status).toBe(400);
  await waitOnExecutionContext(ctx);
  expect((await f.grant({ ...f.request, accountToken: "x".repeat(7000) })).status).toBe(413);
  expect(await env.DB.prepare("SELECT count(*) AS n FROM reminder_grants").first("n")).toBe(0);
});

async function seedWindow(id: string, action: string, attempts: number, at = Date.now()) {
  await env.DB.prepare(`INSERT OR REPLACE INTO installation_action_rate_limits
    (installation_id,action,window_started_at,attempts,updated_at) VALUES (?,?,?,?,?)`)
    .bind(id, action, at, attempts, at).run();
}

async function admission(id: string, ...events: { token: string; occurrence: string }[]) {
  const hashes = await Promise.all(events.map(async event =>
    sha256(JSON.stringify(["reminder", id, await sha256(event.token), event.occurrence]))));
  const rows = await env.DB.prepare(`SELECT action,attempts FROM installation_action_rate_limits
    WHERE installation_id=? AND (action='push_send' OR action LIKE 'push_send:%')`).bind(id)
    .all<{ action: string; attempts: number }>();
  return {
    claims: await env.DB.prepare(`SELECT COUNT(*) AS n FROM reminder_push_attempts WHERE event_hash IN (${hashes.map(() => "?").join(",")})`).bind(...hashes).first<number>("n"),
    windows: Object.fromEntries(rows.results.map(row => [row.action, row.attempts])),
  };
}

async function peerReminder(f: Awaited<ReturnType<typeof grantFixture>>) {
  await register(f.worker, f.enabled, f.service.credential, TOKEN_B);
  const grant = await f.issue({ ...f.request, owner: f.peer, accountToken: f.service.accountToken, tokenHash: await sha256(TOKEN_B) });
  return { ...f.message(grant), owner: f.peer, token: TOKEN_B };
}

it("leaves the last shared send for the second owner and distinguishes duplicates at capacity", async () => {
  const f = await grantFixture();
  const a = f.message(await f.issue()), b = await peerReminder(f);
  const keyA = "push_send:" + f.request.tokenHash.slice(0,32);
  const keyB = "push_send:" + (await sha256(TOKEN_B)).slice(0,32);
  await seedWindow(f.service.id,"push_send",PUSH_SEND_LIMIT-2);
  expect((await f.post(a)).status).toBe(202);
  expect((await f.post(a)).status).toBe(409);
  expect((await f.post(b)).status).toBe(202);
  expect((await f.post(a)).status).toBe(409);
  const next = { ...a, occurrence: crypto.randomUUID() };
  expect((await f.post(next)).status).toBe(429);
  expect(await admission(f.service.id,a,b,next)).toEqual({ claims: 2, windows: { push_send: PUSH_SEND_LIMIT, [keyA]: 1, [keyB]: 1 } });
  expect(f.apns.calls).toHaveLength(2);
  await seedWindow(f.service.id,"push_send",PUSH_SEND_LIMIT,Date.now()-3601000);
  expect((await f.post(next)).status).toBe(202);
  expect(await admission(f.service.id,a,b,next)).toEqual({ claims: 3, windows: { push_send: 1, [keyA]: 2, [keyB]: 1 } });
});

it("serializes independent owners competing for the final installation slot", async () => {
  const f = await grantFixture();
  const a = f.message(await f.issue()), b = await peerReminder(f);
  await seedWindow(f.service.id,"push_send",PUSH_SEND_LIMIT-1);
  const otherWorker = createWorker(fetch, f.apns.fetch);
  const results = await Promise.all([f.post(a), call(otherWorker, f.enabled, reminderPath, { token: f.service.credential, body: b })]);
  expect(results.map(r => r.status).sort()).toEqual([202,429]);
  const winner = results[0].status === 202 ? TOKEN_A : TOKEN_B;
  const key = "push_send:" + (await sha256(winner)).slice(0,32);
  expect(await admission(f.service.id,a,b)).toEqual({ claims: 1, windows: { push_send: PUSH_SEND_LIMIT, [key]: 1 } });
  expect(f.apns.calls).toHaveLength(1);
});

it("leaves the installation window untouched when a device is full or a grant expired", async () => {
  const f = await grantFixture();
  const a = f.message(await f.issue()), b = await peerReminder(f);
  const key = "push_send:" + f.request.tokenHash.slice(0,32);
  await seedWindow(f.service.id,key,PUSH_DEVICE_SEND_LIMIT);
  expect((await f.post(a)).status).toBe(429);
  await env.DB.prepare("UPDATE reminder_grants SET expires=0 WHERE grant_id=?").bind(b.grantId).run();
  expect((await f.post(b)).status).toBe(409);
  expect(await admission(f.service.id,a,b)).toEqual({ claims: 0, windows: { [key]: PUSH_DEVICE_SEND_LIMIT } });
  expect(f.apns.calls).toHaveLength(0);
  await seedWindow(f.service.id,key,PUSH_DEVICE_SEND_LIMIT,Date.now()-3601000);
  expect((await f.post(a)).status).toBe(202);
  expect(await admission(f.service.id,a,b)).toEqual({ claims: 1, windows: { push_send: 1, [key]: 1 } });
});

it("rolls back the claim and first debit on a second debit SQL error, then accepts the same occurrence", async () => {
  const f = await grantFixture();
  const a = f.message(await f.issue());
  await env.DB.prepare(`CREATE TRIGGER fail_device_debit BEFORE INSERT ON installation_action_rate_limits
    WHEN NEW.action LIKE 'push_send:%' BEGIN SELECT RAISE(ABORT,'fixture debit failure'); END`).run();
  try {
    expect((await f.post(a)).status).toBe(500);
    expect(await admission(f.service.id,a)).toEqual({ claims: 0, windows: {} });
    expect(f.apns.calls).toHaveLength(0);
  } finally {
    await env.DB.prepare("DROP TRIGGER fail_device_debit").run();
  }
  expect((await f.post(a)).status).toBe(202);
  expect(f.apns.calls).toHaveLength(1);
});

it("preserves pre-migration attempts without charging either window again", async () => {
  const f = await grantFixture();
  const a = f.message(await f.issue());
  const hash = await sha256(JSON.stringify(["reminder", f.service.id, f.request.tokenHash, a.occurrence]));
  await env.DB.prepare("INSERT INTO reminder_push_attempts(event_hash,expires_at) VALUES (?,?)")
    .bind(hash, Date.now()+60000).run();
  expect((await f.post(a)).status).toBe(409);
  expect(await admission(f.service.id,a)).toEqual({ claims: 1, windows: {} });
  expect(f.apns.calls).toHaveLength(0);
});

it("keeps a v1 provider throttle charged and claimed without reporting delivery", async () => {
  const base = await pushEnv((await apnsKey()).privateKeyPem);
  const apns = fakeApns([{ status: 429, reason: "TooManyRequests" }]);
  const worker = createWorker(fetch, apns.fetch);
  const service = await installation(worker, base, "provider-throttle@example.test");
  const enabled = { ...base, REMINDER_PUSH_INSTALLATION: service.id };
  await register(worker, enabled, service.credential);
  const body = { v: 1, token: TOKEN_A, occurrence: crypto.randomUUID(), scheduledFor: Date.now() };
  const post = () => call(worker, enabled, reminderPath, { token: service.credential, body });
  expect((await post()).status).toBe(429);
  expect((await post()).status).toBe(409);
  const key = "push_send:" + (await sha256(TOKEN_A)).slice(0,32);
  expect(await admission(service.id,body)).toEqual({ claims: 1, windows: { push_send: 1, [key]: 1 } });
  expect(apns.calls).toHaveLength(1);
});
