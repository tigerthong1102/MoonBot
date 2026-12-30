import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { accountIssuer } from "./account-sign-in.mjs";
import { installPaidPlanChat } from "./paid-plan-chat.mjs";
import { sharedAccount } from "./shared-account.mjs";
import { createSecureCredentialState } from "./secure-credential-state.mjs";

const email = "buyer@example.test", userId = "user-a", bearer = "native-issuer-fixture";
const profile = () => ({
  user: { id: userId, email, emailVerified: true },
  session: { id: "session-a", userId, expiresAt: new Date(Date.now() + 600000).toISOString() },
});
const grant = { code: "123456ABCD", secret: "a".repeat(64) };
function fixture({ header = bearer, verify, writable = true } = {}) {
  let signedIn = false;
  let partitionProfile = profile();
  const calls = [];
  const store = createSecureCredentialState({ companionAccountToken: "unrelated", other: true }, async () => {}, { writable });
  const partition = {
    cookies: { get: async () => signedIn ? [{}] : [] },
    clearStorageData: async () => { signedIn = false; },
    async fetch(url, init) {
      assert.equal(init.credentials, "include");
      assert.equal(new URL(url).origin, accountIssuer);
      calls.push(new URL(url).pathname);
      if (url.endsWith("/start")) return Response.json(grant);
      if (url.endsWith("/poll") || url.endsWith("/sign-in/email-otp")) {
        signedIn = true;
        return Response.json({ token: "raw-never-used" }, { headers: header ? { "set-auth-token": header } : {} });
      }
      if (url.endsWith("/get-session")) return Response.json(signedIn ? partitionProfile : null);
      if (url.endsWith("/sign-out")) return Response.json({ ok: true });
      throw Error("Unexpected partition call");
    },
  };
  const credentials = { ...store, fetchImpl: async (url, options) => {
    assert.equal(url, accountIssuer + "/api/auth/get-session");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.deepEqual(options.headers, { Authorization: "Bearer " + bearer });
    calls.push("verify");
    return verify ? verify() : Response.json(profile());
  } };
  function launch() {
    const account = sharedAccount(accountIssuer, () => partition, credentials);
    const handlers = new Map();
    const ipcMain = { handle: (name, handler) => handlers.set(name, handler) };
    installPaidPlanChat({ ipcMain, guard: (_channel, handler) => handler, session: account.planSession,
      fetchImpl: async (url, options) => {
        assert.equal(options.headers.Authorization, "Bearer " + bearer);
        assert.equal(options.credentials, "omit");
        assert.equal(new URL(url).origin, "https://billing.startupbot.ai");
        const action = new URL(url).pathname.split("/").at(-1);
        calls.push(action);
        if (action === "status") return Response.json({ ready: true, plan: "plus", email, remaining: 95,
          ends: Date.now() + 300000, models: ["fixture/model"] });
        if (JSON.parse(options.body).prepare) return Response.json({ prepared: true });
        return new Response('{"text":"Hi"}\n{"done":true}\n');
      } });
    let binding;
    return { account, status: async () => {
        const result = await handlers.get("paid-plan:status")({});
        binding = {sessionScope:result.sessionScope, plan:result.plan, ends:result.ends};
        return result;
      },
      prepare: () => handlers.get("paid-plan:prepare")({}, { model: "fixture/model" }),
      start: (sender, override) => handlers.get("paid-plan:start")({ sender }, { ...binding, ...override, model: "fixture/model", text: "hello", accountId: userId,
        threadId: "thread-a", id: crypto.randomUUID(), streamId: crypto.randomUUID() }) };
  }
  return { launch, store, calls, changeSession: data => { partitionProfile = data; }, signedIn: () => { signedIn = true; } };
}
async function login(account) {
  assert.deepEqual(await account.device(email), { code: grant.code });
  assert.equal(await account.device(email, grant.code), "ok");
}

