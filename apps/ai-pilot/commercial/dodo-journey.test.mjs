import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { digest, Ledger } from "../ledger.mjs";
import { accountServer, invoiceDownloads, liveAccountServer } from "./account.mjs";
import { commercialPlans, previousCommercialPlans } from "./catalog.mjs";
import { createDodoApi } from "./dodo-api.mjs";
import { dodoBilling } from "./dodo.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import { inference, models } from "./inference.mjs";
import { periods } from "./periods.mjs";
import { stagingPlanChanges, startWorkers } from "./runtime.mjs";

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
  const settings = {
    businessId, apiKey: "fixture", webhookSecret: "whsec_" + key.toString("base64"),
    async fetchImpl(url, init) {
      const upgrade = behavior.immediate?.(new URL(url), init);
      if (upgrade) return upgrade;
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
        if (init.method === "PATCH") {
          changes.push({ path, method: init.method, body: JSON.parse(init.body), key: init.headers["Idempotency-Key"] });
          if (behavior.status) return new Response(null, { status: behavior.status });
          subscription.cancel_at_next_billing_date = true;
          if (behavior.timeout) throw new Error("lost cancellation response");
          return Response.json(subscription);
        }
        if (behavior.readOutage && changes.length) return new Response(null, { status: 503 });
        if (changes.at(-1)?.method === "PATCH" && behavior.readOverride)
          return Response.json({ ...subscription, ...behavior.readOverride });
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
  };
  const api = createDodoApi(settings);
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
  return { api, http: settings.fetchImpl, failures, checkoutStatus, payment, subscription, checkouts, delivery, priceOverride, changes, behavior };
}

