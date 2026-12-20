import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { Ledger } from "../ledger.mjs";
import { accountServer } from "./account.mjs";
import { commercialPlans, previousCommercialPlans } from "./catalog.mjs";
import { createDodoApi } from "./dodo-api.mjs";
import { dodoBilling } from "./dodo.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import { liveFunding } from "./live-funding.mjs";
import { models } from "./inference.mjs";
import { periods } from "./periods.mjs";
import { startWorkers } from "./runtime.mjs";

const businessId = "bus_test";
const products = Object.fromEntries(commercialPlans.map(({ id }) => [id, "pdt_" + id]));
const session = "cks_fixture";
const checkoutUrl = "https://test.checkout.dodopayments.com/session/" + session;
const customer = { customer_id: "cus_buyer", email: "buyer@example.org" };

function provider(plan) {
  const key = randomBytes(32);
  const start = Date.now() - 60000;
  const starts_at = new Date(start).toISOString();
  const ends_at = new Date(start + 30 * 86400000).toISOString();
  const monthly = {
    currency: "USD", payment_frequency_count: 1, payment_frequency_interval: "Month",
    subscription_period_count: 20, subscription_period_interval: "Year",
    trial_period_days: 0, tax_inclusive: false,
  };
  const subscription = {
    ...monthly, subscription_id: "sub_fixture", product_id: products[plan.id], customer,
    status: "active", quantity: 1, recurring_pre_tax_amount: plan.amount,
    previous_billing_date: starts_at, next_billing_date: ends_at, cancel_at_next_billing_date: false,
    addons: [], on_demand: false,
  };
  const payment = {
    payment_id: "pay_fixture", business_id: businessId, customer, checkout_session_id: session,
    charge_type: "new", status: "succeeded", currency: "USD", tax: 0, total_amount: plan.amount,
    subscription_id: subscription.subscription_id, subscription_ids: [subscription.subscription_id],
    service_periods: [{ subscription_id: subscription.subscription_id, starts_at, ends_at, proration_factor: "1" }],
    created_at: starts_at, refunds: [], disputes: [], is_multi_subscription: false, includes_usage: false,
  };
  const checkoutStatus = { id: session, created_at: new Date().toISOString(), payment_id: null, payment_status: null };
  const checkouts = [];
  const changes = [];
  const behavior = {};
  const failures = [];
  const priceOverride = {};
  const api = createDodoApi({
    businessId, apiKey: "fixture", webhookSecret: "whsec_" + key.toString("base64"),
    async fetchImpl(url, init) {
      const path = new URL(url).pathname;
      if (path === "/checkouts" && init.method === "POST") {
        const order = JSON.parse(init.body);
        checkouts.push(order);
        if (failures.length) return new Response(null, { status: failures.shift() });
        payment.metadata = subscription.metadata = order.metadata;
        return Response.json({ session_id: session, checkout_url: checkoutUrl });
      }
      if (path === "/checkouts/" + session) return Response.json(checkoutStatus);
      if (path === "/subscriptions/" + subscription.subscription_id) {
        if (behavior.readOutage && changes.length) return new Response(null, { status: 503 });
        return Response.json(subscription);
      }
      const change = "/subscriptions/" + subscription.subscription_id + "/change-plan";
      if (path === change || path === change + "/scheduled") {
        const body = init.body && JSON.parse(init.body);
        changes.push({ path, method: init.method, body, key: init.headers["Idempotency-Key"] });
        if (behavior.status) return new Response(null, { status: behavior.status });
        if (init.method === "DELETE") {
          subscription.scheduled_change = null;
          return new Response(null, { status: 204 });
        }
        const next = commercialPlans.find(p => products[p.id] === body.product_id);
        subscription.scheduled_change = {
          id: randomUUID(), quantity: 1, product_id: body.product_id, addons: [],
          recurring_pre_tax_amount: next.amount, effective_at: subscription.next_billing_date,
          payment_frequency_count: 1, payment_frequency_interval: "Month", tax_inclusive: false,
          ...behavior.override,
        };
        if (behavior.timeout) throw new Error("lost response");
        return Response.json({ payment_id: null });
      }
      if (path === "/payments/" + payment.payment_id) return Response.json(payment);
      if (path === "/products/pdt_starter2")
        return Response.json({ product_id: "pdt_starter2", business_id: businessId, is_recurring: true,
          price: { ...monthly, type: "recurring_price", price: 1100 } });
      const product = commercialPlans.find(({ id }) => path === "/products/" + products[id]);
      if (!product) return new Response(null, { status: 404 });
      return Response.json({
        product_id: products[product.id], name: product.name, business_id: businessId, is_recurring: true,
        is_archived: false, price: { ...monthly, type: "recurring_price", price: product.amount, ...priceOverride },
      });
    },
  });
  function delivery(type, data) {
    const id = "msg_" + randomUUID();
    const time = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({ business_id: businessId, timestamp: new Date().toISOString(), type, data });
    const signature = createHmac("sha256", key).update(id + "." + time + "." + body).digest("base64");
    return {
      method: "POST", body,
      headers: {
        "Content-Type": "application/json", "webhook-id": id, "webhook-timestamp": time,
        "webhook-signature": "v1," + signature,
      },
    };
  }
  return { api, failures, checkoutStatus, payment, subscription, checkouts, delivery, priceOverride, changes, behavior };
}

