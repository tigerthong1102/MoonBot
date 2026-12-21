import { ControlPlaneError } from "../../../electron/control-plane-client.mjs";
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
      if (url.pathname === "/customers/" + transaction.customer_id + "/portal-sessions") {
        assert.deepEqual(body.subscription_ids, [upstream.sub.id]);
        return Response.json({ data: { urls: { general: { overview: "https://customer.paddle.com/example" } } } });
      }
      if (url.pathname === "/subscriptions/" + upstream.sub.id + "/cancel") {
        assert.equal(body.effective_from, "next_billing_period");
        return Response.json({ data: upstream.sub });
      }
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
  const mailLanguages = [];
  const client = {
    requestOTP: async (_email, language) => { mailLanguages.push(language); },
    verifyOTP: async (email) => ({ accountToken: email }),
    me: async (token, options) => {
      assert.equal(options.requireVerifiedEmail, true);
      return { id: token.split("@")[0], email: token };
    },
  };
  const funds = s.funding = { snapshot: () => ({ renewals: 0, status: "funded", headroom: 300000000, shortfall: 0 }), refresh: async () => {}, requireCoverage() {} };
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
  return { client, mailLanguages, c, env, s, ai, funds, live, notification, start, serve, writes, upstream, drift };
}

test("a verified downgrade survives AI outages without admitting upgrades or bypassing sales controls", async (t) => {
  const { plans } = await import("./catalog.mjs");
  const { c, s, serve, ai, funds, writes, upstream, live } = liveFixture(t, plans[1]);
  const { login, post, payments } = await serve();
  const cookie = (await login("a")).headers.get("set-cookie").split(";")[0];
  await agreeToModels(post, cookie);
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
  await agreeToModels(first.post, cookie);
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
  await agreeToModels(post, cookie);
  const profile = () => post("/account", cookie).then((r) => r.json());
  const { view, environment, code } = await profile();
  assert.equal(environment, "live");
  assert.equal(code, undefined);
  assert.equal((await post("/referral", cookie, { view })).status, 403);
  assert.equal((await post("/payos", cookie, { view })).status, 403);
  const get = (path) => fetch(origin + path);
  const home = await (await get("/")).text();
  assert.doesNotMatch(home, /thử nghiệm|bản thử|payOS/i);
  assert.match(home, /data-billing="listed"/);
  assert.equal((await get("/billing-language.js")).status, 200);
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
  const listed = await (await get("/plans")).json();
  assert.equal(listed.publicCheckout, false);
  assert.ok(listed.plans.every((p) => !p.available));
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
  assert.match(page, /Real payment via Paddle/);
  assert.equal(page.split('href="/?checkout=returned"').length, 3);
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
  assert.equal((await profile()).period?.allowance, 15000000);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 1);
  const current = s.catalog.read();
  const renamed = current.plans.map(p => p.id === "plus" ? { ...p, name: "Updated Plus" } : p);
  s.catalog.publish(c.admin, current.revision, renamed);
  const { payments: history } = await profile();
  assert.deepEqual(history.map(p => [p.name, p.amount, p.tax, p.retainedTax]), [["StartupBot Plus", 1900, 0, null]]);
  for (const [index, action] of ["cancel", "pause", null].entries()) {
    upstream.sub.scheduled_change = action && { action };
    upstream.sub.updated_at = new Date(Date.parse(upstream.sub.updated_at) + 1000).toISOString();
    const event = JSON.parse(upstream.event("subscription.updated", index + 2)[0]);
    event.data.id = upstream.sub.id;
    const raw = JSON.stringify(event);
    const sig = createHmac("sha256", env.PADDLE_WEBHOOK_SECRET).update(ts + ":" + raw).digest("hex");
    const res = await fetch(origin + "/webhooks/paddle", {
      method: "POST", body: raw, headers: { "Paddle-Signature": "ts=" + ts + ";h1=" + sig },
    });
    assert.equal(res.status, 200);
    await payments.drain();
    const account = await profile();
    assert.equal(account.state, "active");
    assert.equal(account.renew, action ? 0 : 1);
    assert.equal(account.scheduledAction, action);
    assert.equal(account.period.allowance, 15000000);
  }
});

test("verified registration accepts a new issuer account without making the administrator a buyer", async (t) => {
  const { c, s, serve, writes } = liveFixture(t);
  delete c.owners;
  c.liveAccess = "verified";
  const { login, owners, origin } = await serve();
  assert.match(await (await fetch(origin + "/")).text(), /data-billing="verified"/);
  const plans = async () => (await fetch(origin + "/plans")).json();
  assert.equal((await plans()).publicCheckout, false);
  s.run("UPDATE ai_controls SET paused=0");
  const available = await plans();
  assert.equal(available.publicCheckout, true);
  assert.ok(available.plans.every((p) => p.available));
  const hidden = available.plans.map((p) => ({ ...p, available: false }));
  s.catalog.publish(c.admin, available.revision, hidden);
  assert.equal((await plans()).publicCheckout, false);
  assert.deepEqual(writes, []);
  assert.equal((await login("new-buyer")).status, 200);
  assert.equal(owners.includes(c.admin), false);
  assert.deepEqual(owners.map((o) => o), ["new-buyer"]);
});