async function setup(t, plan = commercialPlans[0], followWorkspace = false, promotionProxy) {
  const s = periods(new Ledger(":memory:"), "sandbox", { commercial: true, followWorkspace });
  const { ai, keys, calls, config } = inferenceFixture(s, undefined, followWorkspace);
  s.funding = ai.fundingGuard;
  await ai.funding();
  const settings = {
    ...config, origin: "https://billing.example.org", admin: "admin", promotionProxy,
    billingProvider: "dodo", dodo: { businessId, products },
  };
  const dodo = provider(plan);
  const billing = dodoBilling(s, settings, dodo.api);
  const preflights = [];
  const server = accountServer(s, settings, {
    ...billing, ...stagingPlanChanges(billing, async (target, owner) => { preflights.push([target, owner]); }),
  }, ai, {
    verifyOTP: async (email) => ({ accountToken: email }),
    me: async (email) => ({ id: email.split("@")[0], email }),
  });
  const activate = t.mock.fn(ai.activate);
  const stop = startWorkers(ai, billing, () => {}, activate);
  t.after(async () => {
    server.close();
    await stop();
    s.db.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const post = (path, { cookie = "", view } = {}, data = {}, headers = {}) =>
    fetch(url + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", origin: settings.origin, cookie, ...headers },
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
  return { ...dodo, post, billing, preflights, ai, activate, url, s, keys, calls, buyer, other, login, profile, checkout, draft, success, webhook };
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
  const { s, payment, checkout, delivery, webhook, success, draft, keys, calls, activate } = await setup(t);
  assert.equal((await checkout()).status, 200);
  await webhook(delivery("dispute.opened", { payment_id: payment.payment_id, dispute_id: "dp_fixture" }));
  await webhook(success());
  assert.equal(s.current("buyer").frozen, 1);
  assert.ok(!activate.mock.calls.some(call => call.arguments[0]));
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

async function subscribed(t, plan = commercialPlans[0], cycleDays = 30, referred = false) {
  const f = await setup(t, plan);
  if (referred) {
    f.s.ledger.issue("affiliate");
    f.s.referrals.publish("operator", 1, {
      ...f.s.referrals.policy(), periods:2, renewals:true, eligiblePlans:["pro","max"],
    });
    f.s.referrals.attribute("buyer", f.s.referrals.code("affiliate"), 2);
  }
  assert.equal((await f.checkout()).status, 200);
  const period = f.payment.service_periods[0];
  period.ends_at = new Date(Date.parse(period.starts_at) + cycleDays * 86400000).toISOString();
  f.subscription.next_billing_date = period.ends_at;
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

function legacyScheduledUpgrade(s, subscription, target, confirmed) {
  const paid = s.active("buyer");
  assert.ok(paid.credits < target.allowance);
  const request = randomUUID();
  const event = "change:" + request;
  const change = {
    id: randomUUID(), quantity: 1, product_id: products[target.id], addons: [],
    recurring_pre_tax_amount: target.amount, effective_at: subscription.next_billing_date,
    payment_frequency_count: 1, payment_frequency_interval: "Month", tax_inclusive: false,
  };
  subscription.scheduled_change = change;
  s.ledger.tx(() => {
    s.run(`INSERT INTO hosted_plan_changes(orderId,grantId,plan,product,changeId,request)
      VALUES(?,?,?,?,?,?)`, paid.orderId, paid.id, target.id, change.product_id,
      confirmed ? change.id : null, confirmed ? null : request);
    s.run(`INSERT INTO hosted_events(id,kind,resource,hash,state,nextAt)
      VALUES(?,'subscription',?,?,?,?)`, event, subscription.subscription_id, digest(event),
      confirmed ? "processed" : "queued", Date.now() + 30000);
    if (confirmed) s.run("UPDATE ai_contracts SET nextPlan=?,updated=updated+1 WHERE orderId=?", target.id, paid.orderId);
  });
}

test("Dodo refuses a new scheduled upgrade from the old manage action before sending any change", async t => {
  const f = await subscribed(t);
  for (const plan of commercialPlans.slice(1)) {
    const response = await f.manage(f.selection(plan));
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, "upgrade_quote_required");
  }
  assert.equal(f.changes.length, 0);
  assert.equal(f.s.get("SELECT count(*) n FROM hosted_plan_changes").n, 0);
  assert.deepEqual((await f.account()).period, f.original.period);
});

test("Dodo stops renewal once while checkout is paused and keeps the same paid key through expiry", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await subscribed(t);
  const { account, original, selection, manage, s, keys, changes, billing, ai } = f;
  assert.equal(original.billingBusiness, businessId);
  assert.equal((await f.profile(f.other)).billingBusiness, undefined);
  s.run("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
  const request = selection(commercialPlans[0], original, "cancel");
  f.behavior.timeout = true;
  const responses = await Promise.all([manage(request), manage(request)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].path, "/subscriptions/sub_fixture");
  assert.equal(changes[0].method, "PATCH");
  assert.deepEqual(changes[0].body, { cancel_at_next_billing_date: true });
  const ending = await account();
  assert.equal(ending.renew, 0);
  assert.equal(ending.scheduledAction, "cancel");
  assert.equal(ending.cancellationPending, false);
  assert.equal(ending.state, "active");
  assert.equal(ending.nextAt, original.period.end);
  assert.equal(ending.subscriptionView, undefined);
  assert.deepEqual(ending.period, original.period);
  assert.deepEqual(ending.payments, original.payments);
  assert.equal((await manage(request)).status, 409);
  assert.equal((await manage(selection(commercialPlans[1]))).status, 409);
  await f.webhook(f.delivery("subscription.updated", f.subscription));
  await f.webhook(f.success());
  await billing.revokeClosedKeys(ai.disable);
  assert.equal((await f.draft()).status, 200);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].disabled, false);
  assert.equal(s.active("buyer", original.period.end - 1).id, original.period.id);
  t.mock.timers.setTime(original.period.end);
  assert.throws(() => s.active("buyer"), /no_active_period/);
  await billing.revokeClosedKeys(ai.disable);
  assert.equal(keys[0].disabled, true);
  f.subscription.status = "cancelled";
  await f.webhook(f.delivery("subscription.cancelled", f.subscription));
  assert.equal(s.contract("buyer").state, "canceled");
  assert.equal(changes.length, 1);
  assert.equal(f.checkouts.length, 1);
});

test("Dodo cancellation rejects crossed, stale, unowned and frozen confirmations before PATCH", async t => {
  const f = await subscribed(t);
  const { selection, manage, buyer, other, original, subscription: sub, billing } = f;
  const request = selection(commercialPlans[0], original, "cancel");
  assert.equal((await manage(request, {})).status, 401);
  assert.equal((await manage(request, other)).status, 409);
  assert.equal((await manage(request, { ...other, view: buyer.view })).status, 409);
  for (const patch of [{ subscriptionView: "stale" }, { revision: 0 }, { amount: 1 }, { amount: undefined },
    selection(commercialPlans[1], original, "cancel")])
    assert.equal((await manage({ ...request, ...patch })).status, 409);
  for (const patch of [{ customer: { customer_id: "cus_other" } }, { metadata: { order: "wrong" } },
    { previous_billing_date: sub.next_billing_date }, { next_billing_date: sub.previous_billing_date },
    { product_id: "pdt_other" }, { recurring_pre_tax_amount: 500 }, { status: "cancelled" }, { status: "paused" }]) {
    const prior = { ...sub };
    Object.assign(sub, patch);
    assert.equal((await manage(request)).status, 409);
    Object.assign(sub, prior);
  }
  await assert.rejects(billing.manage("buyer", "cancel", request.plan, async () => { throw Error("revoked"); },
    original.revision), /revoked/);
  await assert.rejects(billing.manage("buyer", "cancel", request.plan, async () => {
    f.s.run("UPDATE ai_periods SET plan='plus' WHERE grantId=?", original.period.id);
  }, original.revision), /subscription_changed/);
  assert.notEqual((await f.account()).subscriptionView, original.subscriptionView);
  f.s.run("UPDATE ai_periods SET plan='starter' WHERE grantId=?", original.period.id);
  await assert.rejects(billing.manage("buyer", "cancel", request.plan, async () => {
    f.s.freeze("dodo:pay_fixture", "hold");
  }, original.revision), /subscription_changed/);
  assert.equal((await manage(request)).status, 409);
  assert.equal(f.changes.length, 0);
  assert.equal((await f.account()).cancellationPending, false);
});

test("Dodo cancellation uses the signed plan price, refuses an unknown switch and recognizes an external cancellation", async t => {
  const { billing, selection, account, manage, original, subscription, changes } = await subscribed(t);
  await billing.reprice("admin", 1, { plan: "starter", price: "pdt_starter2", amount: 1100 }, async () => {});
  const cancel = a => selection(commercialPlans[0], a, "cancel");
  assert.equal((await manage(cancel(original))).status, 409);
  const current = await account();
  assert.equal(current.plans[0].amount, 1000);
  assert.equal((await manage({ ...cancel(current), amount: 1100 })).status, 409);
  subscription.scheduled_change = {
    id: "external", quantity: 1, product_id: products.plus, addons: [], recurring_pre_tax_amount: 2000,
    effective_at: subscription.next_billing_date, payment_frequency_count: 1,
    payment_frequency_interval: "Month", tax_inclusive: false,
  };
  assert.equal((await manage(cancel(current))).status, 409);
  subscription.scheduled_change = null;
  subscription.cancel_at_next_billing_date = true;
  assert.equal((await manage(cancel(current))).status, 200);
  assert.equal((await account()).scheduledAction, "cancel");
  assert.equal(changes.length, 0);
});

test("Dodo cancellation requires an explicit Keep for a planned switch and never clears an uncertain switch", async t => {
  const { behavior, selection, manage, account, changes, s, billing } = await subscribed(t, commercialPlans[2]);
  const cancel = a => selection(commercialPlans[2], a, "cancel");
  behavior.readOutage = true;
  assert.equal((await manage(selection(commercialPlans[1]))).ok, false);
  assert.equal((await (await manage(cancel(await account()))).json()).error, "checkout_in_review");
  behavior.readOutage = false;
  s.run("UPDATE hosted_events SET nextAt=0 WHERE state='queued'");
  await billing.drain();
  const scheduled = await account();
  assert.equal(scheduled.nextPlan, "plus");
  assert.equal((await (await manage(cancel(scheduled))).json()).error, "keep_plan_first");
  assert.equal(changes.length, 1);
  assert.equal((await manage(selection(commercialPlans[2], scheduled, "keep"))).status, 200);
  assert.equal((await manage(cancel(scheduled))).status, 409);
  assert.equal((await manage(cancel(await account()))).status, 200);
  assert.deepEqual(changes.map(c => c.method), ["POST", "DELETE", "PATCH"]);
});

test("Dodo holds an uncertain cancellation across stale reads and retries only with a fresh explicit confirmation", async t => {
  const f = await subscribed(t, commercialPlans[2]);
  const { account, behavior, selection, manage, changes, billing, s, buyer, other } = f;
  const cancel = a => selection(commercialPlans[2], a, "cancel");
  const original = cancel(f.original);
  behavior.status = 503;
  assert.equal((await (await manage(original)).json()).error, "cancellation_pending");
  const pending = await account();
  assert.equal(pending.cancellationPending, true);
  assert.equal(pending.renew, 1);
  assert.equal(pending.scheduledAction, null);
  assert.notEqual(pending.subscriptionView, original.subscriptionView);
  assert.equal((await manage(original)).status, 409);
  assert.equal((await (await manage(selection(commercialPlans[1], pending))).json()).error, "cancellation_pending");
  assert.equal((await f.post("/cancellation-status", other, cancel(pending))).status, 409);
  assert.equal((await f.post("/cancellation-status", buyer, original)).status, 409);
  const status = await f.post("/cancellation-status", buyer, { subscriptionView: pending.subscriptionView });
  assert.deepEqual(await status.json(), { pending: true });
  s.run("UPDATE hosted_events SET nextAt=0 WHERE state='queued'");
  await billing.drain();
  assert.equal(changes.length, 1);
  assert.equal((await account()).cancellationPending, true);
  behavior.status = 422;
  assert.equal((await (await manage(cancel(pending))).json()).error, "cancellation_pending");
  assert.equal((await manage(cancel(pending))).status, 409);
  delete behavior.status;
  assert.equal((await manage(cancel(await account()))).status, 200);
  assert.equal(changes.length, 3);
  assert.equal(new Set(changes.map(c => c.key)).size, 1);
  assert.equal((await account()).cancellationPending, false);
  assert.equal((await account()).renew, 0);
});

for (const result of ["rejected", "applied", "foreign", "conflict"]) {
  test("Dodo cancellation resolves " + result + " only from the exact server-side subscription", async t => {
    const f = await subscribed(t);
    const { selection, manage, behavior, changes, account, original, buyer } = f;
    const request = selection(commercialPlans[0], original, "cancel");
    if (result === "rejected") behavior.status = 422;
    if (result === "applied") behavior.readOutage = true;
    if (result === "foreign") behavior.readOverride = { customer: { customer_id: "cus_wrong" } };
    if (result === "conflict") behavior.readOverride = { scheduled_change: {
      id: "switch", quantity: 1, product_id: products.plus, addons: [], recurring_pre_tax_amount: 2000,
      effective_at: f.subscription.next_billing_date, payment_frequency_count: 1,
      payment_frequency_interval: "Month", tax_inclusive: false,
    } };
    const response = await manage(request);
    const rejected = result === "rejected";
    assert.equal((await response.json()).error, rejected ? "change_rejected" : "cancellation_pending");
    const a = await account();
    assert.equal(a.renew, 1);
    assert.equal(a.cancellationPending, !rejected);
    assert.equal((await manage(request)).status, 409);
    assert.equal(changes.length, 1);
    if (rejected) return;
    delete behavior.readOverride;
    delete behavior.readOutage;
    if (result === "applied") {
      assert.equal((await manage(selection(commercialPlans[0], a, "cancel"))).status, 200);
    } else {
      const status = await f.post("/cancellation-status", buyer, { subscriptionView: a.subscriptionView });
      assert.deepEqual(await status.json(), { pending: false });
    }
    assert.equal((await account()).scheduledAction, "cancel");
    assert.equal((await account()).cancellationPending, false);
    assert.equal(changes.length, 1);
  });
}

test("an uncertain cancellation cannot be replayed on a newly paid period", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await subscribed(t);
  f.behavior.status = 503;
  const cancel = a => f.selection(commercialPlans[0], a, "cancel");
  assert.equal((await f.manage(cancel(f.original))).status, 409);
  const pending = await f.account();
  t.mock.timers.setTime(f.original.period.end + 1000);
  renewal(f, commercialPlans[0], "renewal");
  await f.webhook(f.success());
  const user = await f.login(customer.email);
  const next = await f.profile(user);
  assert.notEqual(next.period.id, pending.period.id);
  assert.equal(next.renew, 1);
  assert.equal(next.cancellationPending, false);
  assert.equal((await f.manage(cancel(pending), user)).status, 409);
  assert.equal(f.changes.length, 1);
});

for (const [from, to] of [[1, 0], [4, 2], [5, 4]]) {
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
  const { manage, selection, changes, checkouts, account, original, behavior, s } = await subscribed(t, commercialPlans[2]);
  const request = selection(commercialPlans[1]);
  behavior.timeout = true;
  assert.equal((await manage(request)).status, 200);
  const pending = await account();
  const keep = selection(commercialPlans[2], pending, "keep");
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
  const f = await subscribed(t, commercialPlans[2]);
  const { manage, selection, subscription: sub, changes, other, billing, s, original, priceOverride } = f;
  const request = selection(commercialPlans[1]);
  assert.equal((await manage(request, other)).status, 409);
  for (const patch of [{ amount: 1 }, { revision: 0 }, { subscriptionView: "stale" }, selection(commercialPlans[2])])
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
  const { manage, selection, subscription, behavior, account, changes, s, billing } = await subscribed(t, commercialPlans[2]);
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
  const f = await subscribed(t, commercialPlans[2]);
  assert.equal((await f.manage(f.selection(commercialPlans[1]))).status, 200);
  t.mock.timers.setTime(f.original.period.end + 500);
  renewal(f, commercialPlans[2], "renewal");
  await f.webhook(f.success());
  assert.equal((await f.profile(await f.login(customer.email))).nextPlan, null);
  assert.equal(f.s.current("buyer").plan, "pro");
  assert.equal(f.s.get("SELECT count(*) n FROM hosted_plan_changes").n, 0);
});