async function setup(t, plan = commercialPlans[0], followWorkspace = false) {
  const s = periods(new Ledger(":memory:"), "sandbox", { commercial: true, followWorkspace });
  const { ai, keys, calls, config } = inferenceFixture(s, undefined, followWorkspace);
  s.funding = ai.fundingGuard;
  await ai.funding();
  const settings = {
    ...config, origin: "https://billing.example.org", admin: "admin",
    billingProvider: "dodo", dodo: { businessId, products },
  };
  const dodo = provider(plan);
  const billing = dodoBilling(s, settings, dodo.api);
  const server = accountServer(s, settings, billing, ai, {
    verifyOTP: async (email) => ({ accountToken: email }),
    me: async (email) => ({ id: email.split("@")[0], email }),
  });
  const stop = startWorkers(ai, billing, () => {}, ai.activate);
  t.after(async () => {
    server.close();
    await stop();
    s.db.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const post = (path, { cookie = "", view } = {}, data = {}) =>
    fetch(url + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", origin: settings.origin, cookie },
      body: JSON.stringify({ view, ...data }),
    });
  async function profile(user) {
    const response = await post("/account", user);
    assert.equal(response.status, 200);
    return response.json();
  }
  async function login(email) {
    const response = await post("/login", {}, { email });
    assert.equal(response.status, 200);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const { view } = await profile({ cookie });
    return { cookie, view };
  }
  const buyer = await login(customer.email);
  const other = await login("other@example.org");
  const { revision, plans } = await (await fetch(url + "/plans")).json();
  assert.deepEqual(plans.map(p => p.id), ["starter", "plus", "pro", "super", "max", "ultra"]);
  assert.deepEqual(plans.map(p => p.amount), [1000, 2000, 5000, 10000, 20000, 50000]);
  const checkout = (user = buyer) => post("/checkout", user, { plan: plan.id, revision });
  const draft = (user = buyer) =>
    post("/draft", user, { id: randomUUID(), model: models[0], text: "Draft a reply" });
  const success = () => dodo.delivery("payment.succeeded", { payment_id: dodo.payment.payment_id });
  async function webhook(delivery, expected = 200) {
    const response = await fetch(url + "/webhooks/dodo", delivery);
    assert.equal(response.status, expected, await response.text());
    await flush();
  }
  return { ...dodo, post, billing, ai, url, s, keys, calls, buyer, other, login, profile, checkout, draft, success, webhook };
}

for (const plan of commercialPlans) {
  test("Dodo " + plan.name + " checkout activates one paid period and meters a draft", async (t) => {
    const { s, keys, calls, checkouts, buyer, other, profile, checkout, draft, success, webhook } = await setup(t, plan);
    const response = await checkout();
    assert.equal(response.status, 200);
    assert.equal((await response.json()).url, checkoutUrl);
    assert.equal((await (await checkout()).json()).url, checkoutUrl);
    assert.equal(checkouts.length, 1);
    assert.deepEqual(checkouts[0].product_cart, [{ product_id: products[plan.id], quantity: 1 }]);
    assert.equal(checkouts[0].customer.email, customer.email);
    assert.equal(checkouts[0].metadata.order, s.contract("buyer").orderId);
    assert.equal((await profile(buyer)).period, undefined);
    assert.equal((await draft()).status, 409);
    assert.equal(keys.length, 0);

    const event = success();
    await webhook(event);
    const { period } = await profile(buyer);
    assert.equal(period.plan, plan.id);
    assert.equal(period.allowance, plan.amount * 8000);
    assert.equal(keys.length, 1);
    assert.equal(s.get("SELECT state FROM ai_keys WHERE grantId=?", period.id).state, "ready");
    assert.equal(calls.length, 0);
    assert.equal((await profile(other)).period, undefined);
    assert.equal((await draft(other)).status, 409);
    const result = await draft();
    assert.equal(result.status, 200);
    assert.equal((await result.json()).reply, "Draft");
    await webhook(event);
    await webhook(success());
    const after = await profile(buyer);
    assert.equal(after.period.remaining, period.allowance - 4);
    assert.equal(after.usage[0].cost, 4);
    assert.equal(s.get("SELECT count(*) AS n FROM grants").n, 1);
    assert.equal(keys.length, 1);
    assert.equal(calls.length, 1);
    assert.doesNotMatch(JSON.stringify(after), /fixture-secret|management|sealed/);
  });
}

test("Dodo rejects unauthenticated checkout, crossed account views and a modified signed body", async (t) => {
  const { s, checkouts, buyer, other, checkout, success, delivery, webhook, keys } = await setup(t);
  assert.equal((await checkout({})).status, 401);
  assert.equal((await checkout({ cookie: other.cookie, view: buyer.view })).status, 409);
  assert.equal(checkouts.length, 0);
  assert.equal((await checkout()).status, 200);
  const event = success();
  await webhook({ ...event, body: event.body + " " }, 401);
  const foreign = delivery("payment.succeeded", { payment_id: "pay_fixture", checkout_session_id: "cks_other" });
  await webhook({ ...foreign, body: foreign.body.replace("cks_other", session) }, 401);
  assert.equal(s.get("SELECT count(*) AS n FROM grants").n, 0);
  assert.equal(keys.length, 0);
  await webhook(event);
  assert.equal(keys.length, 1);
});

test("Dodo refuses changed provider prices before creating an order or a checkout session", async (t) => {
  const { priceOverride, checkout, checkouts, s } = await setup(t);
  priceOverride.price = commercialPlans[0].amount + 1;
  const response = await checkout();
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "price_review");
  assert.equal(checkouts.length, 0);
  assert.equal(s.get("SELECT count(*) AS n FROM orders").n, 0);
});

