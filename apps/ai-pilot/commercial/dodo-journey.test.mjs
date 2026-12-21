import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { Ledger } from "../ledger.mjs";
import { accountServer } from "./account.mjs";
import { commercialPlans } from "./catalog.mjs";
import { createDodoApi } from "./dodo-api.mjs";
import { dodoBilling } from "./dodo.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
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
      if (path === "/subscriptions/" + subscription.subscription_id) return Response.json(subscription);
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
  return { api, failures, checkoutStatus, payment, subscription, checkouts, delivery, priceOverride };
}

async function setup(t, plan = commercialPlans[0]) {
  const s = periods(new Ledger(":memory:"), "sandbox", { commercial: true });
  const { ai, keys, calls, config } = inferenceFixture(s);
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
  return { ...dodo, post, billing, ai, url, s, keys, calls, buyer, other, profile, checkout, draft, success, webhook };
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