test("Dodo Live preserves a legacy upgrade reserve and permits cancellation during an outage", async t => {
  const s = periods(new Ledger(":memory:"), "live", { commercial: true });
  t.after(() => s.db.close());
  const dodo = provider(commercialPlans[0]);
  const billing = dodoBilling(s, {
    billingProvider: "dodo", environment: "live", origin: "https://billing.example.org", dodo: { businessId, products },
  }, { ...dodo.api, environment: "live" });
  s.run("UPDATE ai_controls SET paused=0");
  s.ledger.issue("buyer");
  const data = { total_credits: 17, total_usage: 0 };
  const workspace = randomUUID();
  const ai = inference(s, {
    environment: "live", workspace, guardrail: randomUUID(), management: "fixture", master: randomBytes(32),
    liveFunding: { workspace, ceilingMicros: 100000000, reserveMicros: 1000000 },
  }, async path => {
    if (data.offline) throw Error("offline");
    return path === "credits" ? { data } : { data: { workspace_id: workspace, reset_interval: null, limit_usd: 100 } };
  });
  s.funding = ai.fundingGuard;
  const authorize = async () => {};
  await s.funding.refresh();
  await billing.checkout("buyer", customer.email, "starter", authorize, 1);
  const event = dodo.delivery("payment.succeeded", { payment_id: "pay_fixture" });
  billing.accept(event.body, event.headers);
  await billing.drain();
  assert.equal(s.funding.snapshot().renewals, 8000000);
  await assert.rejects(billing.manage("buyer", "change", "plus", authorize, 1), /upgrade_quote_required/);
  assert.equal(dodo.changes.length, 0);
  assert.equal(s.funding.snapshot().renewals, 8000000);
  legacyScheduledUpgrade(s, dodo.subscription, commercialPlans[1], false);
  assert.equal(s.funding.snapshot().renewals, 16000000);
  assert.throws(() => s.funding.requireCoverage("upgrade"), /renewal_shortfall/);
  data.total_credits = 25;
  await s.funding.refresh();
  s.funding.requireCoverage("upgrade");
  dodo.subscription.scheduled_change.quantity = 2;
  s.run("UPDATE hosted_events SET nextAt=0");
  await billing.drain();
  assert.equal(dodo.changes.length, 0);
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
  s.run("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
  dodo.behavior.status = 503;
  const origin = "https://billing.example.org";
  const config = {
    environment: "live", billingProvider: "dodo", origin, accounts: "https://accounts.example.org", admin: "admin",
    liveAccess: "listed", owners: ["another-buyer"], dodo: { businessId, products },
  };
  const env = {
    AI_BILLING_ENVIRONMENT: "live", STARTUPBOT_DODO_LIVE_BUSINESS: businessId, STARTUPBOT_LIVE_ORIGIN: origin,
    DODO_LIVE_API_KEY: "dodo_live_example.fixture", DODO_LIVE_WEBHOOK_SECRET: randomBytes(32).toString("base64"),
  };
  const client = {
    verifyOTP: async email => ({ accountToken: email }),
    me: async email => ({ id: "buyer", email }),
  };
  const { server } = await liveAccountServer(s, config, env, ai, { client, http: dodo.http });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  let cookie = "";
  const post = (path, body = {}) => fetch("http://127.0.0.1:" + server.address().port + path, {
    method: "POST", headers: { origin, cookie, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const login = await post("/login", { email: customer.email, otp: "00000000" });
  cookie = login.headers.get("set-cookie").split(";")[0];
  const profile = await post("/account");
  const a = await profile.json();
  assert.equal(profile.status, 200, a.error);
  assert.equal(a.accepting, false);
  assert.equal(a.modelTerms.accepted, false);
  assert.equal(a.billingBusiness, businessId);
  const result = await post("/manage", { view: a.view, action: "cancel", plan: a.period.plan,
    amount: commercialPlans[0].amount, revision: a.revision, subscriptionView: a.subscriptionView });
  assert.equal((await result.json()).error, "cancellation_pending");
  assert.equal(s.funding.snapshot().renewals, 8000000);
  assert.equal(s.funding.snapshot().paid, 8000000);
  dodo.subscription.cancel_at_next_billing_date = true;
  s.run("UPDATE hosted_events SET nextAt=0");
  await billing.drain();
  assert.equal(s.funding.snapshot().renewals, 0);
  assert.equal(s.funding.snapshot().paid, 8000000);
  assert.equal(s.active("buyer").credits, 8000000);
  assert.equal(dodo.changes.filter(c => c.method === "PATCH").length, 1);
});

test("Dodo never deletes a different pending change, even one with the same product and date", async t => {
  const f = await subscribed(t, commercialPlans[2]);
  assert.equal((await f.manage(f.selection(commercialPlans[1]))).status, 200);
  const pending = await f.account();
  f.subscription.scheduled_change.id = randomUUID();
  assert.equal((await f.manage(f.selection(commercialPlans[2], pending, "keep"))).status, 409);
  assert.equal(f.changes.length, 1);
  assert.equal((await f.account()).nextPlan, "plus");
});

test("Dodo holds a disputed switch and refuses incorrect product, customer, order, proration or renewal window", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await subscribed(t, commercialPlans[2]);
  const { payment, subscription: sub, webhook, success, delivery, s, keys } = f;
  assert.equal((await f.manage(f.selection(commercialPlans[1]))).status, 200);
  t.mock.timers.setTime(f.original.period.end + 500);
  renewal(f, commercialPlans[1]);
  const period = payment.service_periods[0];
  for (const [object, patch] of [
    [payment, { customer: { customer_id: "cus_other" } }], [payment, { metadata: { order: "wrong" } }],
    [payment, { checkout_session_id: "cks_other" }], [sub, { product_id: "pdt_max" }],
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

test("a paid downgrade can settle after a lost schedule read without a second POST", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await subscribed(t, commercialPlans[2]);
  const target = commercialPlans[1];
  t.mock.timers.setTime(f.original.period.end - 10000);
  const session = await f.login(customer.email);
  f.behavior.readOutage = true;
  const result = await f.manage(f.selection(target, await f.profile(session)), session);
  assert.equal((await result.json()).error, "dodo_unavailable");
  assert.equal((await f.profile(session)).planChangePending, true);
  t.mock.timers.setTime(f.original.period.end + 60000);
  f.behavior.readOutage = false;
  renewal(f, target);
  await f.webhook(f.success());
  await f.webhook(f.success());
  assert.equal(f.s.current("buyer").plan, target.id);
  assert.equal(f.s.get("SELECT count(*) n FROM hosted_plan_changes").n, 0);
  assert.equal(f.changes.length, 1);
  assert.equal(f.keys.length, 2);
});

test("Dodo recovers a paid legacy upgrade without an intermediate schedule read or a new POST", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await subscribed(t);
  const next = commercialPlans[1];
  t.mock.timers.setTime(f.original.period.end - 10000);
  const session = await f.login(customer.email);
  legacyScheduledUpgrade(f.s, f.subscription, next, false);
  assert.equal(f.changes.length, 0);
  assert.equal((await f.profile(session)).planChangePending, true);
  assert.equal(f.s.contract("buyer").nextPlan, null);
  t.mock.timers.setTime(f.original.period.end + 60000);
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
  assert.equal(f.changes.length, 0);
  assert.equal(f.keys.length, 2);
});

test("one absent schedule read cannot remove a confirmed legacy upgrade before paid renewal", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await subscribed(t);
  legacyScheduledUpgrade(f.s, f.subscription, commercialPlans[1], true);
  f.subscription.scheduled_change = null;
  await f.webhook(f.delivery("subscription.updated", f.subscription));
  assert.equal((await f.account()).nextPlan, "plus");
  assert.equal(f.s.get("SELECT count(*) n FROM hosted_plan_changes").n, 1);
  t.mock.timers.setTime(f.original.period.end + 1000);
  renewal(f, commercialPlans[1]);
  await f.webhook(f.success());
  assert.equal(f.s.current("buyer").plan, "plus");
  assert.equal(f.changes.length, 0);
});

for (const alreadyRemoved of [true, false]) {
  test("retry Keep safely after an ambiguous DELETE, removal already applied = " + alreadyRemoved, async t => {
    const f = await subscribed(t, commercialPlans[2]);
    assert.equal((await f.manage(f.selection(commercialPlans[1]))).status, 200);
    const keep = f.selection(commercialPlans[2], await f.account(), "keep");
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
  const f = await subscribed(t, commercialPlans[2]);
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
  assert.equal((await f.manage(f.selection(commercialPlans[2], await f.account(), "keep"))).status, 200);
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

async function immediateUpgrade(t, { spent = 0, cycleDays = 30, subtotal = 16334, tax = 1634, referred = false } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const [, , pro, , target] = commercialPlans;
  const f = await subscribed(t, pro, cycleDays, referred);
  const day = 86400000;
  const start = f.original.period.start + 8 * day;
  const end = start + cycleDays * day;
  t.mock.timers.setTime(start);
  if (spent) f.s.run("UPDATE grants SET spent=? WHERE id=?", spent, f.original.period.id);
  const buyer = await f.login(customer.email);
  const other = await f.login("other@example.org");
  const account = () => f.profile(buyer);
  const original = await account();
  const { revision, subscriptionView } = original;
  const selection = { revision, subscriptionView, plan: target.id, amount: target.amount };
  const quote = (changes, user = buyer) => f.post("/upgrade-quote", user, { ...selection, ...changes });
  async function offer() {
    const response = await quote();
    const value = await response.json();
    assert.equal(response.status, 200, JSON.stringify(value));
    return value;
  }
  const confirm = (q, changes, user = buyer) => f.post("/manage", user, {
    ...selection, action: "upgrade", quote: q.request, total: q.total, ...changes,
  });
  const status = async (user = buyer) =>
    f.post("/upgrade-status", user, { subscriptionView: (await account()).subscriptionView });
  const path = "/subscriptions/sub_fixture/change-plan";
  const discounts = [], bindings = [], previews = [], charges = [], lookups = [];
  const behavior = {};
  const next = {
    ...f.subscription, product_id: products[target.id], recurring_pre_tax_amount: target.amount,
    previous_billing_date: new Date(start).toISOString(), next_billing_date: new Date(end).toISOString(),
  };
  const activated = () => f.delivery("payment.succeeded", { payment_id: "pay_upgrade" });
  const originalPayment = structuredClone(f.payment);
  function settle() {
    const { metadata } = charges[0].body;
    Object.assign(f.subscription, next, { metadata });
    Object.assign(f.payment, {
      payment_id: "pay_upgrade", charge_type: "plan_change", checkout_session_id: null,
      discount_id: charges[0].body.discount_codes.length ? "dis_test" : null,
      discounts: charges[0].body.discount_codes.length ? [{ discount_id: "dis_test" }] : [], metadata,
      status: "succeeded", created_at: next.previous_billing_date,
      tax, total_amount: subtotal + tax,
      service_periods: [{ subscription_id: next.subscription_id, starts_at: next.previous_billing_date,
        ends_at: next.next_billing_date, proration_factor: "1" }],
    });
  }
  f.behavior.immediate = (url, init) => {
    const body = init.body && JSON.parse(init.body);
    const key = init.headers["Idempotency-Key"];
    if (url.pathname === "/discounts" && init.method === "POST") {
      discounts.push({ body, key });
      return Response.json({ ...body, business_id: businessId, discount_id: "dis_test", code: "TESTCODE" });
    }
    if (url.pathname === "/discounts/dis_test/customers" && init.method === "POST") {
      bindings.push({ body, key });
      return Response.json({});
    }
    if (url.pathname === path + "/preview" && init.method === "POST") {
      previews.push(body);
      return Response.json({
        immediate_charge: { effective_at: next.previous_billing_date, summary: {
          tax, currency: "USD", total_amount: subtotal + tax, customer_credits: 0, ...behavior.summary,
        } },
        new_plan: { ...next, recurring_pre_tax_amount: subtotal, discount_id: body.discount_codes.length ? "dis_test" : null },
        future_payments: [{ cycles: null, amount: target.amount + 2000, tax: 2000, ...behavior.forecast }],
      });
    }
    if (url.pathname === path && init.method === "POST" && body.effective_at === "immediately") {
      charges.push({ body, key });
      if (behavior.rejected) return new Response(null, { status: 422 });
      if (!behavior.delayed) settle();
      if (behavior.timeout) throw Error("lost charge response");
      return Response.json({ payment_id: "pay_upgrade" });
    }
    if (url.pathname === "/payments" && init.method === "GET") {
      lookups.push(url.search);
      return Response.json({ items: [f.payment] });
    }
    if (url.pathname === "/payments/pay_fixture" && init.method === "GET")
      return Response.json(originalPayment);
  };
  return { ...f, buyer, other, original, account, target, quote, offer, confirm, status, discounts, bindings,
    previews, charges, lookups, behavior, settle, activated, start, end };
}

test("Dodo charges one discounted Pro-to-Max month today, rotates the key and renews at list price", async t => {
  const f = await immediateUpgrade(t);
  const { buyer, s, keys, original, target, account, discounts, bindings, charges, previews } = f;
  const prior = s.active("buyer");
  const originalEvent = f.success();
  const q = await f.offer();
  assert.deepEqual([q.credit, q.list, q.amount, q.tax, q.total, q.elapsedBps, q.usageBps],
    [3666, 20000, 16334, 1634, 17968, 2666, 0]);
  assert.equal(q.nextAt, f.end);
  assert.ok(q.expiresAt > Date.now());
  assert.match(q.request, /^[a-f0-9-]{36}$/);
  assert.deepEqual(await f.offer(), q);
  assert.equal(discounts.length, 1);
  assert.equal(discounts[0].key, "credit-" + q.request);
  assert.equal(bindings[0].key, "bind-" + q.request);
  assert.equal(discounts[0].body.amount, q.credit);
  assert.equal(discounts[0].body.subscription_cycles, 1);
  assert.equal(discounts[0].body.usage_limit, 1);
  assert.equal(discounts[0].body.per_customer_usage_limit, 1);
  assert.equal(discounts[0].body.customer_eligibility, "specific");
  assert.equal(discounts[0].body.preserve_on_plan_change, false);
  assert.deepEqual(discounts[0].body.restricted_to, [products.max]);
  assert.deepEqual(bindings.map(b => b.body), [{ customer_ids: [customer.customer_id] }]);
  assert.equal(charges.length, 0);
  assert.equal((await account()).period.id, original.period.id);
  assert.equal(keys.length, 1);
  const response = await f.confirm(q);
  assert.equal(response.status, 200, await response.text());
  await flush();
  assert.equal(charges.length, 1);
  assert.equal(charges[0].key, q.request);
  const expected = {
    product_id: products.max, quantity: 1, effective_at: "immediately",
    proration_billing_mode: "full_immediately", on_payment_failure: "prevent_change",
    metadata: { order: prior.orderId, upgrade: q.request }, discount_codes: ["TESTCODE"],
  };
  assert.deepEqual(charges[0].body, expected);
  assert.deepEqual(previews, [expected, expected]);
  const event = f.activated();
  await f.webhook(event);
  await f.webhook(event);
  await f.webhook(f.activated());
  await f.webhook(originalEvent);
  const upgraded = await account();
  assert.notEqual(upgraded.period.id, prior.id);
  assert.equal(upgraded.period.plan, target.id);
  assert.equal(upgraded.period.start, f.start);
  assert.equal(upgraded.period.end, f.end);
  assert.equal(upgraded.period.allowance, 160000000);
  assert.equal(upgraded.period.used, 0);
  assert.equal(upgraded.period.windows.at(-1).nextAt, f.start + 7 * 86400000);
  assert.equal(upgraded.nextAt, f.end);
  assert.equal(upgraded.upgradePending, false);
  assert.equal(s.current("buyer", f.start - 1).id, prior.id);
  assert.equal(s.current("buyer", f.start - 1).end, f.start);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 2);
  assert.equal(s.get("SELECT count(*) n FROM ai_paid_upgrades").n, 1);
  assert.deepEqual(upgraded.payments.map(p => [p.plan, p.amount, p.tax]), [
    ["max", q.amount, q.tax], ["pro", 5000, 500],
  ]);
  assert.equal(upgraded.payments[1].end, prior.end);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0].hash, keys[1].hash);
  await f.billing.revokeClosedKeys(f.ai.disable);
  assert.equal(keys[0].disabled, true);
  assert.equal(keys[1].disabled, false);
  assert.equal((await f.draft(buyer)).status, 200);
  assert.equal((await f.confirm(q)).status, 409);
  assert.equal(charges.length, 1);
  assert.doesNotMatch(JSON.stringify([q, upgraded]), /TESTCODE|dis_test|fixture-secret/);
  t.mock.timers.setTime(f.end + 1000);
  renewal(f, target, "renewal");
  f.payment.discount_id = null;
  f.payment.discounts = [];
  f.payment.metadata = { order: prior.orderId };
  await f.webhook(f.success());
  const renewed = await f.profile(await f.login(customer.email));
  assert.equal(renewed.period.plan, target.id);
  assert.equal(renewed.period.allowance, target.allowance);
  assert.equal(renewed.payments[0].amount, target.amount);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 3);
  assert.equal(charges.length, 1);
});

test("Dodo charges $175 before tax for Pro to Max on day eight with half the Pro allowance used", async t => {
  const f = await immediateUpgrade(t, { spent: 20000000, cycleDays: 28, subtotal: 17500, tax: 1750 });
  const previous = f.original.period;
  assert.equal(previous.allowance, 40000000);
  assert.equal(previous.used, 20000000);
  assert.equal(previous.pending, 0);
  assert.equal(previous.windows.at(-1).limit, 10000000);
  const q = await f.offer();
  assert.deepEqual([q.elapsedBps, q.usageBps, q.credit, q.list, q.amount, q.tax, q.total],
    [2857, 5000, 2500, 20000, 17500, 1750, 19250]);
  assert.equal(f.discounts[0].body.amount, 2500);
  assert.equal((await f.confirm(q)).status, 200);
  await f.webhook(f.activated());
  await f.webhook(f.activated());
  const after = await f.account();
  assert.equal(f.charges.length, 1);
  assert.deepEqual(f.preflights, [["max", "buyer"], ["max", "buyer"]]);
  assert.deepEqual(f.charges[0].body.discount_codes, ["TESTCODE"]);
  assert.equal(f.payment.total_amount - f.payment.tax, 17500);
  assert.equal(after.payments[0].amount, 17500);
  assert.equal(after.payments[0].tax, 1750);
  assert.deepEqual(after.payments[0].breakdown, {
    list: 20000, credit: 2500, from: "StartupBot Pro", elapsedBps: 2857, usageBps: 5000,
  });
  assert.equal(after.period.plan, "max");
  assert.notEqual(after.period.id, previous.id);
  assert.equal(after.period.start, f.start);
  assert.equal(after.period.end, f.end);
  assert.equal(after.period.allowance, 160000000);
  assert.equal(after.period.remaining, 160000000);
  assert.equal(after.period.used, 0);
  assert.equal(after.period.windows.at(-1).limit, 40000000);
  assert.equal(f.s.current("buyer", f.start - 1).spent, 20000000);
  assert.equal(f.s.get("SELECT carryUsed FROM ai_paid_upgrades").carryUsed, 0);
  assert.equal(previous.remaining + q.amount * 8000, after.period.allowance);
  await f.billing.revokeClosedKeys(f.ai.disable);
  assert.deepEqual(f.keys.map(k => k.disabled), [true, false]);
  assert.equal((await f.draft(f.buyer)).status, 200);
});

test("Dodo blocks crossed accounts, changed totals, stale usage and expired upgrade quotes before capture", async t => {
  const f = await immediateUpgrade(t);
  assert.equal((await f.quote({}, {})).status, 401);
  assert.equal((await f.quote({}, f.other)).status, 409);
  for (const patch of [{ subscriptionView: "stale" }, { revision: 0 }, { amount: 0 }])
    assert.equal((await f.quote(patch)).status, 409);
  assert.equal(f.discounts.length, 0);
  const q = await f.offer();
  assert.equal((await f.confirm(q, {}, f.other)).status, 409);
  for (const change of [{ total: q.total - 1 }, { amount: q.amount }, { quote: randomUUID() }])
    assert.equal((await f.confirm(q, change)).status, 409);
  assert.equal((await f.draft(f.buyer)).status, 200);
  assert.equal((await f.confirm(q)).status, 409);
  const renewed = await f.offer();
  t.mock.timers.setTime(renewed.expiresAt + 1);
  assert.equal((await f.confirm(renewed)).status, 409);
  assert.equal(f.charges.length, 0);
  assert.equal(f.s.active("buyer").plan, "pro");
  assert.equal(f.keys.length, 1);
});

test("Dodo refuses a changed final preview and an explicit provider rejection preserves the current plan", async t => {
  const f = await immediateUpgrade(t);
  const q = await f.offer();
  f.behavior.summary = { tax: q.tax + 1, total_amount: q.total + 1 };
  assert.equal((await f.confirm(q)).status, 409);
  assert.equal(f.charges.length, 0);
  const changed = await f.offer();
  assert.notEqual(changed.request, q.request);
  assert.equal(changed.total, q.total + 1);
  delete f.behavior.summary;
  assert.equal((await f.confirm(changed)).status, 409);
  const refreshed = await f.offer();
  f.behavior.forecast = { amount: 22001 };
  const mismatch = await f.confirm(refreshed);
  assert.equal(mismatch.status, 409);
  assert.equal((await mismatch.json()).error, "upgrade_review");
  assert.equal(f.charges.length, 0);
  delete f.behavior.forecast;
  const fresh = await f.offer();
  f.behavior.rejected = true;
  assert.equal((await f.confirm(fresh)).status, 409);
  assert.equal(f.charges.length, 1);
  const profile = await f.account();
  assert.equal(profile.period.id, f.original.period.id);
  assert.equal(profile.upgradePending, false);
  assert.equal((await f.draft(f.buyer)).status, 200);
  assert.equal(f.keys.length, 1);
});

test("Dodo reconciles an ambiguous charge by reading one payment and prevents a competing upgrade, cancellation or draft", async t => {
  const f = await immediateUpgrade(t);
  f.behavior.delayed = true;
  f.behavior.timeout = true;
  const q = await f.offer();
  const results = await Promise.all([f.confirm(q), f.confirm(q)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal(f.charges.length, 1);
  const pending = await f.account();
  assert.equal(pending.upgradePending, true);
  assert.equal(pending.period.id, f.original.period.id);
  assert.equal((await f.confirm(q)).status, 409);
  assert.equal((await f.quote()).status, 409);
  assert.equal((await f.manage(f.selection(commercialPlans[2], pending, "cancel"), f.buyer)).status, 409);
  assert.equal((await f.draft(f.buyer)).status, 409);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.status(f.other)).status, 409);
  assert.equal(f.discounts.length, 1);
  f.settle();
  const status = await f.status();
  assert.equal(status.status, 200, await status.clone().text());
  assert.equal((await status.json()).pending, false);
  await flush();
  assert.equal((await f.account()).period.plan, "max");
  assert.ok(f.lookups.length > 0);
  assert.ok(f.lookups.every(q => q === "?subscription_id=sub_fixture&page_size=25"));
  assert.equal(f.charges.length, 1);
  assert.equal(f.keys.length, 2);
});

test("Dodo upgrade readback holds a mismatched receipt until a verified payment is recovered by the worker", async t => {
  const f = await immediateUpgrade(t);
  f.behavior.delayed = true;
  const q = await f.offer();
  assert.equal((await f.confirm(q)).status, 200);
  f.settle();
  const { payment, subscription } = f;
  for (const [row, patch] of [
    [payment, { total_amount: q.total - 1 }],
    [payment, { tax: q.tax + 1 }],
    [payment, { metadata: { ...payment.metadata, order: randomUUID() } }],
    [payment, { metadata: { ...payment.metadata, upgrade: randomUUID() } }],
    [payment, { discount_id: "dis_wrong" }],
    [payment, { discounts: [{ discount_id: "dis_wrong" }] }],
    [payment, { customer: { customer_id: "cus_other" } }],
    [payment, { subscription_id: "sub_other", subscription_ids: ["sub_other"] }],
    [subscription, { product_id: products.pro }],
    [subscription, { recurring_pre_tax_amount: q.amount }],
    [subscription, { next_billing_date: new Date(f.end + 1).toISOString() }],
  ]) {
    const clean = { ...row };
    Object.assign(row, patch);
    await f.webhook(f.activated());
    assert.equal((await f.account()).upgradePending, true, JSON.stringify(patch));
    assert.equal(f.s.active("buyer").id, f.original.period.id);
    assert.equal(f.keys.length, 1);
    Object.assign(row, clean);
  }
  t.mock.timers.setTime(f.start + 6000);
  await f.billing.drain();
  await flush();
  const account = await f.account();
  assert.equal(account.upgradePending, false);
  assert.equal(account.period.plan, "max");
  assert.equal(f.keys.length, 2);
  assert.equal(f.charges.length, 1);
  assert.equal(f.s.get("SELECT count(*) n FROM grants").n, 2);
});

test("Dodo released upgrade requires both a failed payment and a matching unchanged subscription", async t => {
  const f = await immediateUpgrade(t);
  f.behavior.delayed = true;
  const q = await f.offer();
  assert.equal((await f.confirm(q)).status, 200);
  const original = structuredClone(f.subscription);
  f.settle();
  f.payment.status = "failed";
  assert.equal((await f.status()).status, 409);
  assert.equal((await f.account()).upgradePending, true);
  Object.assign(f.subscription, original);
  const response = await f.status();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).pending, false);
  assert.equal(f.s.active("buyer").id, f.original.period.id);
  assert.equal((await f.account()).upgradePending, false);
  assert.equal((await f.draft(f.buyer)).status, 200);
  assert.equal(f.charges.length, 1);
  assert.equal(f.keys.length, 1);
});

test("a fully consumed plan has zero credit and a new paid month requires no discount", async t => {
  const f = await immediateUpgrade(t, { spent:40000000, subtotal:20000, tax:2000 });
  const q = await f.offer();
  assert.deepEqual([q.credit,q.amount,q.total],[0,20000,22000]);
  assert.equal(f.discounts.length,0);
  assert.equal((await f.confirm(q)).status,200);
  assert.deepEqual(f.charges[0].body.discount_codes,[]);
  await f.webhook(f.activated());
  const a = await f.account();
  assert.equal(a.period.allowance,160000000);
  assert.equal(a.payments[0].breakdown.credit,0);
});

test("a recurring referral changes only internal accounting, never the quote or ability to upgrade", async t => {
  const f = await immediateUpgrade(t, { spent:20000000, subtotal:17500, tax:1750, referred:true });
  const { s } = f;
  const q = await f.offer();
  assert.deepEqual([q.credit,q.amount,q.tax,q.total],[2500,17500,1750,19250]);
  assert.equal((await f.confirm(q)).status,200);
  await f.webhook(f.activated());
  const a = await f.account();
  assert.equal(a.period.plan,"max");
  assert.equal(a.payments[0].amount,17500);
  const estimate=JSON.parse(s.get("SELECT detail FROM ai_history WHERE action='upgrade_cost_estimate' AND subject=?",a.period.id).detail);
  assert.equal(estimate.referral,1750);
  assert.ok(estimate.contribution<0);
  assert.doesNotMatch(JSON.stringify([q,a.payments]),/commission|contribution|referral/);
});

test("a paid upgrade remains usable when the customer stops renewal before the payment notification arrives", async t => {
  const f = await immediateUpgrade(t);
  f.behavior.delayed = true;
  const q = await f.offer();
  assert.equal((await f.confirm(q)).status, 200);
  f.settle();
  f.subscription.cancel_at_next_billing_date = true;
  await f.webhook(f.activated());
  await f.webhook(f.delivery("subscription.updated", f.subscription));
  await f.webhook(f.activated());
  const a = await f.account();
  assert.equal(a.upgradePending, false);
  assert.equal(a.period.plan, f.target.id);
  assert.equal(a.period.end, f.end);
  assert.equal(a.state, "active");
  assert.equal(a.renew, 0);
  assert.equal(a.scheduledAction, "cancel");
  assert.equal((await f.draft(f.buyer)).status, 200);
  assert.equal(f.s.get("SELECT count(*) n FROM grants").n, 2);
  assert.equal(f.charges.length, 1);
});

test("a paid scheduled downgrade may still carry the previous successful upgrade metadata", async t => {
  const f = await immediateUpgrade(t);
  const q = await f.offer();
  assert.equal((await f.confirm(q)).status, 200);
  await f.webhook(f.activated());
  const upgraded = await f.account();
  assert.equal(upgraded.period.plan, f.target.id);
  const lower = commercialPlans[1];
  assert.equal((await f.manage(f.selection(lower, upgraded), f.buyer)).status, 200);
  assert.equal((await f.account()).nextPlan, lower.id);
  t.mock.timers.setTime(f.end + 1000);
  renewal(f, lower);
  f.payment.discount_id = null;
  f.payment.discounts = [];
  assert.equal(f.payment.metadata.upgrade, q.request);
  await f.webhook(f.success());
  await f.webhook(f.success());
  const a = await f.profile(await f.login(customer.email));
  assert.equal(a.period?.plan, lower.id);
  assert.equal(a.period.start, f.end);
  assert.equal(a.period.allowance, lower.allowance);
  assert.equal(a.nextPlan, null);
  assert.deepEqual(a.payments.map(row => row.amount), [lower.amount, q.amount, 5000]);
  assert.equal(f.s.get("SELECT count(*) n FROM ai_paid_upgrades").n, 1);
  assert.equal(f.charges.length, 1);
});

test("a verified original-plan renewal restores access after an upgrade timeout with no matching payment", async t => {
  const f = await immediateUpgrade(t);
  f.behavior.delayed = true;
  f.behavior.timeout = true;
  const q = await f.offer();
  assert.equal((await f.confirm(q)).status, 200);
  assert.equal((await f.account()).upgradePending, true);
  assert.deepEqual(await (await f.status()).json(), { pending: true });
  t.mock.timers.setTime(f.original.period.end + 1000);
  const pro = commercialPlans[2];
  renewal(f, pro, "renewal");
  await f.webhook(f.success());
  await f.webhook(f.success());
  const user = await f.login(customer.email);
  const a = await f.profile(user);
  assert.equal(a.period?.plan, pro.id);
  assert.equal(a.period.start, f.original.period.end);
  assert.equal(a.period.allowance, pro.allowance);
  assert.equal(a.upgradePending, false);
  assert.equal((await f.draft(user)).status, 200);
  assert.equal(f.s.get("SELECT count(*) n FROM ai_paid_upgrades").n, 0);
  assert.equal(f.s.get("SELECT count(*) n FROM grants").n, 2);
  assert.equal(f.charges.length, 1);
});

test("only a committed original-plan renewal returns a superseded promotion slot", async t => {
  const f = await immediateUpgrade(t, { spent: 20000000, subtotal: 15750, tax: 1575 });
  f.s.promotions.publishFromAdmin("admin", 1, [campaign({ maxUses: 1, end: f.original.period.end + 86400000 })]);
  f.behavior.delayed = true;
  f.behavior.timeout = true;
  const code = f.s.promotions.read().campaigns[0].code;
  const q = await (await f.quote({ promo: code.toLowerCase() })).json();
  assert.equal((await f.confirm(q)).status, 200);
  assert.deepEqual(await (await f.status()).json(), { pending: true });
  assert.equal(f.s.promotions.available("other").upgrade, false);
  t.mock.timers.setTime(f.original.period.end + 1000);
  renewal(f, commercialPlans[2], "renewal");
  f.s.db.exec("CREATE TRIGGER deny_renewal BEFORE INSERT ON grants BEGIN SELECT RAISE(ABORT,'unavailable'); END");
  await f.webhook(f.success());
  assert.equal(f.s.promotions.available("other").upgrade, false);
  assert.equal(f.s.get("SELECT state FROM hosted_upgrades WHERE request=?", q.request).state, "pending");
  f.s.db.exec("DROP TRIGGER deny_renewal");
  await f.webhook(f.success());
  await f.webhook(f.success());
  assert.equal(f.s.get("SELECT state FROM hosted_upgrades WHERE request=?", q.request).state, "rejected");
  assert.equal(f.s.active("buyer").plan, "pro");
  assert.equal(f.s.promotions.available("other").upgrade, true);
  assert.equal(f.s.promotions.available("buyer").upgrade, true);
  assert.equal(f.s.get("SELECT count(*) n FROM ai_paid_upgrades").n, 0);
  assert.equal(f.charges.length, 1);
});

test("a declined upgrade preserves the original paid period when renewal was stopped in the portal", async t => {
  const f = await immediateUpgrade(t);
  f.behavior.delayed = true;
  const q = await f.offer();
  assert.equal((await f.confirm(q)).status, 200);
  const original = structuredClone(f.subscription);
  f.settle();
  f.payment.status = "failed";
  Object.assign(f.subscription, original, { cancel_at_next_billing_date: true });
  const response = await f.status();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { pending: false });
  const a = await f.account();
  assert.equal(a.upgradePending, false);
  assert.equal(a.period.id, f.original.period.id);
  assert.equal(a.period.end, f.original.period.end);
  assert.equal(a.renew, 0);
  assert.equal(a.scheduledAction, "cancel");
  assert.equal((await f.draft(f.buyer)).status, 200);
  assert.equal(f.keys.length, 1);
  assert.equal(f.charges.length, 1);
});