test("Dodo accounts expose the test provider and isolate Paddle routes", async (t) => {
  const { url, buyer, profile, checkout, success, keys } = await setup(t);
  assert.equal((await profile(buyer)).billingProvider, "dodo");
  assert.match(await (await fetch(url)).text(), /Dodo Payments \(Test\)/);
  assert.equal((await fetch(url + "/dodo-checkout-ui.js")).status, 200);
  for (const path of ["/checkout", "/checkout.js"]) assert.equal((await fetch(url + path)).status, 404);
  assert.equal((await checkout()).status, 200);
  const wrongRoute = await fetch(url + "/webhooks/paddle", success());
  assert.ok([403, 404].includes(wrongRoute.status));
  assert.equal((await profile(buyer)).period, undefined);
  assert.equal(keys.length, 0);
});

for (const [reason, patch] of [
  ["one cent short", { total_amount: commercialPlans[0].amount - 1 }],
  ["from another checkout", { checkout_session_id: "cks_other" }],
  ["linked to another order", { metadata: { order: "another-order" } }],
  ["still processing", { status: "processing" }],
]) {
  test("Dodo grants no credit when the retrieved payment is " + reason, async (t) => {
    const { s, checkout, payment, webhook, success, draft, keys, calls } = await setup(t);
    assert.equal((await checkout()).status, 200);
    Object.assign(payment, patch);
    await webhook(success());
    assert.equal(s.get("SELECT count(*) AS n FROM grants").n, 0);
    assert.equal((await draft()).status, 409);
    assert.equal(keys.length, 0);
    assert.equal(calls.length, 0);
  });
}

test("Dodo scheduled cancellation leaves the paid period usable without renewal", async (t) => {
  const { checkout, subscription, delivery, webhook, success, draft, profile, buyer } = await setup(t);
  assert.equal((await checkout()).status, 200);
  await webhook(success());
  assert.equal((await profile(buyer)).renew, 1);
  subscription.cancel_at_next_billing_date = true;
  await webhook(delivery("subscription.updated", subscription));
  assert.equal((await profile(buyer)).renew, 0);
  assert.equal((await draft()).status, 200);
});

test("Dodo dispute arriving before the success webhook prevents activation", async (t) => {
  const { s, payment, checkout, delivery, webhook, success, draft, keys, calls } = await setup(t);
  assert.equal((await checkout()).status, 200);
  await webhook(delivery("dispute.opened", { payment_id: payment.payment_id, dispute_id: "dp_fixture" }));
  await webhook(success());
  assert.equal(s.current("buyer").frozen, 1);
  assert.equal((await draft()).status, 409);
  assert.equal(keys.length, 0);
  assert.equal(calls.length, 0);
});

test("Dodo renewal without a checkout session funds only the next contiguous period", async (t) => {
  const { s, checkout, payment, subscription, webhook, success, draft, profile, buyer, keys } = await setup(t);
  assert.equal((await checkout()).status, 200);
  const period = payment.service_periods[0];
  const boundary = period.starts_at;
  const next = period.ends_at;
  period.starts_at = new Date(Date.parse(boundary) - 30 * 86400000).toISOString();
  period.ends_at = boundary;
  subscription.previous_billing_date = period.starts_at;
  subscription.next_billing_date = boundary;
  await webhook(success());
  assert.equal(s.get("SELECT count(*) AS n FROM grants").n, 1);
  assert.equal(keys.length, 0);
  assert.equal((await draft()).status, 409);
  payment.charge_type = "renewal";
  payment.payment_id = "pay_renewal";
  payment.checkout_session_id = null;
  subscription.previous_billing_date = period.starts_at = boundary;
  subscription.next_billing_date = period.ends_at = next;
  await webhook(success());
  await webhook(success());
  assert.equal(s.get("SELECT count(*) AS n FROM grants").n, 2);
  const renewed = (await profile(buyer)).period;
  assert.equal(renewed.start, Date.parse(boundary));
  assert.equal(renewed.end, Date.parse(next));
  assert.equal(keys.length, 1);
  assert.equal((await draft()).status, 200);
});

for (const type of ["subscription.cancelled", "refund.succeeded"]) {
  test("Dodo " + type + " blocks further use even after replay", async (t) => {
    const { checkout, subscription, payment, delivery, webhook, success, draft, keys, calls, billing, ai } = await setup(t);
    assert.equal((await checkout()).status, 200);
    const event = success();
    await webhook(event);
    assert.equal((await draft()).status, 200);
    if (type === "subscription.cancelled") {
      subscription.status = "cancelled";
      await webhook(delivery(type, subscription));
    } else {
      const refund = {
        payment_id: payment.payment_id, refund_id: "ref_fixture", amount: payment.total_amount,
        status: "succeeded", currency: "USD", business_id: businessId,
      };
      payment.refunds.push(refund);
      payment.refund_status = "full";
      await webhook(delivery(type, refund));
    }
    assert.equal((await draft()).status, 409);
    await webhook(event);
    await billing.revokeClosedKeys(ai.disable);
    assert.equal(keys[0].disabled, true);
    assert.equal((await draft()).status, 409);
    assert.equal(keys.length, 1);
    assert.equal(calls.length, 1);
  });
}

