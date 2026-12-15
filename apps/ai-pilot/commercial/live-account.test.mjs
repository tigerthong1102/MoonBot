import { runInNewContext } from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHmac } from "node:crypto";
import { Ledger } from "../ledger.mjs";
import { accountServer, liveAccountServer } from "./account.mjs";
import { setup } from "./deployment-fixture.mjs";
import { fixture, id } from "./paddle-fixture.mjs";
import { periods } from "./periods.mjs";
import { models } from "./inference.mjs";
import { workEngine } from "./work.mjs";

function liveFixture(t, plan) {
  const { c, env, http, live, notification } = setup("live");
  env.STARTUPBOT_LIVE_ORIGIN = c.origin;
  c.liveAccess = "listed";
  const s = periods(new Ledger(":memory:"), "live");
  t.after(() => s.db.close());
  const upstream = fixture(plan);
  t.after(() => upstream.s.db.close());
  s.db.exec("CREATE TABLE ai_keys(grantId TEXT, cap INTEGER, state TEXT)");
  workEngine(s, Buffer.alloc(32), async () => assert.fail("unexpected inference"));
  const transaction = upstream.t;
  transaction.checkout.url = c.origin + "/checkout?_ptxn=" + transaction.id;
  const writes = [];
  const drift = { amount: null };
  const paddle = async (raw, init) => {
    const url = new URL(raw);
    assert.equal(url.origin, "https://api.paddle.com");
    assert.equal(init.headers.Authorization, "Bearer " + env.PADDLE_API_KEY);
    if (init.method === "PATCH") {
      assert.equal(url.pathname, "/subscriptions/" + upstream.sub.id);
      const body = JSON.parse(init.body);
      assert.equal(body.proration_billing_mode, "do_not_bill");
      writes.push(body.items[0].price_id);
      return Response.json({ data: upstream.sub });
    }
    if (init.method === "POST") {
      const body = JSON.parse(init.body);
      writes.push(url.pathname);
      if (url.pathname === "/customers")
        return Response.json({ data: { id: transaction.customer_id, email: body.email } });
      assert.equal(url.pathname, "/transactions");
      transaction.custom_data = body.custom_data;
      return Response.json({ data: { ...transaction, status: "ready" } });
    }
    if (url.pathname === "/transactions/" + transaction.id) return Response.json({ data: transaction });
    if (url.pathname === "/subscriptions/" + upstream.sub.id) return Response.json({ data: upstream.sub });
    const result = await http(raw, init);
    if (drift.amount && url.pathname === "/prices/" + c.plus.price) {
      const changed = await result.json();
      changed.data.unit_price.amount = drift.amount;
      return Response.json(changed);
    }
    return result;
  };
  const client = {
    verifyOTP: async (email) => ({ accountToken: email }),
    me: async (token, options) => {
      assert.equal(options.requireVerifiedEmail, true);
      return { id: token.split("@")[0], email: token };
    },
  };
  const funds = s.funding = { snapshot: () => ({ renewals: 0 }), refresh: async () => {}, requireCoverage() {} };
  const ai = { fundingGuard: funds, refreshRoutes: async () => models };
  const start = () => liveAccountServer(s, c, env, ai, { client, http: paddle });
  const serve = async () => {
    const { server, payments, owners } = await start();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const origin = "http://127.0.0.1:" + server.address().port;
    const post = (path, cookie = "", data = {}) => fetch(origin + path, {
      method: "POST", headers: { cookie, origin: c.origin, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const login = (id) => post("/login", "", { email: id + "@example.org", otp: "00000000" });
    return { origin, post, login, payments, owners };
  };
  return { c, env, s, ai, funds, live, notification, start, serve, writes, upstream, drift };
}

test("a verified downgrade survives AI outages without admitting upgrades or bypassing sales controls", async (t) => {
  const { plans } = await import("./catalog.mjs");
  const { c, s, serve, ai, funds, writes, upstream, live } = liveFixture(t, plans[1]);
  const { login, post, payments } = await serve();
  const cookie = (await login("a")).headers.get("set-cookie").split(";")[0];
  const { view } = await (await post("/account", cookie)).json();
  s.run("UPDATE ai_controls SET paused=0");
  assert.equal((await post("/checkout", cookie, { view, plan: "super", revision: 1 })).status, 200);
  await payments.reconcile(upstream.t.id);
  const profile = await (await post("/account", cookie)).json();
  const change = (plan) => post("/manage", cookie, {
    view, action: "change", plan, revision: profile.revision, subscriptionView: profile.subscriptionView,
    amount: profile.plans.find((p) => p.id === plan).amount,
  });
  const offline = async () => { throw new Error("offline"); };
  ai.refreshRoutes = funds.refresh = offline;
  assert.equal((await change("ultra")).status, 503);
  const merchant = live["/verifications?verification_type=onboarding"][0];
  merchant.status = "action_required";
  assert.equal((await change("plus")).status, 409);
  merchant.status = "completed";
  const freeze = () => s.run("UPDATE ai_periods SET frozen=1");
  await assert.rejects(payments.manage("a", "change", "plus", freeze, 1), /subscription_changed/);
  s.run("UPDATE ai_periods SET frozen=0");
  s.run("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
  assert.equal((await change("plus")).status, 409);
  s.run("UPDATE ai_controls SET paused=0 WHERE scope='checkout'");
  assert.deepEqual(writes, ["/customers", "/transactions"]);
  assert.equal((await change("plus")).status, 200);
  assert.deepEqual(writes, ["/customers", "/transactions", c.plus.price]);
  assert.equal(s.contract("a").nextPlan, "plus");
  assert.equal(s.active("a").plan, "super");
});

test("delisted buyers keep history but cannot restart an expired Live subscription", async (t) => {
  const { c, s, serve, writes, upstream } = liveFixture(t);
  delete c.owners;
  c.liveAccess = "verified";
  const first = await serve();
  const cookie = (await first.login("former")).headers.get("set-cookie").split(";")[0];
  const { view } = await (await first.post("/account", cookie)).json();
  s.run("UPDATE ai_controls SET paused=0");
  const input = { view, plan: "plus", revision: 1 };
  assert.equal((await first.post("/checkout", cookie, input)).status, 200);
  c.liveAccess = "listed";
  c.owners = ["a"];
  const second = await serve();
  const again = (await second.login("former")).headers.get("set-cookie").split(";")[0];
  const pending = await (await second.post("/account", again)).json();
  assert.equal(pending.accepting, true);
  const resumed = await second.post("/checkout", again, { ...input, view: pending.view });
  assert.equal((await resumed.json()).url, upstream.t.checkout.url);
  assert.deepEqual(writes, ["/customers", "/transactions"]);
  upstream.t.billing_period = {
    starts_at: new Date(Date.now() - 32 * 86400000).toISOString(),
    ends_at: new Date(Date.now() - 2 * 86400000).toISOString(),
  };
  await first.payments.reconcile(upstream.t.id);
  upstream.sub.status = "canceled";
  await first.payments.refresh(s.contract("former"));
  assert.ok(s.restartable(s.contract("former")));
  const profile = await (await second.post("/account", again)).json();
  assert.equal(profile.state, "canceled");
  assert.equal(profile.payments.length, 1);
  assert.equal(profile.restart, true);
  upstream.t.id = id("txn", 2);
  upstream.t.checkout.url = c.origin + "/checkout?_ptxn=" + upstream.t.id;
  const result = await second.post("/checkout", again, { ...input, view: profile.view });
  assert.equal(result.status, 409);
  assert.equal((await result.json()).error, "checkout_restricted");
  assert.equal(profile.accepting, false);
  assert.equal(s.get("SELECT count(*) n FROM orders").n, 1);
  assert.deepEqual(writes, ["/customers", "/transactions"]);
});

test("Live requires a reviewed origin, published prices, provider funding and separate buyer identities", async (t) => {
  const { s, c, env, ai, start, live, notification } = liveFixture(t);
  assert.throws(() => accountServer(s, c, {}, ai), /staging_only/);
  for (const [object, key, value, reason] of [
    [env, "STARTUPBOT_LIVE_ORIGIN", undefined, /live_configuration/],
    [env, "PADDLE_ENVIRONMENT", "sandbox", /live_configuration/],
    [env, "PAYOS_MODE", "verify-only", /live_configuration/],
    [c, "owners", [c.admin], /live_accounts/],
    [c, "liveAccess", "verified", /live_accounts/],
    [c, "clientToken", "test_fake", /client_token/],
    [ai, "fundingGuard", null, /live_funding_required/],
    [live["/verifications?verification_type=onboarding"][0], "status", "in_review", /merchant_in_review/],
    [notification, "active", false, /notification_review/],
  ]) {
    const previous = object[key];
    object[key] = value;
    await assert.rejects(start(), reason);
    object[key] = previous;
  }
});

test("listed buyers use the Live page and receive one grant only after verified payment", async (t) => {
  const { s, c, env, live, serve, writes, upstream } = liveFixture(t);
  const { origin, post, login, payments } = await serve();
  assert.equal((await login("other")).status, 409);
  const cookie = (await login("a")).headers.get("set-cookie").split(";")[0];
  const profile = () => post("/account", cookie).then((r) => r.json());
  const { view, environment, code } = await profile();
  assert.equal(environment, "live");
  assert.equal(code, undefined);
  assert.equal((await post("/referral", cookie, { view })).status, 403);
  assert.equal((await post("/payos", cookie, { view })).status, 403);
  const get = (path) => fetch(origin + path);
  assert.doesNotMatch(await (await get("/")).text(), /thử nghiệm|bản thử|payOS/i);
  assert.equal((await get("/checkout")).status, 200);
  assert.equal((await get("/checkout?_ptxn=bad")).status, 400);
  const duplicate = "?_ptxn=" + upstream.t.id + "&_ptxn=" + upstream.t.id;
  assert.equal((await get("/checkout" + duplicate)).status, 400);
  assert.equal((await get("/" + duplicate)).status, 400);
  const buy = () => post("/checkout", cookie, { view, plan: "plus", revision: 1 });
  assert.equal((await buy()).status, 409);
  s.run("UPDATE ai_controls SET paused=0 WHERE scope='checkout'");
  assert.equal((await buy()).status, 409);
  assert.equal((await profile()).accepting, false);
  s.run("UPDATE ai_controls SET paused=0");
  assert.equal((await profile()).accepting, true);
  assert.ok((await (await get("/plans")).json()).plans.every((p) => !p.available));
  const merchant = live["/verifications?verification_type=onboarding"][0];
  merchant.status = "action_required";
  assert.equal((await buy()).status, 409);
  assert.deepEqual(writes, []);
  merchant.status = "completed";
  const first = await (await buy()).json();
  assert.equal(first.url, upstream.t.checkout.url, JSON.stringify(first));
  assert.equal((await (await buy()).json()).url, first.url);
  assert.deepEqual(writes, ["/customers", "/transactions"]);
  assert.doesNotMatch(await (await get("/checkout")).text(), /<script/);
  const path = first.url.slice(c.origin.length);
  const load = (session, url = path) => fetch(origin + url, { headers: { cookie: session } });
  const other = (await login("b")).headers.get("set-cookie").split(";")[0];
  assert.equal((await get(path)).status, 401);
  assert.equal((await load(other)).status, 403);
  assert.equal((await load(cookie, "/checkout?_ptxn=" + id("txn", 9))).status, 403);
  const verify = (session, expected) => fetch(origin + path, {
    method: "HEAD", headers: { cookie: session, "X-Checkout-View": expected },
  });
  const response = await load(cookie);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-security-policy"), /connect-src 'self'/);
  const page = await response.text();
  const paymentView = page.match(/data-checkout-view="([a-f0-9]{64})"/)?.[1];
  assert.ok(paymentView && paymentView !== view);
  assert.equal((await verify(other, paymentView)).status, 403);
  assert.equal((await verify(cookie, "stale")).status, 403);
  assert.equal((await verify(cookie, paymentView)).status, 204);
  const anotherSession = (await login("a")).headers.get("set-cookie").split(";")[0];
  assert.equal((await verify(anotherSession, paymentView)).status, 403);
  assert.match(page, /Thanh toán thật/);
  assert.doesNotMatch(page, /Sandbox/);
  const script = await (await get("/checkout.js")).text();
  assert.match(script, /live_fake/);
  assert.ok(!script.includes(env.PADDLE_API_KEY) && !script.includes(env.PADDLE_WEBHOOK_SECRET));
  const redirects = [];
  let checkout;
  const events = {};
  let closed = 0;
  const context = {
    document: { documentElement: { dataset: { checkoutView: paymentView } } },
    window: {
      addEventListener(key, fn) { events[key] = fn; },
      Paddle: { Initialize(options) { checkout = options; }, Checkout: { close() { closed++; } } },
    },
    BroadcastChannel: class {
      constructor(name) { assert.equal(name, "startupbot-commercial"); }
      addEventListener(key, fn) { events[key] = fn; }
    },
    fetch(url, options) {
      assert.equal(url, path);
      assert.equal(options.method, "HEAD");
      assert.equal(options.mode, "same-origin");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers["X-Checkout-View"], paymentView);
      return verify(cookie, paymentView);
    },
    location: { pathname: "/checkout", search: path.slice("/checkout".length), replace(url) { redirects.push(url); } },
  };
  await runInNewContext(script, context);
  assert.equal(checkout.token, c.clientToken);
  checkout.eventCallback({ name: "checkout.closed" });
  assert.deepEqual(redirects, []);
  checkout.eventCallback({ name: "checkout.completed" });
  assert.deepEqual(redirects, ["/?checkout=returned"]);
  await get(redirects[0]);
  events.message();
  assert.equal(closed, 1);
  assert.equal(redirects.at(-1), "/");
  checkout = undefined;
  await runInNewContext(script, { ...context, fetch: () => verify(other, paymentView) });
  assert.equal(checkout, undefined);
  assert.equal(redirects.at(-1), "/");
  assert.equal((await profile()).period, undefined);
  const [body] = upstream.event();
  const ts = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", env.PADDLE_WEBHOOK_SECRET).update(ts + ":").update(body).digest("hex");
  for (let i = 0; i < 2; i++) {
    const res = await fetch(origin + "/webhooks/paddle", {
      method: "POST", body, headers: { "Paddle-Signature": "ts=" + ts + ";h1=" + signature },
    });
    assert.equal(res.status, 200);
    await payments.drain();
  }
  assert.equal((await load(cookie)).status, 403);
  assert.equal((await profile()).period?.allowance, 10000000);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 1);
});

test("verified registration accepts a new issuer account without making the administrator a buyer", async (t) => {
  const { c, serve } = liveFixture(t);
  delete c.owners;
  c.liveAccess = "verified";
  const { login, owners } = await serve();
  assert.equal((await login("new-buyer")).status, 200);
  assert.equal(owners.includes(c.admin), false);
  assert.deepEqual(owners.map((o) => o), ["new-buyer"]);
});

test("a changed price or missing model blocks a new order before provider writes", async (t) => {
  const { drift, s, ai, serve, writes } = liveFixture(t);
  const { login, post } = await serve();
  const cookie = (await login("a")).headers.get("set-cookie").split(";")[0];
  const { view } = await (await post("/account", cookie)).json();
  const buy = () => post("/checkout", cookie, { view, plan: "plus", revision: 1 });
  s.run("UPDATE ai_controls SET paused=0");
  ai.refreshRoutes = async () => [];
  assert.equal((await (await buy()).json()).error, "model_unavailable");
  ai.refreshRoutes = async () => models;
  drift.amount = "1901";
  const mismatch = await buy();
  assert.equal(mismatch.status, 409);
  assert.equal((await mismatch.json()).error, "price_review");
  assert.deepEqual(writes, []);
  assert.equal(s.get("SELECT count(*) n FROM orders").n, 0);
});