test("a failed upgrade preview still counts toward the ten discount attempts per minute", async t => {
  const f = await immediateUpgrade(t, { spent: 20000000, subtotal: 17500, tax: 1750 });
  f.behavior.summary = { total_amount: 1 };
  for (let i = 0; i < 10; i++)
    assert.equal((await (await f.quote()).json()).error, "upgrade_review");
  delete f.behavior.summary;
  const blocked = await f.quote();
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error, "checkout_in_review");
  assert.equal(f.discounts.length, 10);
  assert.equal(f.bindings.length, 10);
  assert.equal(f.previews.length, 10);
  t.mock.timers.setTime(Date.now() + 60001);
  const fresh = await f.offer();
  for (let i = 0; i < 11; i++) assert.deepEqual(await f.offer(), fresh);
  assert.equal(f.discounts.length, 11);
  assert.equal(f.previews.length, 11);
  assert.equal(f.charges.length, 0);
});

const campaign = (overrides = {}) => ({
  code: "SAVE10", active: true, start: Date.now() - 60000, end: Date.now() + 86400000,
  plans: ["pro", "max"], actions: ["checkout", "upgrade"], bps: 1000, maxUses: 10, perBuyer: 1,
  allowReferral: true, funded: false, ...overrides,
});

async function discountedOrder(t, options) {
  const f = await setup(t, commercialPlans[2]);
  const admin = await f.login("admin@example.org");
  const publish = (campaigns, subject = 1) => f.post("/admin", admin, { action: "promotions", subject, campaigns, confirm: "promotions:" + subject });
  const result = await publish([campaign(options)]);
  assert.equal(result.status, 200);
  const published = (await result.json()).promotions;
  assert.equal(published.revision, 2);
  const code = published.campaigns[0].code;
  assert.match(code, /^SAVE10-[A-F0-9]{20}$/);
  const discounts = [];
  f.behavior.immediate = (url, init) => {
    if (url.pathname !== "/discounts") return;
    const body = JSON.parse(init.body);
    discounts.push(body);
    return Response.json({ ...body, business_id: businessId, discount_id: "dis_private", code: "PRIVATE10" });
  };
  const selection = { revision: 1, plan: "pro", amount: 5000, promo: code.toLowerCase() };
  const preview = () => f.post("/promotion-quote", f.buyer, selection);
  const order = (options = {}) => f.post("/checkout", f.buyer, { ...selection,
    promoAmount: 500, allowancePercent: 90, ...options });
  return { ...f, publish, admin, order, preview, discounts, code };
}