test("a changed price or missing model blocks a new order before provider writes", async (t) => {
  const { drift, s, ai, serve, writes } = liveFixture(t);
  const { login, post } = await serve();
  const cookie = (await login("a")).headers.get("set-cookie").split(";")[0];
  await agreeToModels(post, cookie);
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

test("public and signed-in offers reserve the purchased period plus a renewal before inviting new buyers", async t => {
  const { c, s, funds, serve, writes } = liveFixture(t);
  c.liveAccess = "verified";
  delete c.owners;
  let headroom = 49000000;
  funds.snapshot = () => ({ status: "funded", headroom, shortfall: 0, renewals: 0 });
  const { origin, login, post } = await serve();
  s.run("UPDATE ai_controls SET paused=0");
  const cookie = (await login("first")).headers.get("set-cookie").split(";")[0];
  await agreeToModels(post, cookie);
  const plans = async () => (await fetch(origin + "/plans")).json();
  const profile = () => post("/account", cookie).then(r => r.json());
  const offered = data => data.plans.filter(p => p.available).map(p => p.id);
  for (const [capacity, expected] of [
    [49000000, ["plus"]], [29999999, []], [30000000, ["plus"]],
    [139999999, ["plus"]], [140000000, ["plus","super"]], [300000000, ["plus","super","ultra"]],
  ]) {
    headroom = capacity;
    const published = await plans();
    assert.deepEqual(offered(published), expected);
    assert.equal(published.publicCheckout, expected.length > 0);
    assert.doesNotMatch(JSON.stringify(published), /headroom|committed|renewals|capacity|shortfall/);
    assert.deepEqual(offered(await profile()), expected);
  }
  assert.deepEqual(writes, []);
  const { view } = await profile();
  headroom = 49000000;
  assert.equal((await post("/checkout", cookie, { view, plan:"super", revision:1 })).status, 409);
  assert.deepEqual(writes, []);
  assert.equal((await post("/checkout", cookie, { view, plan:"plus", revision:1 })).status, 200);
  headroom = 0;
  const waiting = await profile();
  assert.equal(waiting.paddlePending.canResume, true);
  assert.equal(waiting.plans.find(p => p.id === "plus").available, true);
  assert.equal((await plans()).publicCheckout, false);
});

test("unavailable capacity closes new offers, coalesces provider reads and rechecks controls after refresh", async t => {
  const { c, s, funds, serve, writes } = liveFixture(t);
  c.liveAccess = "verified";
  delete c.owners;
  let attempts = 0, current = { renewals: 0, status:"unknown" };
  const gate = Promise.withResolvers();
  funds.snapshot = () => current;
  funds.refresh = async () => { attempts++; await gate.promise; throw Error("offline"); };
  const { origin } = await serve();
  const plans = async () => (await fetch(origin + "/plans")).json();
  assert.equal((await plans()).publicCheckout, false);
  assert.equal(attempts, 0);
  s.run("UPDATE ai_controls SET paused=0");
  const group = Promise.all([plans(), plans(), plans()]);
  t.after(() => gate.resolve());
  for(let i=0;i<100 && !attempts;i++) await new Promise(r=>setTimeout(r,5));
  gate.resolve();
  for(const page of await group) assert.equal(page.publicCheckout, false);
  assert.equal((await plans()).publicCheckout, false);
  assert.equal(attempts, 1);
  current = { status:"funded", renewals:0, headroom:300000000, shortfall:1 };
  assert.equal((await plans()).publicCheckout,false);
  current.shortfall = 0;
  assert.equal((await plans()).publicCheckout,true);
  funds.snapshot = () => { throw Error("balance unavailable"); };
  assert.equal((await plans()).publicCheckout, false);
  assert.equal(attempts, 1);
  funds.snapshot = () => current;
  s.run("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
  assert.equal((await plans()).publicCheckout,false);
  assert.deepEqual(writes, []);
});

test("a pause during a provider read wins and a buyer cannot use stale capacity", async t => {
  const { c, s, funds, serve, writes } = liveFixture(t);
  c.liveAccess = "verified";
  delete c.owners;
  let current = { renewals: 0, status: "unknown" };
  funds.snapshot = () => current;
  const { origin, login, post } = await serve();
  s.run("UPDATE ai_controls SET paused=0");
  funds.refresh = async () => {
    current = { renewals: 0, status:"funded", headroom: 300000000, shortfall:0 };
    s.run("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
  };
  const result = await (await fetch(origin+"/plans")).json();
  assert.equal(result.publicCheckout, false);
  assert.ok(result.plans.every(p => !p.available));
  const cookie = (await login("first")).headers.get("set-cookie").split(";")[0];
  const read = async () => (await post("/account",cookie)).json();
  assert.equal((await read()).accepting, false);
  s.run("UPDATE ai_controls SET paused=0");
  const old = await read();
  assert.ok(old.plans.every(p => p.available));
  current = { renewals: 0, status:"low", headroom:0, shortfall:20000000 };
  funds.refresh = async () => {};
  assert.ok((await read()).plans.every(p => !p.available));
  assert.equal((await post("/checkout",cookie,{plan:"plus",view:old.view,revision:old.revision})).status,409);
  assert.deepEqual(writes,[]);
});

test("the Live gateway limits the sign-in email preference to supported account languages", async (t) => {
  const { serve, mailLanguages } = liveFixture(t);
  const { post } = await serve();
  for (const language of ["en", "vi", undefined, "unsupported"]) {
    const response = await post("/otp", "", { email: "buyer@example.org", language });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
  }
  assert.deepEqual(mailLanguages, ["en", "vi", undefined, undefined]);
});

test("billing uses hosted approval, a separate portal session and the existing buyer policy", async (t) => {
  const { client, serve, c, writes, mailLanguages } = liveFixture(t);
  const email = "a@example.org";
  const code = "AB1234CAFE", secret = "a".repeat(64);
  let approved = false;
  const receipt = {};
  const signedOut = [];
  client.startDevice = async () => ({ code, secret });
  client.pollDevice = async (data) => {
    assert.deepEqual(data, { email, code, secret });
    return approved ? { accountToken: email, user: { id: "a", email }, receipt } : null;
  };
  client.signOut = async token => { signedOut.push(token); };
  const { origin, post } = await serve();
  assert.equal((await fetch(origin + "/billing-login.js")).status, 200);
  const start = await post("/device/start", "", { email });
  assert.deepEqual(await start.json(), { issuer: c.accounts, code });
  const cookie = start.headers.get("set-cookie");
  assert.match(cookie, /; Path=\/; HttpOnly; SameSite=Strict; Secure; Max-Age=600$/);
  const pending = cookie.split(";")[0];
  const poll = () => post("/device/poll", pending, { email, code });
  const waiting = await poll();
  assert.equal(waiting.status, 202);
  assert.equal(waiting.headers.has("set-cookie"), false);
  assert.deepEqual(await waiting.json(), { pending: true });
  approved = true;
  const profileLookup = client.me;
  client.me = async () => { throw new ControlPlaneError("network_unavailable"); };
  const first = await poll();
  assert.equal(first.status, 200);
  // The first response may have been lost before the browser stored its cookies.
  const success = await poll();
  assert.equal(success.headers.getSetCookie()[0].split(";")[0], first.headers.getSetCookie()[0].split(";")[0]);
  assert.deepEqual(signedOut, []);
  client.me = profileLookup;
  assert.deepEqual(await success.json(), { ok: true });
  const [session, expired] = success.headers.getSetCookie();
  assert.match(expired, /billing-approval=.*Max-Age=0/);
  const handle = session.split(";")[0];
  const profile = await (await post("/account", handle)).json();
  assert.equal(profile.email, email);
  assert.equal((await post("/logout", handle, { view: profile.view })).status, 200);
  assert.deepEqual(signedOut, [email]);
  assert.equal((await post("/account", handle)).status, 401);
  assert.deepEqual(writes, []);
  assert.deepEqual(mailLanguages, []);
});

test("billing keeps the email form for issuers without device approval", async (t) => {
  const { client, serve } = liveFixture(t);
  const { post } = await serve();
  const start = () => post("/device/start", "", { email: "a@example.org" });
  client.startDevice = async () => { throw new ControlPlaneError("not_found", 404); };
  assert.deepEqual(await (await start()).json(), { legacy: true });
  client.startDevice = async () => { throw new ControlPlaneError("unavailable", 503); };
  assert.equal((await start()).status, 503);
});

test("the referral review queue stays closed on live accounts", async (t) => {
  const { c, serve } = liveFixture(t);
  const { post, login } = await serve();
  const cookie = (await login(c.admin)).headers.get("set-cookie").split(";")[0];
  const { view, admin } = await (await post("/account", cookie)).json();
  assert.equal(admin, true);
  const result = await post("/admin", cookie, { view, action: "commissionQueue", state: "pending" });
  assert.equal(result.status, 403);
  assert.equal((await result.json()).error, "not_available");
});

async function agreeToModels(post, cookie) {
  const { view, modelTerms } = await (await post("/account", cookie)).json();
  const reply = await post("/model-terms", cookie, { view, revision: modelTerms.revision, agree: true, language: "vi" });
  assert.equal(reply.status, 200);
}

test("managed AI requires the current account's affirmative choice before an order or work", async (t) => {
  const { s, serve, writes } = liveFixture(t);
  const { login, post, origin } = await serve();
  const js = await fetch(origin + "/managed-terms-ui.js");
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /javascript/);
  assert.match(await js.text(), /renderManagedTerms/);
  const signIn = async (id) => (await login(id)).headers.get("set-cookie").split(";")[0];
  const cookie = await signIn("a");
  const other = await signIn("b");
  const profile = async (session) => (await post("/account", session)).json();
  const { view, modelTerms } = await profile(cookie);
  assert.equal(modelTerms.accepted, false);
  const choice = { view, revision: modelTerms.revision, agree: true, language: "en" };
  for (const invalid of [{ agree: false }, { agree: "true" }, { revision: "old" }, { language: "other" }]) {
    assert.equal((await post("/model-terms", cookie, { ...choice, ...invalid })).status, 409);
  }
  assert.equal((await post("/model-terms", other, choice)).status, 409);
  for (const [path, operation] of [["/checkout"], ["/work", "step"], ["/draft"], ["/routine", "enable"]]) {
    const denied = await post(path, cookie, { view, operation, plan: "plus", revision: 1 });
    assert.equal(denied.status, 409);
    assert.equal((await denied.json()).error, "model_terms_required");
  }
  assert.deepEqual(writes, []);
  for (let i = 0; i < 2; i++) assert.equal((await post("/model-terms", cookie, choice)).status, 200);
  const receipts = s.all("SELECT * FROM ai_history WHERE action='managed_model_terms'");
  assert.equal(receipts.length, 1);
  assert.deepEqual(JSON.parse(receipts[0].detail), { revision: choice.revision, language: "en" });
  assert.doesNotMatch(JSON.stringify(receipts), /@example/);
  assert.equal((await profile(cookie)).modelTerms.accepted, true);
  assert.equal((await profile(other)).modelTerms.accepted, false);
  assert.equal((await post("/logout", other, { view: (await profile(other)).view })).status, 200);
});

test("the shared paid-model check accepts only an exact live account receipt", async (t) => {
  const { requireTerms, acceptTerms, managedTermsRevision } = await import("./managed-terms.mjs");
  const { s } = liveFixture(t);
  const choice = { revision: managedTermsRevision, language: "vi", agree: true };
  const pilot = { ...s, environment: "sandbox" };
  acceptTerms(pilot, "a", choice);
  assert.throws(() => requireTerms(s, "a"), /model_terms_required/);
  acceptTerms(s, "a", choice);
  assert.doesNotThrow(() => requireTerms(s, "a"));
  assert.throws(() => requireTerms(s, "b"), /model_terms_required/);
});

test("renewed AI conditions protect plan changes without gating receipts or cancellations", async (t) => {
  const { s, serve, writes, upstream } = liveFixture(t);
  const { login, post, payments } = await serve();
  const cookie = (await login("a")).headers.get("set-cookie").split(";")[0];
  await agreeToModels(post, cookie);
  const profile = async () => (await post("/account", cookie)).json();
  const { view } = await profile();
  s.run("UPDATE ai_controls SET paused=0");
  assert.equal((await post("/checkout", cookie, { view, plan: "plus", revision: 1 })).status, 200);
  await payments.reconcile(upstream.t.id);
  // Simulate an existing subscriber with no receipt for the new version in the in-memory database.
  s.run("UPDATE ai_history SET subject='older' WHERE action='managed_model_terms'");
  const { subscriptionView, modelTerms } = await profile();
  assert.equal(modelTerms.accepted, false);
  assert.ok(subscriptionView);
  const manage = (action) => post("/manage", cookie, { view, subscriptionView, action, plan: "super" });
  const before = writes.length;
  const change = await manage("change");
  assert.equal((await change.json()).error, "model_terms_required");
  assert.equal(writes.length, before);
  const portal = await manage("portal");
  assert.equal((await portal.json()).url, "https://customer.paddle.com/example");
  const cancel = await manage("cancel");
  assert.equal(cancel.status, 200);
  assert.deepEqual(writes.slice(before), [
    "/customers/" + upstream.t.customer_id + "/portal-sessions",
    "/subscriptions/" + upstream.sub.id + "/cancel",
  ]);
  assert.equal((await profile()).modelTerms.accepted, false);
});
