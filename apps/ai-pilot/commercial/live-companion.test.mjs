import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { nativeAccount } from "../../../electron/native-mobile-account.mjs";
import { companionServer, companionSettings } from "./live-companion.mjs";
import { listenLive } from "./live-listeners.mjs";
import { consumption } from "./consumption.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";

const origin = "https://billing.example.test";
const accounts = "https://accounts.example.test";
const mobileOrigin = "https://mobile.example.test";
const address = server => "http://127.0.0.1:" + server.address().port;

test("native service is opt-in, separately pinned and cannot share the web or identity origin", () => {
  assert.equal(companionSettings({ origin, accounts }, {}, 8719), undefined);
  const settings = (url, pin, port) => companionSettings({ origin, accounts, mobileOrigin: url },
    { STARTUPBOT_LIVE_MOBILE_ORIGIN: pin, AI_LIVE_MOBILE_PORT: port }, 8719);
  assert.deepEqual(settings(mobileOrigin, mobileOrigin), { accountOrigin: accounts, mobileOrigin, port: 8720 });
  for (const url of [origin, accounts, "http://m.example.test", mobileOrigin + "/api", mobileOrigin + ":8443"])
    assert.throws(() => settings(url, url), /live_mobile_origin/);
  assert.throws(() => settings(mobileOrigin), /live_mobile_origin/);
  assert.throws(() => settings(undefined, undefined, "8720"), /live_mobile_origin/);
  for (const port of ["", "-1", "8719", "65536", "2e3"])
    assert.throws(() => settings(mobileOrigin, mobileOrigin, port), /live_mobile_port/);
});

test("a second listener bind failure releases the first", async t => {
  const busy = createServer();
  busy.listen(0, "127.0.0.1");
  await once(busy, "listening");
  t.after(() => busy.close());
  const web = createServer(() => {}), native = createServer(() => {});
  await assert.rejects(listenLive([{ server: web, port: 0 }, { server: native, port: busy.address().port }]),
    { code: "EADDRINUSE" });
  assert.equal(web.listening, false);
  assert.equal(native.listening, false);
});