test("Dodo checkout, grant, admin dashboard, commissions and receipt agree on the net subtotal", async t => {
  const f = await discountedOrder(t);
  const { s, buyer, post, profile, payment, admin } = f;
  s.ledger.issue("affiliate");
  s.referrals.publish("operator", 1, { ...s.referrals.policy(), eligiblePlans: ["pro"] });
  s.referrals.attribute("buyer", s.referrals.code("affiliate"), 2);
  assert.equal((await post("/admin", buyer, { action: "promotions", subject: 2, campaigns: [] })).status, 403);
  const before = await profile(buyer);
  assert.deepEqual(before.marketing, { checkout: true, upgrade: true });
  assert.doesNotMatch(JSON.stringify(before), /SAVE10|funded|allowReferral/);
  assert.deepEqual(await (await f.preview()).json(), { list: 5000, promoAmount: 500, amount: 4500,
    promoCode: f.code, allowancePercent: 90 });
  assert.equal((await f.order({ promoAmount: 501 })).status, 409);
  assert.equal((await f.order({ allowancePercent: 100 })).status, 409);
  assert.equal(f.discounts.length, 0);
  assert.equal((await f.order()).status, 200);
  assert.equal((await f.order({ promo: "OTHER" })).status, 409);
  assert.equal((await f.checkout()).status, 200);
  assert.deepEqual(f.checkouts[0].discount_codes, ["PRIVATE10"]);
  assert.equal(f.checkouts[0].feature_flags.allow_discount_code, false);
  assert.equal(f.discounts.length, 1);
  assert.equal(f.discounts[0].amount, 500);
  assert.equal(f.discounts[0].subscription_cycles, 1);
  assert.equal(f.discounts[0].usage_limit, 1);
  assert.deepEqual(f.discounts[0].restricted_to, [products.pro]);
  Object.assign(payment, { total_amount: 4950, tax: 450, discount_id: "dis_private" });
  await f.webhook(f.success());
  await f.webhook(f.success());
  const a = await profile(buyer);
  assert.equal(a.payments.length, 1);
  const receipt = a.payments[0];
  assert.deepEqual([receipt.amount, receipt.tax, receipt.breakdown],
    [4500, 450, { list: 5000, credit: 0, promoCode: f.code, promoAmount: 500 }]);
  assert.equal(s.current("buyer").credits, 36000000);
  assert.equal(s.get("SELECT amount FROM ai_commissions").amount, 450);
  const { totals } = await (await post("/admin", admin)).json();
  assert.deepEqual([totals.gross, totals.referral], [4500, 450]);
  assert.equal(s.get("SELECT discountCode FROM hosted_checkout_discounts").discountCode, null);
  assert.doesNotMatch(JSON.stringify(a), /PRIVATE10|dis_private/);
});