test("an expired checkout without a payment is retired before another order can be placed", async t => {
  const { checkout, checkoutStatus, s, keys, checkouts, buyer, profile } = await setup(t);
  assert.equal((await checkout()).status, 200);
  checkoutStatus.created_at = new Date(Date.now() - 26 * 3600000).toISOString();
  const result = await checkout();
  assert.equal((await result.json()).error, "checkout_expired");
  assert.equal(s.contract("buyer"), undefined);
  assert.equal(checkouts.length, 1);
  assert.ok((await profile(buyer)).checkoutGeneration);
  assert.equal(keys.length, 0);
});

test("a paid checkout with a delayed notification reconciles before any retry link is offered", async t => {
  const { checkout, checkoutStatus, payment, s, keys, checkouts } = await setup(t);
  assert.equal((await checkout()).status, 200);
  Object.assign(checkoutStatus, { payment_id: payment.payment_id, payment_status: "succeeded" });
  assert.equal((await checkout()).status, 409);
  await flush();
  assert.equal(s.current("buyer").plan, "starter");
  assert.equal(checkouts.length, 1);
  assert.equal(keys.length, 1);
});

test("a Dodo rate revision preserves a paid contract, computes 80% and cannot reuse product IDs", async t => {
  const { checkout, billing, webhook, success, s } = await setup(t);
  assert.equal((await checkout()).status, 200);
  const revision = s.catalog.read().revision;
  const rate = { plan: "starter", price: "pdt_starter2", amount: 1100 };
  await assert.rejects(billing.reprice("admin", revision, { ...rate, amount: 1200 }, async () => {}), /price_review/);
  await assert.rejects(billing.reprice("admin", revision, { ...rate, allowance: 9000000 }, async () => {}), /invalid_catalog/);
  await billing.reprice("admin", revision, rate, async () => {});
  const plan = s.catalog.read().plans[0];
  assert.equal(plan.amount, 1100);
  assert.equal(plan.allowance, 8800000);
  assert.equal(plan.price, rate.price);
  await assert.rejects(billing.reprice("admin", revision + 1, rate, async () => {}), /price_reused/);
  await webhook(success());
  assert.equal(s.active("buyer").credits, 8000000);
  assert.equal(s.contract("buyer").revision, revision);
});

test("an ongoing Dodo payment cannot be paid again or retired on a retry", async t => {
  const { checkout, checkoutStatus, payment, checkouts, s } = await setup(t);
  assert.equal((await checkout()).status, 200);
  Object.assign(checkoutStatus, { payment_id: payment.payment_id, payment_status: "processing",
    created_at: new Date(Date.now() - 26 * 3600000).toISOString() });
  assert.equal((await checkout()).status, 409);
  assert.equal(checkouts.length, 1);
  assert.equal(s.contract("buyer").state, "pending");
});

for (const status of ["failed", "cancelled"]) {
  test("expired terminal " + status + " sessions release the pending order after readback", async t => {
    const { checkout, checkoutStatus, payment, s } = await setup(t);
    assert.equal((await checkout()).status, 200);
    Object.assign(checkoutStatus, { payment_id: payment.payment_id, payment_status: status,
      created_at: new Date(Date.now() - 26 * 3600000).toISOString() });
    assert.equal((await (await checkout()).json()).error, "checkout_expired");
    assert.equal(s.contract("buyer"), undefined);
  });
}

test("retry after a Dodo outage keeps the original order and price across catalog changes", async t => {
  const { checkout, post, profile, buyer, failures, checkouts, billing, webhook, success, s } = await setup(t);
  failures.push(503);
  assert.equal((await checkout()).status, 503);
  const order = s.contract("buyer").orderId;
  await billing.reprice("admin", 1, { plan: "starter", price: "pdt_starter2", amount: 1100 }, async () => {});
  const resume = async () => {
    const { checkoutView, revision, plans } = await profile(buyer);
    assert.equal(plans[0].amount, 1000);
    return post("/checkout", buyer, { checkoutView, revision, plan: "starter" });
  };
  const { plans } = s.catalog.read();
  s.catalog.publish("admin", 2, plans.map(p => ({ ...p, available: false })));
  assert.equal((await resume()).status, 409);
  assert.equal(checkouts.length, 1);
  s.catalog.publish("admin", 3, plans);
  const retried = await resume();
  assert.equal(retried.status, 200);
  assert.equal((await retried.json()).url, checkoutUrl);
  assert.equal(checkouts.length, 2);
  assert.equal(checkouts[1].metadata.order, order);
  assert.deepEqual(checkouts[1], checkouts[0]);
  await webhook(success());
  assert.equal(s.active("buyer").credits, 8000000);
  assert.equal(s.contract("buyer").revision, 1);
});

