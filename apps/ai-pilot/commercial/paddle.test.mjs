import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { Ledger } from "../ledger.mjs";
import { periods } from "./periods.mjs";
import { plans } from "./catalog.mjs";
import { billing, paddleApi } from "./paddle.mjs";

const id = (prefix, n = 1) => prefix + "_" + String(n).padStart(26, "0");
const config = { environment: "sandbox", origin: "https://billing.example.org", webhookSecret: "fixture" };
plans.forEach((p, i) => (config[p.id] = { price: id("pri", i), product: id("pro", i) }));
export function fixture(plan = plans[0]) {
  const s = periods(new Ledger(":memory:"), "sandbox");
  s.ledger.issue("buyer");
  s.run("UPDATE ai_controls SET paused=0");
  const p = config[plan.id];
  const price = {
    id: p.price,
    product_id: p.product,
    status: "active",
    billing_cycle: { frequency: 1, interval: "month" },
    unit_price: { amount: String(plan.amount), currency_code: "USD" },
    tax_mode: "external",
    quantity: { minimum: 1, maximum: 1 },
  };
  const start = Date.now() - 10000;
  const t = {
    id: id("txn"),
    customer_id: id("ctm"),
    status: "completed",
    subscription_id: id("sub"),
    currency_code: "USD",
    collection_mode: "automatic",
    checkout: { url: config.origin + "/?_ptxn=" + id("txn") },
    items: [{ price, quantity: 1 }],
    billing_period: {
      starts_at: new Date(start).toISOString(),
      ends_at: new Date(start + 30 * 86400000).toISOString(),
    },
    details: {
      totals: {
        subtotal: String(plan.amount),
        tax: "0",
        discount: "0",
        total: String(plan.amount),
        grand_total: String(plan.amount),
        balance: "0",
        credit: "0",
      },
    },
  };
  const sub = { id: id("sub"), customer_id: id("ctm"), status: "active", updated_at: new Date().toISOString() };
  const api = async (path, body) => {
    if (path === "/customers") return { id: id("ctm"), email: body.email };
    if (path === "/transactions") t.custom_data = body.custom_data;
    if (path.startsWith("/transactions")) return t;
    if (path.startsWith("/prices/")) return price;
    if (path.startsWith("/subscriptions/")) return sub;
    throw new Error("unexpected");
  };
  const b = billing(s, config, api);
  function event(type = "transaction.completed", n = 1) {
    const data = type.startsWith("adjustment.") ? { id: id("adj"), transaction_id: t.id } : { id: t.id };
    const raw = Buffer.from(
      JSON.stringify({ event_id: id("evt", n), event_type: type, occurred_at: new Date().toISOString(), data }),
    );
    const ts = Math.floor(Date.now() / 1000);
    const header =
      "ts=" +
      ts +
      ";h1=" +
      createHmac("sha256", config.webhookSecret)
        .update(ts + ":")
        .update(raw)
        .digest("hex");
    return [raw, header];
  }
  return {
    s,
    b,
    t,
    sub,
    event,
    checkout: () => b.checkout("buyer", "buyer@example.org", plan.id, async () => {}),
  };
}
for (const p of plans)
  test(p.name + " checkout, duplicate notification, adjustment", async () => {
    const { s, b, t, event, checkout } = fixture(p);
    assert.equal(await checkout(), t.checkout.url);
    assert.equal(s.current("buyer"), undefined);
    const args = event();
    assert.throws(() => b.accept(Buffer.from(" "), args[1]), /invalid_signature/);
    b.accept(...args);
    b.accept(...args);
    await b.drain();
    assert.equal(s.active("buyer").credits, p.allowance);
    assert.equal(s.get("SELECT count(*) n FROM ai_events").n, 1);
    b.accept(...event("adjustment.created", 2));
    assert.throws(() => s.active("buyer"));
  });
test("adjustment received before paid evidence survives", async () => {
  const { s, b, t, event, checkout } = fixture();
  await checkout();
  b.accept(...event("adjustment.created"));
  await b.reconcile(t.id);
  assert.equal(s.current("buyer").frozen, 1);
});
test("inconsistent totals get no grant and API environments cannot mix", async () => {
  const { s, b, t, checkout } = fixture();
  await checkout();
  t.details.totals.total = "1";
  await assert.rejects(b.reconcile(t.id), /payment_review/);
  assert.equal(s.current("buyer"), undefined);
  assert.throws(() => paddleApi("live", "pdl_sdbx_apikey_fixture"));
});
test("checkout can resume after reauthorization failure but never repeats uncertain dispatch", async () => {
  const { s, t } = fixture();
  let n = 0,
    transactions = 0;
  const b = billing(s, config, async (path) => {
    if (path === "/customers") return { id: t.customer_id, email: "buyer@example.org" };
    if (path.startsWith("/prices")) return t.items[0].price;
    transactions++;
    throw new Error("lost");
  });
  const attempt = () =>
    b.checkout("buyer", "buyer@example.org", "plus", async () => {
      if (++n === 2) throw new Error("revoked");
    });
  await assert.rejects(attempt(), /revoked/);
  await assert.rejects(attempt(), /lost/);
  await assert.rejects(attempt(), /checkout_in_review/);
  assert.equal(transactions, 1);
});
for (const failure of ["paddle_400", "timeout"])
  test("recover rejected change " + failure, async () => {
    const { s, t, checkout, b, sub } = fixture();
    await checkout();
    await b.reconcile(t.id);
    const adapter = billing(s, config, async (path, body, method) => {
      if (path.startsWith("/prices"))
        return {
          ...t.items[0].price,
          id: config.super.price,
          product_id: config.super.product,
          unit_price: { amount: "9900", currency_code: "USD" },
        };
      if (method === "PATCH") throw new Error(failure);
      return { ...sub, items: t.items };
    });
    await assert.rejects(
      adapter.manage("buyer", "change", "super", async () => {}),
      new RegExp(failure),
    );
    assert.equal(s.contract("buyer").nextPlan, null);
  });
test("portal validates the session before requesting a link", async () => {
  const { s, b, t, checkout } = fixture();
  await checkout();
  await b.reconcile(t.id);
  let calls = 0;
  const adapter = billing(s, config, async () => {
    calls++;
    throw new Error("unexpected");
  });
  await assert.rejects(
    adapter.manage("buyer", "portal", null, async () => {
      throw new Error("revoked");
    }),
    /revoked/,
  );
  assert.equal(calls, 0);
});
test("late original-price renewal retains the following plan change", async () => {
  const { s, b, t, checkout } = fixture();
  const start = Date.now() - 30 * 86400000 - 10000;
  t.billing_period = {
    starts_at: new Date(start).toISOString(),
    ends_at: new Date(start + 30 * 86400000).toISOString(),
  };
  await checkout();
  await b.reconcile(t.id);
  s.run("UPDATE ai_contracts SET nextPlan='super'");
  t.id = id("txn", 2);
  t.origin = "subscription_recurring";
  t.billing_period = {
    starts_at: t.billing_period.ends_at,
    ends_at: new Date(start + 60 * 86400000).toISOString(),
  };
  await b.reconcile(t.id);
  assert.equal(s.current("buyer").credits, 10000000);
  assert.equal(s.contract("buyer").nextPlan, "super");
});