test("Dodo rejects an unapproved change of the first period allowance and never attaches the wrong discount", async t => {
  const f = await discountedOrder(t);
  assert.equal((await f.preview()).status, 200);
  assert.equal((await f.publish([campaign({ code: f.code, funded: true })], 2)).status, 200);
  assert.equal((await f.order()).status, 409);
  assert.equal(f.s.get("SELECT count(*) n FROM ai_promo_uses").n, 0);
  assert.equal((await f.order({ allowancePercent: 100 })).status, 200);
  Object.assign(f.payment, { total_amount: 4500, discount_id: "dis_wrong" });
  await f.webhook(f.success());
  assert.equal(f.s.get("SELECT count(*) n FROM grants").n, 0);
  assert.equal(f.s.get("SELECT payment FROM ai_promo_uses").payment, null);
  f.s.run("UPDATE hosted_events SET attempts=15,nextAt=0 WHERE state='queued'");
  await f.billing.drain();
  assert.equal(f.s.get("SELECT state FROM hosted_events WHERE kind='payment'").state, "review");
  assert.equal(f.s.get("SELECT count(*) n FROM grants").n, 0);
});

test("Dodo upgrade deducts previous service first, applies one campaign and pays commission only on cash", async t => {
  const f = await immediateUpgrade(t, { spent: 20000000, subtotal: 15750, tax: 1575, referred: true });
  f.s.promotions.publishFromAdmin("admin", 1, [campaign()]);
  const code = f.s.promotions.read().campaigns[0].code;
  const q = await (await f.quote({ promo: code.toLowerCase() })).json();
  assert.deepEqual([q.list, q.credit, q.promoAmount, q.amount, q.tax, q.total, q.allowancePercent],
    [20000, 2500, 1750, 15750, 1575, 17325, 91.25]);
  assert.equal(f.discounts[0].body.amount, 4250);
  assert.equal((await f.confirm(q)).status, 200);
  await f.webhook(f.activated());
  await f.webhook(f.activated());
  const a = await f.account();
  const paid = a.payments[0];
  assert.equal(paid.amount, 15750);
  assert.deepEqual([paid.breakdown.promoCode, paid.breakdown.credit, paid.breakdown.promoAmount],
    [code, 2500, 1750]);
  assert.equal(f.s.current("buyer").credits, 146000000);
  assert.equal(f.s.get("SELECT amount FROM ai_commissions WHERE payment='dodo:pay_upgrade'").amount, 1575);
});