test("disconnected requests still drain before either ledger is released", { timeout: 15000 }, async t => {
  const waiting = Promise.withResolvers(), disconnected = Promise.withResolvers(), arrived = Promise.withResolvers();
  let settled = false;
  const server = createServer(async (_, res) => {
    res.on("close", disconnected.resolve);
    arrived.resolve();
    await waiting.promise;
    settled = true;
  });
  const close = await listenLive([{ server, port: 0 }]);
  t.after(() => { waiting.resolve(); return close(); });
  const controller = new AbortController();
  const response = fetch(address(server), { signal: controller.signal }).catch(error => error.name);
  await arrived.promise;
  controller.abort();
  assert.equal(await response, "AbortError");
  await disconnected.promise;
  const stopping = close();
  assert.equal(stopping, close());
  let finished = false;
  stopping.then(() => { finished = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  waiting.resolve();
  await stopping;
  assert.equal(settled, true);
});

test("native sign-in, hydration, plan work and logout share the paid account without a wallet", { timeout: 20000 }, async t => {
  const { s, ai, calls } = inferenceFixture();
  const commercial = consumption(s, ai, ["a"]);
  const { discovery } = await import("../../../cloudflare/startupbot-accounts/discovery.mjs");
  const { database, feed } = await import("../../../cloudflare/startupbot-accounts/discovery-fixture.mjs");
  const db = database();
  t.after(() => db.sql.close());
  let supported = false;
  const inviteGatewayKey = "g".repeat(40);
  const people = new Map();
  const http = async (raw, init) => {
    const url = new URL(raw);
    assert.equal(url.origin, accounts);
    const token = new Headers(init.headers).get("authorization")?.slice(7);
    if (url.pathname.endsWith("/send-verification-otp")) return Response.json({ success: true });
    if (url.pathname.endsWith("/sign-in/email-otp")) {
      const { email } = JSON.parse(init.body);
      const user = { id: email.split("@")[0], email, emailVerified: true };
      const key = randomUUID();
      people.set(key, user);
      return Response.json({ user }, { headers: { "set-auth-token": key } });
    }
    if (url.pathname === "/v1/friend-referral" && people.has(token)) {
      if (!supported) return Response.json({ error: "not_found" }, { status: 404 });
      assert.equal(init.headers.get("origin"), accounts);
      assert.deepEqual(JSON.parse(init.body), {});
      return Response.json({ sender: people.get(token).email, code: "a".repeat(24) });
    }
    if (url.pathname === "/v1/friend-invites" && people.has(token)) {
      assert.equal(init.headers.get("x-startupbot-invite-gateway"), inviteGatewayKey);
      assert.match(init.headers.get("x-startupbot-invite-peer"), /^[0-9a-f]{64}$/);
      assert.equal(init.headers.get("origin"), accounts);
      assert.deepEqual(JSON.parse(init.body), { sender: people.get(token).email, email: "friend@example.test", lang: "ps" });
      return Response.json({ accepted: true }, { status: 202 });
    }
    if (url.pathname === "/v1/discovery" && people.has(token)) {
      const id = people.get(token).id;
      db.account(id);
      return discovery(db, id, JSON.parse(init.body), "VN", feed);
    }
    if (url.pathname === "/v1/me" && people.has(token)) return Response.json({ user: people.get(token) });
    if (url.pathname.endsWith("/sign-out")) return Response.json({ success: people.delete(token) });
    return Response.json({}, { status: 401 });
  };
  const phone = await companionServer({ accountOrigin: accounts, mobileOrigin, inviteGatewayKey }, commercial, http);
  const close = await listenLive([{ server: phone.server, port: 0 }]);
  t.after(async () => { await close(); phone.dispose(); s.db.close(); });
  const url = address(phone.server);
  const request = async (path, token, data, status = 200) => {
    const res = await fetch(url + path, {
      method: data ? "POST" : "GET",
      headers: { "content-type": "application/json", "x-startupbot-client": "companion",
        ...(token ? { authorization: "Bearer " + token } : { origin: mobileOrigin }) },
      body: data && JSON.stringify(data),
    });
    assert.equal(res.status, status, path);
    assert.equal(res.headers.has("set-cookie") && path === "/mobile/login", false);
    return res.json();
  };
  const login = async email => {
    const payload = { client: "companion", email };
    assert.equal((await request("/mobile/code", null, payload)).desktopHandoff, false);
    const result = await request("/mobile/login", null, { ...payload, otp: "12345678", desktopDrafts: "deny" });
    assert.equal(result.environment.environmentId, "startupbot-mobile:" + mobileOrigin);
    return result.token;
  };
  const token = await login("a@example.test");
  const invitation = { sender: "a@example.test", email: "friend@example.test", lang: "ps" };
  await request("/api/friend-invites", token, undefined, 503);
  supported = true;
  assert.deepEqual(await request("/api/friend-invites", token), { sender: invitation.sender, code: "a".repeat(24) });
  await request("/api/friend-invites", token, { ...invitation, sender: "other@example.test" }, 400);
  assert.deepEqual(await request("/api/friend-invites", token, invitation, 202), { accepted: true });
  const read = { action:"read", lang:"en", region:"auto" };
  const update = await request("/api/discovery", token, read);
  assert.equal(update.settings.enabled, false);
  const save = { action:"save", owner:update.owner, revision:update.revision,
    preferences:{ follow:["coding"], mute:["robotics"], learn:false, measure:false } };
  await request("/api/discovery", token, save);
  await request("/api/discovery", token, save, 409);
  assert.equal((await request("/api/discovery", token, read)).blog[1].title, "Coding");
  for (const path of ["/wallet", "/plans", "/admin", "/mobile", "/checkout"])
    await request(path, token, undefined, 404);
  for (const path of ["/checkout", "/webhooks/paddle", "/mobile/send", "/v1/chat/completions"])
    await request(path, token, {}, 404);
  await request("/mobile/login", null, { client: "desktop-account" }, 400);
  const stream = await fetch(url + "/api/events?mobileStream=1", { headers: { authorization: "Bearer " + token } });
  assert.match(new TextDecoder().decode((await stream.body.getReader().read()).value), /"hello"/);
  assert.deepEqual(await request("/api/bots?messages=50", token), { bots: [], groups: [], planOnly: true });
  assert.deepEqual(await request("/api/instances", token), { instances: [] });
  const { account } = await request("/api/mobile-history", token);
  const usage = await request("/api/account-usage", token);
  assert.equal(account, "a");
  assert.deepEqual(usage, { account, unit: "microUSD", available: 0, expires: null,
    byokTodayUTC: { settled: 0, pending: 0 }, byokPendingBeforeTodayUTC: 0, commercial: JSON.parse(JSON.stringify(commercial.usage(account))) });
  const { models, period } = usage.commercial;
  const body = { account, id: randomUUID(), text: "Write a reply", model: models[0], period };
  const reply = await request("/api/commercial-draft", token, body);
  assert.ok(reply.commercial.used > 0);
  assert.equal(reply.commercial.used, s.active(account).spent);
  assert.equal(calls.length, 1);
  const desktop = nativeAccount(mobileOrigin, () => {}, (input, init) =>
    fetch(url + input.slice(mobileOrigin.length), init));
  try {
    assert.deepEqual(await desktop.run("code", { email:"a@example.test" }), {ok:true});
    assert.deepEqual(await desktop.run("login", { otp:"12345678",save:true }), {ok:true});
    assert.deepEqual(await desktop.run("read"), {empty:true});
    const report = await desktop.run("usage");
    assert.equal(report.commercial.used, reply.commercial.used);
    assert.equal(report.breakdown[0].models[0].model, models[0]);
    assert.equal(report.breakdown[0].cost, reply.commercial.used);
    assert.equal(calls.length, 1);
    assert.deepEqual(await desktop.run("logout"), {ok:true});
    assert.deepEqual(await desktop.run("usage"), {error:"expired"});
  } finally {
    desktop.dispose();
  }
  const second = await login("b@example.test");
  assert.equal((await request("/api/discovery", second, read)).settings.enabled, false);
  await request("/api/discovery", second, save, 409);
  assert.equal(Object.hasOwn(await request("/api/account-usage", second), "commercial"), false);
  await request("/api/auth/logout", token, {});
  await request("/api/discovery", token, read, 401);
  await request("/api/account-usage", token, undefined, 401);
  await close();
});

test("a connected phone sends slip and automatic printing commands to its own counter", async t => {
  const { s, ai } = inferenceFixture();
  const account = "shop@example.test", signed = randomUUID();
  const user = { id: "shop", email: account, emailVerified: true };
  const binding = "a".repeat(64), counterBinding = "b".repeat(64);
  const scope = { slot: "shop", thread: "active", revision: 2, authority: 1, consent: true };
  const order = { id: "DH001", at: 123, revision: 1, phase: "kitchen", items: [], total: 10000, fee: 0 };
  const calls = [];
  let counterError;
  const http = async (raw, init) => {
    const url = new URL(raw);
    assert.equal(url.origin, accounts);
    if (url.pathname === "/api/auth/sign-in/email-otp")
      return Response.json({ user }, { headers: { "set-auth-token": signed } });
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + signed);
    if (url.pathname === "/v1/me") return Response.json({ user });
    const command = JSON.parse(init.body);
    if (url.pathname === "/v1/connections/zalo") {
      if (command.action === "identity") return Response.json({ account, binding });
      assert.equal(command.action, "sync");
      assert.equal(command.binding, binding);
      return Response.json({ ...scope, phase: "active", shop: { automatic: true, products: [] },
        orders: [order], printer: { enabled: true }, inventory: { enabled: true, rows: [] } });
    }
    assert.equal(url.pathname, "/v1/connections/business");
    assert.equal(init.method, "POST");
    if (command.action === "identity") return Response.json({ account, binding: counterBinding });
    calls.push(command);
    if (counterError) return Response.json(counterError.body, { status: counterError.status });
    return Response.json({ ok: true });
  };
  const phone = await companionServer({ accountOrigin: accounts, mobileOrigin }, consumption(s, ai, ["shop"]), http);
  const close = await listenLive([{ server: phone.server, port: 0 }]);
  t.after(async () => { await close(); phone.dispose(); s.db.close(); });
  const post = async (path, body, token, status = 200) => {
    const res = await fetch(address(phone.server) + path, {
      method: "POST", headers: { "content-type": "application/json", "x-startupbot-client": "companion",
        ...(token ? { authorization: "Bearer " + token } : { origin: mobileOrigin }) }, body: JSON.stringify(body),
    });
    assert.equal(res.status, status, path + " " + (body.action ?? "login"));
    return res.json();
  };
  const { token } = await post("/mobile/login", { client: "companion", email: account, otp: "12345678", desktopDrafts: "deny" });
  const command = { ...scope, binding, action: "printSlip", id: order.id, orderAt: order.at, orderRevision: order.revision };
  await post("/api/connections/business", command, token, 404);
  const path = "/api/connections/retail";
  assert.deepEqual(await post(path, {action:"identity"}, token), {account, binding:counterBinding});
  await post(path, {action:"list",binding:counterBinding}, token);
  assert.deepEqual(calls.shift(),{action:"list",version:1,binding:counterBinding});
  for (const action of ["posStart","posClaim","posReceipt","saleVerify","transfer","applyPrices"])
    await post(path, {action,binding:counterBinding}, token,400);
  const connect={action:"connect",provider:"sapo",store:"shop",key:"test",secret:"test",binding:counterBinding};
  await post(path, connect, token,400);
  await post(path, {...connect,consent:true,proof:"station"}, token,400);
  await post(path, {...connect,consent:true}, token);
  assert.deepEqual(calls.shift(),{...connect,version:1,consent:true});
  await post("/api/connections/zalo", { ...command, revision: 1 }, token, 409);
  await post("/api/connections/zalo", command, token);
  await post("/api/connections/zalo", { ...scope, binding, action: "printMode", mode: "auto" }, token);
  const target = { ...scope, binding: counterBinding, version: 1 };
  assert.deepEqual(calls, [{ ...target, action: "posPrint", order: order.id },
    { ...target, action: "posMode", automatic: true, showInZalo: true }]);
  const transfer = { ...scope, action: "transfer", binding: counterBinding, provider: "sapo", link: "store", order: order.id, token: "preview" };
  for (const [status, body, expected] of [
    [409, { error: { code: "refresh" } }, "retail_preview_required"],
    [409, { error: { code: "check_destination" } }, "shop_changed"],
    [409, { error: { code: "shop_changed" } }, "shop_changed"],
    [409, { error: "refresh" }, "shop_changed"],
    [409, { error: { code: "refresh" }, result: "unknown" }, "shop_changed"],
    [503, { error: { code: "refresh" } }, null],
  ]) {
    counterError = { status, body };
    const result = await post(path, transfer, token, status);
    if (expected === null) assert.notEqual(result.error, "retail_preview_required");
    else assert.deepEqual(result, { error: expected });
  }
  assert.equal(calls.filter(c => c.action === "transfer").length, 6);
});

test("commercial companion exchanges browser approval only through the configured issuer", async t => {
  const email = "phone@example.test", code = "ABCDEF1234", secret = "a".repeat(64);
  const user = { id: "phone", email, emailVerified: true };
  const signed = randomUUID(), retries = [];
  const http = async (raw, init) => {
    const url = new URL(raw);
    assert.equal(url.origin, accounts);
    if (url.pathname === "/v1/device/start") {
      assert.deepEqual(JSON.parse(init.body), { email });
      return Response.json({ code, secret });
    }
    if (url.pathname === "/v1/device/poll") {
      assert.deepEqual(JSON.parse(init.body), { code, secret });
      retries.push(new Headers(init.headers).get("idempotency-key"));
      if (retries.length === 1) return Response.json({ pending: true }, { status: 202 });
      return Response.json({ user }, { headers: { "set-auth-token": signed } });
    }
    assert.equal(url.pathname, "/v1/me");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + signed);
    return Response.json({ user });
  };
  const { s, ai } = inferenceFixture();
  const phone = await companionServer({ accountOrigin: accounts, mobileOrigin }, consumption(s, ai, ["phone"]), http);
  const close = await listenLive([{ server: phone.server, port: 0 }]);
  t.after(async () => { await close(); phone.dispose(); s.db.close(); });
  const device = async (action, payload, status = 200) => {
    const res = await fetch(address(phone.server) + "/mobile/device/" + action, {
      method: "POST", headers: { "content-type": "application/json", origin: mobileOrigin, "x-startupbot-client": "companion" },
      body: JSON.stringify({ client: "companion", ...payload }),
    });
    assert.equal(res.status, status, action);
    assert.equal(res.headers.has("set-cookie"), false);
    assert.equal(res.headers.has("set-auth-token"), false);
    return res.json();
  };
  await device("start", { email, client: "desktop-account" }, 400);
  await device("approve", { code }, 404);
  assert.deepEqual(await device("issuer", {}), { issuer: accounts });
  assert.deepEqual(await device("start", { email }), { issuer: accounts, code, secret, desktopHandoff: false });
  assert.deepEqual(await device("poll", { email, code, secret }, 202), { pending: true });
  const result = await device("poll", { email, code, secret });
  assert.ok(result.token && result.token !== signed);
  assert.equal(result.environment.environmentId, "startupbot-mobile:" + mobileOrigin);
  const retry = await device("poll", { email, code, secret });
  assert.equal(retry.token, result.token);
  assert.equal(retries.length, 3);
  assert.ok(retries[0] && retries.every(key => key === retries[0]));
});