for (const [delay, confirmed, accepted] of [[2645, true, true], [2645, false, false], [300001, true, false]]) {
  test(`Dodo initial processing delay ${delay}ms with matching billing dates ${confirmed}`, async t => {
    const { checkout, payment, subscription, success, webhook, s, keys } = await setup(t);
    assert.equal((await checkout()).status, 200);
    const period = payment.service_periods[0];
    const end = Date.parse(period.starts_at) + 31 * 86400000 + delay;
    period.ends_at = new Date(end).toISOString();
    if (confirmed) subscription.next_billing_date = period.ends_at;
    await webhook(success());
    await webhook(success());
    assert.equal(keys.length, Number(accepted));
    assert.equal(s.get("SELECT count(*) n FROM grants").n, Number(accepted));
    if (accepted) {
      const g = s.active("buyer");
      assert.equal(g.start, Date.parse(period.starts_at));
      assert.equal(g.end, end);
      assert.equal(g.credits, 8000000);
      assert.equal(s.current("buyer", end), undefined);
    }
  });
}

test("a withdrawn offer never returns a payment link but its expired order can be retired", async t => {
  const { checkout, checkoutStatus, s, post, profile, buyer, other, checkouts } = await setup(t);
  assert.equal((await checkout()).status, 200);
  const { plans } = s.catalog.read();
  s.catalog.publish("admin", 1, plans.map(p => ({ ...p, available: p.id !== "starter" })));
  const { checkoutView, revision } = await profile(buyer);
  const retry = () => post("/checkout", buyer, { plan: "starter", revision, checkoutView });
  assert.equal((await (await retry()).json()).error, "sale_paused");
  assert.equal((await post("/checkout-status", other, { checkoutView })).status, 409);
  const result = await post("/checkout-status", buyer, { checkoutView });
  assert.deepEqual(await result.json(), { pending: true });
  checkoutStatus.created_at = new Date(Date.now() - 26 * 3600000).toISOString();
  assert.equal((await (await retry()).json()).error, "checkout_expired");
  assert.equal(s.contract("buyer"), undefined);
  assert.equal(checkouts.length, 1);
});

test("status-only reconciliation stays available during a checkout pause and rejects stale views", async t => {
  const { checkout, checkoutStatus, s, post, profile, buyer, checkouts } = await setup(t);
  assert.equal((await checkout()).status, 200);
  const { checkoutView } = await profile(buyer);
  s.run("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
  checkoutStatus.created_at = new Date(Date.now() - 26 * 3600000).toISOString();
  assert.equal((await post("/checkout-status", buyer, { checkoutView: "stale" })).status, 409);
  assert.ok(s.contract("buyer"));
  const result = await post("/checkout-status", buyer, { checkoutView });
  assert.equal((await result.json()).error, "checkout_expired");
  assert.equal(s.contract("buyer"), undefined);
  assert.equal(checkouts.length, 1);
});

test("status-only readback reconciles a delayed successful payment after sales close", async t => {
  const { checkout, checkoutStatus, payment, s, buyer, profile, post, keys, checkouts } = await setup(t);
  assert.equal((await checkout()).status, 200);
  const { checkoutView, paddlePending } = await profile(buyer);
  assert.equal(paddlePending.canCheckStatus, true);
  s.run("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
  Object.assign(checkoutStatus, { payment_id: payment.payment_id, payment_status: "succeeded" });
  const response = await post("/checkout-status", buyer, { checkoutView });
  assert.equal((await response.json()).error, "checkout_in_review");
  await flush();
  assert.equal(s.active("buyer").credits, 8000000);
  assert.equal(keys.length, 1);
  assert.equal(checkouts.length, 1);
  assert.equal((await post("/checkout-status", buyer, { checkoutView })).status, 409);
});

async function subscribed(t, plan = commercialPlans[0]) {
  const f = await setup(t, plan);
  assert.equal((await f.checkout()).status, 200);
  f.payment.tax = plan.amount / 10;
  f.payment.total_amount = plan.amount + f.payment.tax;
  await f.webhook(f.success());
  const account = () => f.profile(f.buyer);
  const original = await account();
  const selection = (target, { revision, subscriptionView } = original, action = "change") =>
    ({ action, plan: target.id, amount: target.amount, revision, subscriptionView });
  const manage = (body, who = f.buyer) => f.post("/manage", who, body);
  return { ...f, account, original, selection, manage };
}

function renewal(f, plan, charge_type = "plan_change") {
  const { payment, subscription: sub } = f;
  const starts_at = sub.next_billing_date;
  const ends_at = new Date(Date.parse(starts_at) + 30 * 86400000).toISOString();
  Object.assign(sub, {
    previous_billing_date: starts_at, next_billing_date: ends_at, product_id: products[plan.id],
    scheduled_change: null, recurring_pre_tax_amount: plan.amount,
  });
  Object.assign(payment, {
    payment_id: "pay_" + randomUUID(), charge_type, checkout_session_id: null,
    tax: plan.amount / 10, total_amount: plan.amount + plan.amount / 10,
  });
  Object.assign(payment.service_periods[0], { starts_at, ends_at });
}

for (const [from, to] of [[0, 1], [2, 4], [5, 4]]) {
  const initial = commercialPlans[from], target = commercialPlans[to];
  test("Dodo switches " + initial.id + " to " + target.id + " once at the verified paid renewal", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const f = await subscribed(t, initial);
    const { changes, checkouts, keys, manage, selection, account, original, payment, s, webhook, success } = f;
    const firstReceipt = success();
    const request = selection(target);
    const responses = await Promise.all([manage(request), manage(request)]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].body.product_id, products[target.id]);
    assert.equal(checkouts.length, 1);
    assert.equal(keys.length, 1);
    const scheduled = await account();
    assert.equal(scheduled.nextPlan, target.id);
    assert.equal(scheduled.nextAt, original.period.end);
    assert.deepEqual(scheduled.period, original.period);
    assert.equal((await manage(selection(target, scheduled))).status, 409);
    assert.equal(changes.length, 1);
    await webhook(f.delivery("subscription.updated", f.subscription));
    await webhook(firstReceipt);
    assert.equal((await account()).nextPlan, target.id);

    t.mock.timers.setTime(original.period.end + 1000);
    renewal(f, target);
    await webhook(f.delivery("subscription.plan_changed", f.subscription));
    assert.equal(s.current("buyer"), undefined);
    assert.equal(keys.length, 1);
    payment.total_amount--;
    await webhook(success());
    assert.equal(s.current("buyer"), undefined);
    payment.total_amount++;
    await webhook(success());
    await webhook(success());
    await webhook(f.delivery("payment.succeeded", { payment_id: "pay_fixture" }));
    const paid = await f.profile(await f.login(customer.email));
    assert.equal(paid.nextPlan, null);
    assert.equal(paid.period.start, original.period.end);
    assert.equal(paid.period.plan, target.id);
    assert.equal(paid.period.allowance, target.allowance);
    assert.deepEqual(paid.payments.map(row => row.amount), [target.amount, initial.amount]);
    assert.deepEqual(paid.payments.map(row => row.tax), [target.amount / 10, initial.amount / 10]);
    assert.equal(s.contract("buyer").subscription, "dodo:sub_fixture");
    assert.equal(s.get("SELECT count(*) n FROM grants").n, 2);
    assert.equal(keys.length, 2);
    assert.equal(checkouts.length, 1);

    t.mock.timers.setTime(paid.period.end + 1000);
    renewal(f, target, "renewal");
    await webhook(success());
    assert.equal((await f.profile(await f.login(customer.email))).period.plan, target.id);
    assert.equal(s.get("SELECT count(*) n FROM grants").n, 3);
  });
}