test("device login binds native billing to the verified personal session and survives relaunch", async () => {
  const f = fixture(), app = f.launch();
  assert.deepEqual(await app.status(), { ready: false });
  await login(app.account);
  const [a, b] = await Promise.all([app.status(), app.status()]);
  assert.equal(a.accountId, userId);
  assert.ok(a.sessionScope && a.sessionScope !== profile().session.id);
  assert.equal(a.sessionScope, b.sessionScope);
  assert.equal(b.email, email);
  assert.equal(JSON.stringify(a).includes(bearer), false);
  assert.equal(JSON.stringify(f.store.read()).includes("raw-never-used"), false);
  assert.equal(f.calls.filter(v => v === "verify").length, 1);
  assert.equal(f.calls.filter(v => v === "status").length, 1);
  const restarted = f.launch();
  assert.equal((await restarted.status()).accountId, userId);
  assert.equal(f.calls.filter(v => v === "verify").length, 2);
  const count = f.calls.length;
  assert.deepEqual(await restarted.prepare(), { prepared: true });
  assert.throws(() => restarted.start({}, {sessionScope:a.sessionScope}), /changed/);
  assert.throws(() => restarted.start({}, {ends:a.ends + 60_000}), /changed/);
  assert.throws(() => restarted.start({}, {plan:"max"}), /changed/);
  const done = Promise.withResolvers(), frames = [];
  const receipt = restarted.start({ send: (_channel, frame) => { frames.push(frame); if (frame.type !== "delta") done.resolve(); } });
  await done.promise;
  assert.deepEqual(frames.map(v => v.type), ["delta", "done"]);
  assert.equal(JSON.stringify([frames, receipt]).includes(bearer), false);
  assert.deepEqual(f.calls.slice(count), ["draft", "draft"], "no additional issuer or status requests before a send");
  const signOut = restarted.account.signOut();
  assert.throws(() => restarted.start({}), /Sign in/);
  await signOut;
  assert.deepEqual(await restarted.status(), { ready: false });
  assert.deepEqual(f.store.read(), { companionAccountToken: "unrelated", other: true });
});

test("a legacy personal sign-in prompts for reauthentication without sending any billing request", async () => {
  for (const existing of [true, false]) {
    const f = fixture({ header: "" }), app = f.launch();
    if (existing) f.signedIn();
    else await login(app.account);
    assert.deepEqual(await app.status(), { ready: false, requiresSignIn: true });
    assert.equal(f.calls.some(path => ["verify", "status", "draft"].includes(path)), false);
    assert.throws(() => app.start({}), /Sign in/);
  }
});

test("a fresh in-app login after legacy sign-out restores Plus without a provider or Cloud account", async () => {
  for (const method of ["email", "password"]) {
    const f = fixture(), app = f.launch();
    await f.store.update(() => ({}));
    f.signedIn();
    assert.deepEqual(await app.status(), { ready: false, requiresSignIn: true });
    assert.deepEqual(f.calls, ["/api/auth/get-session"]);
    await app.account.signOut();
    const attempt = crypto.randomUUID(), paths = [];
    const direct = input => app.account.direct({ attempt, ...input }, {
      check: async () => "test-challenge",
      http: async (url, init) => {
        assert.equal(new URL(url).origin, accountIssuer);
        assert.equal(init.credentials, "omit");
        paths.push(new URL(url).pathname);
        return Object.defineProperty(Response.json(url.endsWith("/send-code") ? { success: true } : { ok: true }), "url", { value: url });
      },
    });
    assert.equal(await direct({ action: method, email }), method);
    assert.equal(await direct({ action: "confirm", value: "01234567" }), "ok");
    assert.deepEqual(paths, method === "email" ? ["/api/auth/mobile/send-code", "/api/auth/mobile/confirm"] : ["/api/auth/mobile/password"]);
    assert.equal((await app.status()).plan, "plus");
    const done = Promise.withResolvers();
    app.start({ send: (_channel, frame) => { if (frame.type !== "delta") done.resolve(frame.type); } });
    assert.equal(await done.promise, "done");
    assert.deepEqual(f.calls, ["/api/auth/get-session", "/api/auth/sign-out", "/v1/device/start", "/v1/device/poll",
      "/api/auth/get-session", "/api/auth/get-session", "verify", "status", "draft"]);
  }
});

