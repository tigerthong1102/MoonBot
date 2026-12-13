import test from "node:test";
import assert from "node:assert/strict";
import { fixture, id, config } from "./paddle-fixture.mjs";
import { periods } from "./periods.mjs";
const rate = { plan: "plus", price: id("pri", 80), amount: 2300, allowance: 12000000 };
const allow = async () => {};
function update(t) {
  Object.assign(t.items[0].price, {
    id: rate.price,
    unit_price: { amount: String(rate.amount), currency_code: "USD" },
  });
  Object.assign(t.details.totals, { total: "2300", subtotal: "2300", grand_total: "2300" });
}
test("new contracts use verified Paddle prices, historical revisions survive restart and policy edits", async () => {
  const { s, b, t } = fixture();
  update(t);
  assert.equal(await b.reprice("founder", 1, rate, allow), 2);
  assert.equal(s.catalog.read(1).plans[0].amount, 1900);
  const saved = periods(s.ledger, "sandbox").catalog.read();
  assert.equal(saved.plans[0].price, rate.price);
  saved.plans[0].name = "Plus new";
  s.catalog.publish("founder", 2, saved.plans);
  await assert.rejects(b.checkout("buyer", "b@example.org", "plus", allow, 2), /stale_catalog/);
  await b.checkout("buyer", "b@example.org", "plus", allow, 3);
  assert.equal(s.get("SELECT amount FROM orders").amount, rate.amount);
  await b.reconcile(t.id);
  assert.equal(s.active("buyer").credits, rate.allowance);
  await assert.rejects(b.reprice("founder", 3, rate, allow), /price_reused/);
  assert.equal(s.catalog.read().revision, 3);
});
test("price changes preserve in-flight purchases and later renewal under the original contract", async () => {
  const { s, b, t, checkout } = fixture();
  const start = Date.now() - 31 * 86400000;
  const period = (n) => ({
    starts_at: new Date(start + n * 30 * 86400000).toISOString(),
    ends_at: new Date(start + (n + 1) * 30 * 86400000).toISOString(),
  });
  t.billing_period = period(0);
  await checkout();
  const original = structuredClone(t);
  update(t);
  await b.reprice("founder", 1, rate, allow);
  await assert.rejects(b.reconcile(t.id), /payment_review/);
  Object.assign(t, original);
  await b.reconcile(t.id);
  Object.assign(t, { id: id("txn", 10), origin: "subscription_recurring", billing_period: period(1) });
  await b.reconcile(t.id);
  assert.equal(s.active("buyer").credits, 10000000);
  assert.equal(s.active("buyer").revision, 1);
  assert.equal(s.catalog.read().plans[0].allowance, rate.allowance);
});
test("stale approval, session loss, incorrect product, price drift and invalid allowances never publish", async () => {
  const { s, b, t } = fixture();
  update(t);
  const apply = (patch = {}) => b.reprice("founder", 1, { ...rate, ...patch }, allow);
  await assert.rejects(apply({ amount: 2400 }), /price_review/);
  await assert.rejects(apply({ price: config.plus.price }), /price_reused/);
  await assert.rejects(apply({ plan: "super" }), /price_review/);
  for (const allowance of [0, -1, 1.5, 24000000]) await assert.rejects(apply({ allowance }), /invalid_catalog/);
  await assert.rejects(
    b.reprice("founder", 1, rate, async () => {
      throw Error("signed_out");
    }),
    /signed_out/,
  );
  await assert.rejects(
    b.reprice("founder", 1, rate, async () => s.catalog.publish("founder", 1, s.catalog.read().plans)),
    /stale_catalog/,
  );
  assert.equal(s.get("SELECT COUNT(*) n FROM ai_rates").n, 0);
});
test("pending checkout reopens its verified original price after a rate change", async () => {
  const { s, b, t, checkout } = fixture();
  const url = await checkout();
  const original = structuredClone(t);
  update(t);
  await b.reprice("founder", 1, rate, allow);
  Object.assign(t.items[0].price, original.items[0].price);
  assert.equal(await b.checkout("buyer", "b@example.org", "plus", allow, 2), url);
  assert.equal(s.contract("buyer").revision, 1);
  const items = s.catalog.read().plans;
  items[0].available = false;
  s.catalog.publish("founder", 2, items);
  await assert.rejects(b.checkout("buyer", "b@example.org", "plus", allow, 3), /sale_paused/);
});
