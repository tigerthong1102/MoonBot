import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { accountServer } from "./account.mjs";
import { fixture, id, config } from "./paddle-fixture.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";

async function customer(t) {
  const f = fixture();
  const { s, b } = f;
  const { ai } = inferenceFixture(s);
  const server = accountServer(s, { origin: config.origin, owners: ["buyer"], admin: "admin" }, b, ai, {
    verifyOTP: async (email) => ({ accountToken: email }),
    me: async (email) => ({ id: "buyer", email }),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    s.db.close();
  });
  let cookie = "",
    view;
  const post = (path, body = {}) =>
    fetch("http://127.0.0.1:" + server.address().port + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", origin: config.origin, cookie },
      body: JSON.stringify({ view, ...body }),
    });
  const login = await post("/login", { email: "buyer@example.org" });
  cookie = login.headers.get("set-cookie").split(";")[0];
  async function read() {
    const result = await post("/account");
    assert.equal(result.status, 200);
    const profile = await result.json();
    view = profile.view;
    return profile;
  }
  await read();
  return { ...f, post, read };
}

test("verified plan switches keep each period's contract price, tax and refund separate after repricing", async (t) => {
  const { t: txn, b, checkout, read, post } = await customer(t);
  const start = Date.now() - 31 * 86400000;
  const at = (n) => new Date(start + n * 30 * 86400000).toISOString();
  txn.billing_period = { starts_at: at(0), ends_at: at(1) };
  await checkout();
  await b.reconcile(txn.id);
  const price = txn.items[0].price;
  const rate = { plan: "super", amount: 11900, price: id("pri", 88), allowance: 80000000 };
  Object.assign(price, { id: rate.price, product_id: config.super.product });
  price.unit_price.amount = "11900";
  await b.reprice("admin", 1, rate, async () => {});
  const old = await read();
  assert.equal(old.plans[1].amount, 9900);
  price.id = config.super.price;
  price.unit_price.amount = "9900";
  const change = {
    action: "change",
    plan: "super",
    revision: old.revision,
    amount: 9900,
    subscriptionView: old.subscriptionView,
  };
  assert.equal((await post("/manage", change)).status, 200);
  assert.equal((await read()).nextPlan, "super");
  Object.assign(txn, {
    id: id("txn", 2),
    origin: "subscription_recurring",
    invoice_number: "INV-B",
    billing_period: { starts_at: at(1), ends_at: at(2) },
  });
  Object.assign(txn.details.totals, { subtotal: "9900", tax: "990", total: "10890", grand_total: "10890" });
  await b.reconcile(txn.id);
  const totals = (n) => ({
    subtotal: String(n),
    tax: String(n / 10),
    total: String((n * 11) / 10),
    currency_code: "USD",
  });
  txn.adjustments = [
    {
      id: id("adj"),
      transaction_id: txn.id,
      subscription_id: txn.subscription_id,
      customer_id: txn.customer_id,
      currency_code: "USD",
      updated_at: new Date().toISOString(),
      status: "approved",
      action: "refund",
      totals: totals(1900),
    },
  ];
  txn.details.adjusted_totals = totals(8000);
  await b.reconcile(txn.id);
  const { payments, period, nextPlan } = await read();
  assert.deepEqual(
    payments.map((p) => [p.plan, p.amount, p.tax, p.subtotal]),
    [
      ["super", 9900, 990, 8000],
      ["plus", 1900, 0, null],
    ],
  );
  assert.equal(payments[0].name, "StartupBot Super");
  assert.equal(payments[0].invoice, "INV-B");
  assert.equal(payments[0].retainedTax, 800);
  assert.equal(period.allowance, 70000000);
  assert.equal(nextPlan, null);
});

test("stale and mismatched confirmations cannot replace the price or cancel a later subscription", async (t) => {
  const { t: txn, sub, checkout, b, read, post, s } = await customer(t);
  const day = 86400000;
  txn.billing_period = {
    starts_at: new Date(Date.now() - 32 * day).toISOString(),
    ends_at: new Date(Date.now() - 2 * day).toISOString(),
  };
  await checkout();
  await b.reconcile(txn.id);
  const original = await read();
  sub.status = "canceled";
  await b.refresh(s.contract("buyer"));
  txn.checkout.url = txn.checkout.url.replace(txn.id, id("txn", 2));
  txn.id = id("txn", 2);
  txn.subscription_id = id("sub", 2);
  txn.billing_period = {
    starts_at: new Date(Date.now() - day).toISOString(),
    ends_at: new Date(Date.now() + 29 * day).toISOString(),
  };
  await checkout();
  sub.id = txn.subscription_id;
  sub.status = "active";
  await b.reconcile(txn.id);
  const current = await read();
  const price = txn.items[0].price;
  Object.assign(price, { id: config.super.price, product_id: config.super.product });
  price.unit_price.amount = "9900";
  const change = { action: "change", revision: current.revision, plan: "super", amount: 9900 };
  for (const request of [
    { ...change, subscriptionView: original.subscriptionView },
    { ...change, subscriptionView: current.subscriptionView, amount: 11900 },
    { action: "cancel", subscriptionView: original.subscriptionView },
    { action: "cancel" },
  ]) {
    const result = await post("/manage", request);
    assert.equal(result.status, 409);
    assert.equal((await result.json()).error, "subscription_changed");
  }
  assert.equal(s.contract("buyer").nextPlan, null);
  assert.equal(
    (await post("/manage", { ...change, subscriptionView: current.subscriptionView })).status,
    200,
  );
  const scheduled = await read();
  sub.scheduled_change = { action: "cancel" };
  assert.equal(
    (await post("/manage", { action: "cancel", subscriptionView: scheduled.subscriptionView })).status,
    200,
  );
  const canceled = await read();
  assert.equal(canceled.renew, 0);
  assert.equal(canceled.nextPlan, null);
  assert.equal(canceled.period.id, current.period.id);
});