test("live Dodo referral attribution needs both merchant opt-in and a published policy", async t => {
  const s = periods(new Ledger(":memory:"), "live", { commercial: true });
  t.after(() => s.db.close());
  const dodo = provider(commercialPlans[0]);
  const origin = "https://billing.example.org";
  const config = {
    environment: "live", billingProvider: "dodo", origin, accounts: "https://accounts.example.org", admin: "admin",
    liveAccess: "listed", owners: ["affiliate", "buyer"], dodo: { businessId, products },
  };
  const env = {
    AI_BILLING_ENVIRONMENT: "live", STARTUPBOT_DODO_LIVE_BUSINESS: businessId, STARTUPBOT_LIVE_ORIGIN: origin,
    DODO_LIVE_API_KEY: "dodo_live_example.fixture", DODO_LIVE_WEBHOOK_SECRET: randomBytes(32).toString("base64"),
  };
  const workspace = randomUUID();
  const ai = inference(s, {
    environment: "live", workspace, guardrail: randomUUID(), management: "fixture", master: randomBytes(32),
    liveFunding: { workspace, ceilingMicros: 100000000, reserveMicros: 1000000 },
  }, async () => { throw Error("offline"); });
  s.funding = ai.fundingGuard;
  const client = {
    verifyOTP: async email => ({ accountToken: email }),
    me: async email => ({ id: email.split("@")[0], email }),
  };
  async function start(referrals) {
    const { server } = await liveAccountServer(s, { ...config, dodo: { ...config.dodo, referrals } },
      env, ai, { client, http: dodo.http });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    return async id => {
      let cookie = "", view;
      const post = (path, data = {}) => fetch("http://127.0.0.1:" + server.address().port + path, {
        method: "POST", headers: { origin, cookie, "Content-Type": "application/json" }, body: JSON.stringify({ view, ...data }),
      });
      const reply = await post("/login", { email: id + "@example.org", otp: "00000000" });
      cookie = reply.headers.get("set-cookie").split(";")[0];
      const profile = async () => (await post("/account")).json();
      const a = await profile();
      assert.ok(a.view, a.error);
      view = a.view;
      return { profile, post };
    };
  }
  const login = await start(true);
  const affiliate = await login("affiliate");
  assert.equal((await affiliate.profile()).code, undefined);
  const admin = await login("admin");
  const terms = { ...s.referrals.policy(), eligiblePlans: commercialPlans.map(p => p.id) };
  const result = await admin.post("/admin", { action: "policy", subject: 1, confirm: "policy:1", terms });
  assert.equal(result.status, 200, await result.text());
  const { code } = await affiliate.profile();
  assert.ok(code);
  const off = await start(false);
  const closed = await off("buyer");
  assert.equal((await closed.profile()).code, undefined);
  assert.equal((await closed.post("/referral", { code, version: 2 })).status, 403);
  const buyer = await login("buyer");
  const unavailable = await buyer.post("/checkout", { plan: commercialPlans[0].id });
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).error, "identity_unavailable");
  assert.equal(s.get("SELECT count(*) n FROM orders WHERE owner='buyer'").n, 0);
  assert.equal((await buyer.post("/referral", { code, version: 2 })).status, 200);
  assert.equal((await buyer.profile()).attributed, true);
  assert.equal((await buyer.post("/admin", { action: "commissionQueue", state: "pending" })).status, 403);
  assert.equal(s.get("SELECT count(*) n FROM ai_payouts").n, 0);
});

test("the worker only returns abandoned campaign slots after confirmed unpaid checkout expiry", async t => {
  const f = await discountedOrder(t);
  assert.equal((await f.order()).status, 200);
  const order = f.s.contract("buyer").orderId;
  const recheck = async () => {
    f.s.run("UPDATE hosted_events SET nextAt=0 WHERE kind='promotion'");
    await f.billing.drain();
  };
  await recheck();
  assert.ok(f.s.promotions.get(order));
  Object.assign(f.checkoutStatus, { created_at: new Date(Date.now() - 26 * 3600000).toISOString(),
    payment_status: "processing", payment_id: f.payment.payment_id });
  await recheck();
  assert.ok(f.s.promotions.get(order));
  f.checkoutStatus.payment_status = "failed";
  await recheck();
  assert.equal(f.s.promotions.get(order), undefined);
  assert.equal(f.s.contract("buyer"), undefined);
  assert.equal(f.s.get("SELECT discountCode FROM hosted_checkout_discounts").discountCode, null);
  assert.equal(f.s.get("SELECT state FROM hosted_events WHERE kind='promotion'").state, "processed");
  assert.equal(f.s.promotions.available("buyer").checkout, true);
});

test("downloaded invoices require a current session, an owned grant and matching Dodo identities", async t => {
  const { post, profile, buyer, other, behavior, payment, checkout, success, webhook } = await setup(t);
  const pdf = "%PDF-1.7\nreceipt\n%%EOF\n";
  let reads = 0;
  behavior.immediate = url => {
    if (url.pathname !== "/invoices/payments/pay_fixture") return;
    reads++;
    return new Response(pdf, { headers: { "Content-Type": "application/pdf" } });
  };
  await checkout();
  await webhook(success());
  const [row] = (await profile(buyer)).payments;
  assert.ok(row.invoiceView);
  assert.doesNotMatch(JSON.stringify(row), /pay_fixture|paymentRef|cus_fixture/);
  const request = { invoiceView: row.invoiceView };
  assert.equal((await post("/invoice", {}, request)).status, 401);
  assert.equal((await post("/invoice", other, request)).status, 404);
  assert.equal((await post("/invoice", buyer, { invoiceView: "dodo:pay_fixture" })).status, 404);
  const original = { ...payment };
  for (const patch of [{ customer: { customer_id: "cus_wrong" } }, { metadata: { order: "another" } },
    { subscription_id: "sub_other" }, { status: "processing" }, { business_id: "bus_other" }]) {
    Object.assign(payment, patch);
    assert.equal((await post("/invoice", buyer, request)).ok, false);
    Object.assign(payment, original);
  }
  assert.equal(reads, 0);
  const response = await post("/invoice", buyer, request);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.match(response.headers.get("content-disposition"), /^attachment;/);
  assert.equal(await response.text(), pdf);
  assert.equal(reads, 1);
});

test("invoice capacity is bounded across accounts and recovers after a failed transfer", async () => {
  const download = invoiceDownloads();
  const gate = Promise.withResolvers();
  const active = ["a", "b", "c", "d"].map(owner => download(owner, () => gate.promise));
  try {
    await assert.rejects(download("e", () => assert.fail("no free slot")), { status: 429 });
  } finally {
    gate.resolve();
    await Promise.all(active);
  }
  await assert.rejects(download("e", async () => { throw new Error("unavailable"); }), /unavailable/);
  await download("e", async () => {});
});

test("only one invoice transfer per buyer reaches Dodo and the next download can proceed", async t => {
  const { buyer, post, profile, checkout, success, webhook, behavior } = await setup(t);
  await checkout();
  await webhook(success());
  const { invoiceView } = (await profile(buyer)).payments[0];
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let reads = 0;
  behavior.immediate = url => {
    if (url.pathname === "/payments/pay_fixture") reads++;
    if (url.pathname !== "/invoices/payments/pay_fixture") return;
    started.resolve();
    return release.promise.then(() =>
      new Response("%PDF-1.7\nreceipt\n%%EOF", { headers: { "Content-Type": "application/pdf" } }));
  };
  const first = post("/invoice", buyer, { invoiceView });
  try {
    await Promise.race([started.promise, first.then(() => assert.fail("invoice not started"))]);
    const busy = await post("/invoice", buyer, { invoiceView });
    assert.equal(busy.status, 429);
    assert.deepEqual(await busy.json(), { error: "invoice_busy" });
    assert.equal(reads, 1);
  } finally {
    release.resolve();
  }
  assert.equal((await first).status, 200);
  assert.equal((await post("/invoice", buyer, { invoiceView })).status, 200);
  assert.equal(reads, 2);
});