test("a new session with the same email cannot use a saved native issuance", async () => {
  const f = fixture();
  await login(f.launch().account);
  const owner = profile();
  owner.session.id = "replacement";
  f.changeSession(owner);
  assert.deepEqual(await f.launch().status(), { ready: false, requiresSignIn: true });
  assert.ok(!f.calls.includes("verify") && !f.calls.includes("status"));
});

test("refuses a different or unverified issuer identity before billing", async () => {
  for (const change of [{ id: "other" }, { emailVerified: false }, { email: "wrong@example.test" }]) {
    const f = fixture({ verify: () => Response.json({ ...profile(), user: { ...profile().user, ...change } }) }), app = f.launch();
    await login(app.account);
    assert.deepEqual(await app.status(), { ready: false, requiresSignIn: true });
    await assert.rejects(app.prepare(), /Sign in/);
    assert.ok(!f.calls.includes("status"));
  }
});

test("sign-out wins a late identity check without starting billing", async () => {
  const start = Promise.withResolvers(), next = Promise.withResolvers();
  const f = fixture({ verify: () => { start.resolve(); return next.promise; } }), app = f.launch();
  await login(app.account);
  const status = app.status();
  await start.promise;
  await app.account.signOut();
  next.resolve(Response.json(profile()));
  assert.deepEqual(await status, { ready: false });
  assert.ok(!f.calls.includes("status"));
});

test("a new personal profile invalidates the active chat even when the display email is unchanged", async () => {
  const f = fixture(), app = f.launch();
  await login(app.account);
  assert.equal((await app.status()).accountId, userId);
  const other = profile();
  other.user.id = other.session.userId = "user-b";
  other.session.id = "session-b";
  f.changeSession(other);
  assert.equal((await app.account.profile()).email, email);
  assert.throws(() => app.start({}), /Sign in/);
  assert.deepEqual(await app.status(), { ready: false, requiresSignIn: true });
  assert.equal(f.calls.includes("draft"), false);
});

test("a locked secure store preserves sign-in without plaintext fallback", async () => {
  const f = fixture({ writable: false }), app = f.launch();
  assert.equal(await app.account.auth(email, "12345678"), "ok");
  assert.equal((await app.status()).accountId, userId);
  assert.deepEqual(f.store.read(), { companionAccountToken: "unrelated", other: true });
  assert.deepEqual(await f.launch().status(), { ready: false, requiresSignIn: true });
});

test("the local packaged shared-account bridge is absent on remote, legacy and unpackaged pages", () => {
  const preload = readFileSync(new URL("./preload.cjs", import.meta.url), "utf8");
  const local = "http://127.0.0.1:42424";
  function bridge(args, origin = local) {
    let value;
    vm.runInNewContext(preload, { process: { argv: ["--omb-local-origin=" + local, ...args] }, location: { origin },
      require: () => ({ contextBridge: { exposeInMainWorld: (_name, api) => { value = api; } }, ipcRenderer: { on() {} } }) });
    return value.paidPlanChat;
  }
  const desktop = "--omb-company-desktop=1", shared = "--startupbot-shared-account";
  assert.equal(typeof bridge([desktop, shared]).start, "function");
  for (const args of [[desktop], [shared], [desktop, "--startupbot-personal-inbox"], [desktop, shared, "--openmausbot-remote-client"]]) {
    assert.equal(bridge(args), undefined);
  }
  assert.equal(bridge([desktop, shared], "https://remote.example.test"), undefined);
  assert.equal(sharedAccount("https://staging.example.test", () => ({}), {}).planSession, undefined);
});