test("Dodo keep cancels the exact pending change and invalidates old forms even if the same offer returns", async t => {
  const { manage, selection, changes, checkouts, account, original, behavior, s } = await subscribed(t);
  const request = selection(commercialPlans[1]);
  behavior.timeout = true;
  assert.equal((await manage(request)).status, 200);
  const pending = await account();
  const keep = selection(commercialPlans[0], pending, "keep");
  assert.equal((await manage({ ...keep, amount: 0 })).status, 409);
  assert.equal((await manage(selection(commercialPlans[1], pending, "keep"))).status, 409);
  assert.equal(changes.length, 1);
  s.run("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
  assert.equal((await manage(keep)).status, 200);
  assert.equal(changes[1].method, "DELETE");
  const after = await account();
  assert.deepEqual(after.period, original.period);
  assert.equal(after.nextPlan, null);
  s.run("UPDATE ai_controls SET paused=0 WHERE scope='checkout'");
  assert.equal((await manage(request)).status, 409);
  assert.equal((await manage(selection(commercialPlans[1], after))).status, 200);
  assert.equal((await manage(keep)).status, 409);
  assert.equal(changes.length, 3);
  assert.equal(checkouts.length, 1);
  assert.equal(new Set(changes.map(c => c.key)).size, 3);
});

test("Dodo blocks wrong amounts, outdated authorization, foreign subscriptions, crossed views and held periods", async t => {
  const f = await subscribed(t);
  const { manage, selection, subscription: sub, changes, other, billing, s, original, priceOverride } = f;
  const request = selection(commercialPlans[1]);
  assert.equal((await manage(request, other)).status, 409);
  for (const patch of [{ amount: 1 }, { revision: 0 }, { subscriptionView: "stale" }, selection(commercialPlans[0])])
    assert.equal((await manage({ ...request, ...patch })).status, 409);
  for (const patch of [
    { customer: { customer_id: "cus_other" } }, { metadata: { order: "other" } }, { product_id: "pdt_other" },
    { recurring_pre_tax_amount: 500 }, { previous_billing_date: sub.next_billing_date }, { cancel_at_next_billing_date: true },
    { next_billing_date: sub.previous_billing_date }, { status: "on_hold" }, { quantity: 2 },
  ]) {
    const before = { ...sub };
    Object.assign(sub, patch);
    assert.equal((await manage(request)).status, 409);
    Object.assign(sub, before);
  }
  priceOverride.price = 1;
  assert.equal((await manage(request)).status, 409);
  delete priceOverride.price;
  await assert.rejects(billing.manage("buyer", "change", request.plan, async () => { throw Error("revoked"); },
    original.revision), /revoked/);
  await assert.rejects(billing.manage("buyer", "change", request.plan, async () => {
    s.freeze("dodo:pay_fixture", "hold");
  }, original.revision), /subscription_changed/);
  assert.equal((await manage(request)).status, 409);
  assert.equal(changes.length, 0);
  assert.equal(s.contract("buyer").nextPlan, null);
});

test("Dodo declines release a reservation, ambiguous changes reconcile by GET alone", async t => {
  const { manage, selection, subscription, behavior, account, changes, s, billing } = await subscribed(t);
  const request = selection(commercialPlans[1]);
  behavior.status = 422;
  assert.equal((await manage(request)).status, 409);
  assert.equal(s.get("SELECT count(*) n FROM hosted_plan_changes").n, 0);
  delete behavior.status;
  behavior.override = { recurring_pre_tax_amount: 3 };
  assert.equal((await manage(request)).status, 409);
  assert.equal((await account()).nextPlan, null);
  assert.equal((await manage(request)).status, 409);
  subscription.scheduled_change.recurring_pre_tax_amount = request.amount;
  s.run("UPDATE hosted_events SET nextAt=0 WHERE state='queued'");
  await billing.drain();
  assert.equal((await account()).nextPlan, request.plan);
  assert.equal(changes.length, 2);
});

test("Dodo prevent_change accepts a verified fallback renewal on the paid tier and releases the old request", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await subscribed(t);
  assert.equal((await f.manage(f.selection(commercialPlans[1]))).status, 200);
  t.mock.timers.setTime(f.original.period.end + 500);
  renewal(f, commercialPlans[0], "renewal");
  await f.webhook(f.success());
  assert.equal((await f.profile(await f.login(customer.email))).nextPlan, null);
  assert.equal(f.s.current("buyer").plan, "starter");
  assert.equal(f.s.get("SELECT count(*) n FROM hosted_plan_changes").n, 0);
});