test("a signed-out session cannot receive a PDF requested before logout", async t => {
  const { buyer, post, profile, checkout, success, webhook, behavior } = await setup(t);
  await checkout();
  await webhook(success());
  const { invoiceView } = (await profile(buyer)).payments[0];
  const started = Promise.withResolvers();
  const download = Promise.withResolvers();
  behavior.immediate = url => {
    if (url.pathname === "/invoices/payments/pay_fixture") {
      started.resolve();
      return download.promise;
    }
  };
  const request = post("/invoice", buyer, { invoiceView });
  await Promise.race([started.promise, request.then(() => assert.fail("did not start invoice download"))]);
  const logout = await post("/logout", buyer);
  download.resolve(new Response("%PDF-1.7\nprivate\n%%EOF", { headers: { "Content-Type": "application/pdf" } }));
  assert.equal(logout.status, 200);
  const response = await request;
  assert.equal(response.status, 401);
  assert.doesNotMatch(await response.text(), /private|%PDF/);
});

test("a paused subscription can resume while an uncertain cancellation is being reconciled", async t => {
  const f = await subscribed(t);
  f.behavior.status = 503;
  const cancel = a => f.selection(commercialPlans[0], a, "cancel");
  assert.equal((await (await f.manage(cancel(f.original))).json()).error, "cancellation_pending");
  f.subscription.status = "paused";
  f.s.run("UPDATE hosted_events SET nextAt=0 WHERE kind='subscription'");
  await f.billing.drain();
  assert.equal(f.s.contract("buyer").state, "paused");
  const state = () => f.s.get("SELECT state FROM hosted_events WHERE id LIKE 'cancel:%'").state;
  assert.equal(state(), "queued");
  f.subscription.status = "active";
  await f.webhook(f.delivery("subscription.updated", f.subscription));
  const resumed = await f.account();
  assert.equal(resumed.cancellationPending, true);
  assert.equal(resumed.period.id, f.original.period.id);
  assert.equal(resumed.renew, 1);
  assert.equal(f.changes.length, 1);
  delete f.behavior.status;
  assert.equal((await f.manage(cancel(resumed))).status, 200);
  assert.equal(state(), "processed");
  assert.equal((await f.account()).renew, 0);
});

test("a shorter paid month than quoted stays in review even if both provider records agree", async t => {
  const f = await immediateUpgrade(t);
  f.behavior.delayed = true;
  assert.equal((await f.confirm(await f.offer())).status, 200);
  f.settle();
  f.payment.service_periods[0].ends_at = f.subscription.next_billing_date = new Date(f.start + 28 * 86400000).toISOString();
  await f.webhook(f.activated());
  assert.equal((await f.account()).upgradePending, true);
  assert.equal(f.s.active("buyer").id, f.original.period.id);
  assert.equal(f.keys.length, 1);
});

test("a failed discount request releases its unused slot after expiry without replaying an expired coupon", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await discountedOrder(t, { end: Date.now() + 72 * 3600000 });
  const normal = f.behavior.immediate;
  f.behavior.immediate = url => url.pathname === "/discounts" ? new Response(null, { status: 503 }) : undefined;
  assert.equal((await f.order()).ok, false);
  const id = f.s.contract("buyer").orderId;
  assert.ok(f.s.promotions.get(id));
  f.behavior.immediate = normal;
  t.mock.timers.setTime(Date.now() + 48 * 3600000);
  await f.billing.drain();
  assert.equal(f.s.contract("buyer"), undefined);
  assert.equal(f.s.promotions.get(id), undefined);
  assert.equal(f.checkouts.length, 0);
  const buyer = await f.login(customer.email);
  await f.ai.funding();
  const { checkoutGeneration } = await f.profile(buyer);
  const retry = await f.post("/checkout", buyer, { checkoutGeneration, revision: 1, plan: "pro", amount: 5000, promo: f.code,
    promoAmount: 500, allowancePercent: 90 });
  assert.equal(retry.status, 200, await retry.text());
  assert.ok(Date.parse(f.discounts[0].expires_at) > Date.now());
});

test("a lost checkout response cannot release a campaign reservation by age alone", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await discountedOrder(t);
  f.failures.push(503);
  assert.equal((await f.order()).ok, false);
  const id = f.s.contract("buyer").orderId;
  assert.equal(f.checkouts.length, 1);
  t.mock.timers.setTime(Date.now() + 48 * 3600000);
  await f.billing.drain();
  assert.ok(f.s.promotions.get(id));
  assert.equal(f.s.contract("buyer").orderId, id);
});

test("logout after the processor issued a session keeps readback available without returning its URL", async t => {
  const f = await discountedOrder(t);
  let checks = 0;
  await assert.rejects(f.billing.checkout("buyer", customer.email, "pro", async () => {
    if (++checks === 2) throw new Error("signed_out");
  }, 1, { promo: f.code, promoAmount: 500, allowancePercent: 90 }), /signed_out/);
  const c = f.s.contract("buyer");
  assert.equal(c.session, "dodo:" + session);
  assert.equal(f.checkouts.length, 1);
  f.checkoutStatus.created_at = new Date(Date.now() - 26 * 3600000).toISOString();
  f.s.run("UPDATE hosted_events SET nextAt=0 WHERE kind='promotion'");
  await f.billing.drain();
  assert.equal(f.s.contract("buyer"), undefined);
  assert.equal(f.s.promotions.get(c.orderId), undefined);
});

test("a configured loopback proxy gives different customer addresses independent promotion limits", async t => {
  const f = await setup(t, commercialPlans[2], false, "127.0.0.1");
  f.s.promotions.publishFromAdmin("admin", 1, [campaign()]);
  const promo = f.s.promotions.read().campaigns[0].code;
  const quote = headers => f.post("/promotion-quote", f.buyer, { plan: "pro", revision: 1, amount: 5000, promo }, headers);
  for (let i = 0; i < 120; i++) f.s.promotions.attempt("prior" + i, "[::ffff:c000:201]");
  assert.equal((await quote({ "X-Real-IP": "192.0.2.1" })).status, 429);
  assert.equal((await quote({ "X-Real-IP": "::ffff:192.0.2.1" })).status, 429);
  assert.equal((await quote({ "X-Real-IP": "::ffff:c000:201" })).status, 429);
  assert.equal((await quote({ "X-Real-IP": "192.0.2.2" })).status, 200);
  assert.equal((await quote({ "X-Real-IP": "2001:db8::2" })).status, 200);
  assert.equal((await quote({ "X-Forwarded-For": "192.0.2.2" })).status, 503);
  assert.equal((await quote({ "X-Real-IP": "192.0.2.1, 192.0.2.2" })).status, 503);
  assert.equal((await quote({ "X-Real-IP": "192.0.2.300" })).status, 503);
});

test("promotion checks share an account limit across sessions, quotes and checkout", async t => {
  const f = await discountedOrder(t);
  const session = await f.login(customer.email);
  const selection = { revision: 1, plan: "pro", amount: 5000, promo: "SAVE10" };
  assert.equal((await f.preview()).status, 200);
  const attempts = await Promise.all(Array.from({ length: 12 }, () => f.post("/promotion-quote", session, selection)));
  assert.equal(attempts.filter(r => r.status === 409).length, 11);
  assert.equal(attempts.filter(r => r.status === 429).length, 1);
  assert.equal((await f.preview()).status, 429);
  assert.equal((await f.order()).status, 429);
  assert.equal(f.discounts.length, 0);
  assert.equal((await f.checkout()).status, 200);
});

test("upgrade code checks are limited before quoting and full-price previews still work", async t => {
  const f = await immediateUpgrade(t);
  for (let i = 0; i < 12; i++) assert.equal((await f.quote({ promo: "invalid" })).status, 409);
  assert.equal((await f.quote({ promo: "invalid" })).status, 429);
  assert.equal(f.discounts.length, 0);
  assert.equal((await f.quote()).status, 200);
});

test("shared checkout status reads still check each session independently", async t => {
  const f = await setup(t);
  assert.equal((await f.checkout()).status, 200);
  let lookups = 0;
  f.behavior.immediate = url => {
    if (url.pathname === "/checkouts/" + session) lookups++;
  };
  const c = f.s.contract("buyer");
  const check = auth => f.billing.checkPending(c, auth);
  const valid = async () => {};
  await Promise.all([check(valid), check(valid),
    assert.rejects(check(async () => { throw new Error("signed_out"); }), /signed_out/)]);
  assert.equal(lookups, 1);
  await check(valid);
  assert.equal(lookups, 2);
  assert.equal(f.checkouts.length, 1);
});

test('upgrade recovery paginates past 25 unrelated receipts and rejects a repeated page', async () => {
  const { dodoUpgradeApi } = await import('./dodo-upgrades.mjs');
  const items = Array.from({length:25},(_,i)=>({payment_id:'pay_'+i,subscription_id:'sub_history'}));
  const api = dodoUpgradeApi(async path=>path.endsWith('&page_number=1') ?
    {items:[{payment_id:'pay_match',subscription_id:'sub_history',charge_type:'plan_change',metadata:{upgrade:'up'}}]} : {items});
  assert.deepEqual(await api.upgradePayments('sub_history','up'),['pay_match']);
  await assert.rejects(dodoUpgradeApi(async()=>({items})).upgradePayments('sub_history','up'),/upgrade_review/);
});