test("historical receipt keeps its original name after a new subscription starts at a different price", async (t) => {
  const { t: txn, sub, checkout, b, read, post, s } = await customer(t);
  const day = 86400000;
  txn.billing_period = {
    starts_at: new Date(Date.now() - 32 * day).toISOString(),
    ends_at: new Date(Date.now() - 2 * day).toISOString(),
  };
  await checkout();
  await b.reconcile(txn.id);
  const rate = { plan: "plus", amount: 2295, price: id("pri", 93), allowance: 12000000 };
  const price = txn.items[0].price;
  price.id = rate.price;
  price.unit_price.amount = String(rate.amount);
  await b.reprice("admin", 1, rate, async () => {});
  const next = s.catalog.read().plans;
  next[0].name = "Plus 2027";
  s.catalog.publish("admin", 2, next);
  sub.status = "canceled";
  await b.refresh(s.contract("buyer"));
  const ended = await read();
  assert.equal(ended.restart, true);
  assert.equal(ended.plans[0].amount, 2295);
  assert.equal(ended.payments[0].amount, 1900);
  txn.checkout.url = txn.checkout.url.replace(txn.id, id("txn", 3));
  txn.id = id("txn", 3);
  txn.subscription_id = id("sub", 3);
  txn.billing_period = {
    starts_at: new Date(Date.now() - day).toISOString(),
    ends_at: new Date(Date.now() + 29 * day).toISOString(),
  };
  Object.assign(txn.details.totals, { subtotal: "2295", total: "2295", grand_total: "2295" });
  assert.equal((await post("/checkout", { plan: "plus", revision: 3 })).status, 200);
  sub.id = txn.subscription_id;
  sub.status = "active";
  await b.reconcile(txn.id);
  const current = await read();
  assert.deepEqual(
    current.payments.map((p) => [p.name, p.amount]),
    [
      ["Plus 2027", 2295],
      ["StartupBot Plus", 1900],
    ],
  );
  assert.equal(current.period.allowance, rate.allowance);
});

test("a changed billing date during authorization requires fresh customer confirmation", async (t) => {
  const { t: txn, b, s, checkout, read, post } = await customer(t);
  await checkout();
  await b.reconcile(txn.id);
  const { subscriptionView } = await read();
  const manage = b.manage;
  b.manage = (...args) => {
    s.run("UPDATE ai_contracts SET nextAt=? WHERE owner=?", Date.now() + 86400000, "buyer");
    return manage(...args);
  };
  const result = await post("/manage", { action: "cancel", subscriptionView });
  assert.equal(result.status, 409);
  assert.equal((await result.json()).error, "subscription_changed");
});

test("discard only the selected unpaid checkout and prevent stale resume at new terms", async (t) => {
  const { t: txn, s, checkout, post, read } = await customer(t);
  Object.assign(txn, { subscription_id: null, status: "billed", origin: "api", payments: [] });
  await checkout();
  const old = await read();
  assert.ok(old.checkoutView);
  const selection = { checkoutView: old.checkoutView };
  assert.equal((await post("/cancel-checkout", {})).status, 409);
  assert.equal((await post("/cancel-checkout", { checkoutView: "other" })).status, 409);
  assert.equal((await post("/cancel-checkout", selection)).status, 409);
  txn.status = "canceled";
  assert.equal((await post("/cancel-checkout", selection)).status, 200);
  const updated = await read();
  assert.equal(updated.state, "none");
  assert.equal(updated.checkoutView, undefined);
  assert.equal(updated.paddlePending, undefined);
  assert.equal((await post("/checkout", { ...selection, plan: "plus", revision: updated.revision })).status, 409);
  assert.equal(s.contract("buyer"), undefined);
  assert.ok(updated.checkoutGeneration);
  const initial = { plan: "plus", revision: updated.revision };
  const fresh = { ...initial, checkoutGeneration: updated.checkoutGeneration };
  assert.equal((await post("/checkout", initial)).status, 409);
  assert.equal((await post("/checkout", { ...fresh, ...selection })).status, 409);
  assert.equal(s.contract("buyer"), undefined);
  txn.id = id("txn", 2);
  txn.status = "draft";
  txn.checkout.url = config.origin + "/?_ptxn=" + txn.id;
  for (let i = 0; i < 2; i++)
    assert.equal((await (await post("/checkout", fresh)).json()).url, txn.checkout.url);
  assert.equal((await post("/checkout", initial)).status, 409);
  assert.equal((await post("/cancel-checkout", selection)).status, 409);
  assert.equal(s.contract("buyer").session, txn.id);
  assert.equal(s.get("SELECT count(*) n FROM orders").n, 2);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 0);
});

test("a paid cancellation check disables stale checkout controls across account refreshes", async (t) => {
  const { t: txn, s, checkout, post, read } = await customer(t);
  await checkout();
  const selection = { checkoutView: (await read()).checkoutView };
  assert.ok(selection.checkoutView);
  assert.equal((await post("/cancel-checkout", selection)).status, 409);
  Object.assign(txn, { subscription_id: null, status: "canceled", origin: "api", payments: [] });
  assert.equal((await post("/cancel-checkout", selection)).status, 409);
  const pending = await read();
  assert.equal(pending.checkoutView, undefined);
  assert.equal(pending.paddlePending.canResume, false);
  assert.equal((await post("/checkout", { ...selection, plan: "plus" })).status, 409);
  assert.equal(s.contract("buyer").session, txn.id);
});