test("Dodo Live reserves upgrades before dispatch, keeps uncertain holds and permits cancellation during an outage", async t => {
  const s = periods(new Ledger(":memory:"), "live", { commercial: true });
  t.after(() => s.db.close());
  const dodo = provider(commercialPlans[0]);
  const billing = dodoBilling(s, {
    billingProvider: "dodo", environment: "live", origin: "https://billing.example.org", dodo: { businessId, products },
  }, { ...dodo.api, environment: "live" });
  s.run("UPDATE ai_controls SET paused=0");
  s.ledger.issue("buyer");
  const data = { total_credits: 17, total_usage: 0 };
  const workspace = "ws";
  s.funding = liveFunding(s, async path => {
    if (data.offline) throw Error("offline");
    return path === "credits" ? { data } : { data: { workspace_id: workspace, reset_interval: null, limit_usd: 100 } };
  }, "test", workspace, { workspace, ceilingMicros: 100000000, reserveMicros: 1000000 });
  const authorize = async () => {};
  await s.funding.refresh();
  await billing.checkout("buyer", customer.email, "starter", authorize, 1);
  const event = dodo.delivery("payment.succeeded", { payment_id: "pay_fixture" });
  billing.accept(event.body, event.headers);
  await billing.drain();
  assert.equal(s.funding.snapshot().renewals, 8000000);
  const upgrade = () => billing.manage("buyer", "change", "plus", authorize, 1);
  await assert.rejects(upgrade(), /renewal_shortfall/);
  assert.equal(dodo.changes.length, 0);
  assert.equal(s.funding.snapshot().renewals, 8000000);
  data.total_credits = 25;
  dodo.behavior.override = { quantity: 2 };
  await assert.rejects(upgrade(), /subscription_changed/);
  assert.equal(dodo.changes.length, 1);
  assert.equal(s.contract("buyer").nextPlan, null);
  assert.equal(s.funding.snapshot().renewals, 16000000);
  dodo.subscription.scheduled_change.quantity = 1;
  s.run("UPDATE hosted_events SET nextAt=0");
  await billing.drain();
  assert.equal(s.contract("buyer").nextPlan, "plus");
  data.offline = true;
  await billing.manage("buyer", "keep", "starter", authorize, 1);
  assert.equal(s.funding.snapshot().renewals, 8000000);
  assert.equal(s.current("buyer").credits, 8000000);
});

test("Dodo never deletes a different pending change, even one with the same product and date", async t => {
  const f = await subscribed(t);
  assert.equal((await f.manage(f.selection(commercialPlans[1]))).status, 200);
  const pending = await f.account();
  f.subscription.scheduled_change.id = randomUUID();
  assert.equal((await f.manage(f.selection(commercialPlans[0], pending, "keep"))).status, 409);
  assert.equal(f.changes.length, 1);
  assert.equal((await f.account()).nextPlan, "plus");
});

test("Dodo holds a disputed switch and refuses incorrect product, customer, order, proration or renewal window", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await subscribed(t);
  const { payment, subscription: sub, webhook, success, delivery, s, keys } = f;
  assert.equal((await f.manage(f.selection(commercialPlans[1]))).status, 200);
  t.mock.timers.setTime(f.original.period.end + 500);
  renewal(f, commercialPlans[1]);
  const period = payment.service_periods[0];
  for (const [object, patch] of [
    [payment, { customer: { customer_id: "cus_other" } }], [payment, { metadata: { order: "wrong" } }],
    [payment, { checkout_session_id: "cks_other" }], [sub, { product_id: "pdt_pro" }],
    [sub, { metadata: { order: "other" } }], [sub, { previous_billing_date: sub.next_billing_date }],
    [period, { proration_factor: "0.5" }], [period, { ends_at: period.starts_at }],
  ]) {
    const before = { ...object };
    Object.assign(object, patch);
    await webhook(success());
    assert.equal(s.current("buyer"), undefined);
    assert.equal(s.contract("buyer").nextPlan, "plus");
    Object.assign(object, before);
  }
  await webhook(delivery("dispute.opened", { payment_id: payment.payment_id }));
  await webhook(success());
  assert.equal(s.current("buyer").frozen, 1);
  assert.equal(keys.length, 1);
  assert.throws(() => s.active("buyer"), /no_active_period/);
});

test("Dodo can recover a paid switch without an intermediate schedule read or a second POST", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await subscribed(t);
  const next = commercialPlans[1];
  t.mock.timers.setTime(f.original.period.end - 10000);
  const session = await f.login(customer.email);
  const request = f.selection(next, await f.profile(session));
  f.behavior.readOutage = true;
  assert.ok(!(await f.manage(request, session)).ok);
  assert.equal(f.changes.length, 1);
  assert.equal((await f.profile(session)).planChangePending, true);
  assert.equal(f.s.contract("buyer").nextPlan, null);
  t.mock.timers.setTime(f.original.period.end + 60000);
  f.behavior.readOutage = false;
  renewal(f, next);
  await f.webhook(f.delivery("subscription.plan_changed", f.subscription));
  assert.equal(f.s.current("buyer"), undefined);
  f.subscription.product_id = products.pro;
  await f.webhook(f.success());
  assert.equal(f.s.current("buyer"), undefined);
  assert.equal(f.s.contract("buyer").nextPlan, null);
  f.subscription.product_id = products.plus;
  await f.webhook(f.success());
  await f.webhook(f.success());
  assert.equal(f.s.current("buyer").plan, "plus");
  assert.equal(f.s.get("SELECT count(*) n FROM grants").n, 2);
  assert.equal(f.s.get("SELECT count(*) n FROM hosted_plan_changes").n, 0);
  assert.equal(f.changes.length, 1);
  assert.equal(f.keys.length, 2);
});

test("one absent schedule read cannot remove a confirmed switch before paid renewal", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await subscribed(t);
  assert.equal((await f.manage(f.selection(commercialPlans[1]))).status, 200);
  f.subscription.scheduled_change = null;
  await f.webhook(f.delivery("subscription.updated", f.subscription));
  assert.equal((await f.account()).nextPlan, "plus");
  assert.equal(f.s.get("SELECT count(*) n FROM hosted_plan_changes").n, 1);
  t.mock.timers.setTime(f.original.period.end + 1000);
  renewal(f, commercialPlans[1]);
  await f.webhook(f.success());
  assert.equal(f.s.current("buyer").plan, "plus");
});

for (const alreadyRemoved of [true, false]) {
  test("retry Keep safely after an ambiguous DELETE, removal already applied = " + alreadyRemoved, async t => {
    const f = await subscribed(t);
    assert.equal((await f.manage(f.selection(commercialPlans[1]))).status, 200);
    const keep = f.selection(commercialPlans[0], await f.account(), "keep");
    f.behavior.status = 503;
    assert.equal((await f.manage(keep)).ok, false);
    delete f.behavior.status;
    f.s.run("UPDATE hosted_events SET nextAt=0 WHERE state='queued'");
    await f.billing.drain();
    assert.equal(f.changes.length, 2);
    assert.equal((await f.account()).planChangePending, true);
    if (alreadyRemoved) f.subscription.scheduled_change = null;
    assert.equal((await f.manage(keep)).status, 200);
    assert.equal((await f.account()).nextPlan, null);
    assert.equal((await f.account()).planChangePending, false);
    assert.equal(f.changes.length, alreadyRemoved ? 2 : 3);
    if (!alreadyRemoved) assert.equal(f.changes[1].key, f.changes[2].key);
  });
}

test("prior catalog cannot offer switched Max or Ultra prices under an incompatible product", async t => {
  const f = await subscribed(t);
  const current = f.s.catalog.read().plans;
  const previous = previousCommercialPlans.map(p => ({ ...current.find(x => x.id === p.id), ...p }));
  f.s.run("UPDATE ai_catalog SET terms=? WHERE revision=1", JSON.stringify(previous));
  periods(f.s.ledger, "sandbox", { commercial: true });
  const a = await f.account();
  assert.equal(a.revision, 2);
  assert.equal(a.contractRevision, 1);
  for (const p of a.plans.filter(p => ["max", "ultra"].includes(p.id))) {
    assert.equal(p.available, false);
    assert.equal((await f.manage(f.selection(p, a))).status, 409);
  }
  assert.equal(f.changes.length, 0);
  assert.equal((await f.manage(f.selection(commercialPlans[1], a))).status, 200);
  assert.equal((await f.manage(f.selection(commercialPlans[0], await f.account(), "keep"))).status, 200);
});

test("all six Dodo offers count workspace models, exclude paused routes and omit internal budgets", async t => {
  const { url, s } = await setup(t, commercialPlans[0], true);
  const roster = Array.from({ length: 23 }, (_, i) => "vendor/chat-" + i);
  s.availableModels = () => roster;
  s.run("INSERT OR REPLACE INTO ai_controls(scope,paused) VALUES(?,1)", "model:" + roster[0]);
  const { plans } = await (await fetch(url + "/plans")).json();
  assert.equal(plans.length, 6);
  for (const plan of plans) {
    assert.equal(plan.modelCount, 22);
    assert.equal(plan.available, true);
    for (const key of ["allowance", "aiBps", "models", "price"]) assert.ok(!(key in plan));
  }
});
