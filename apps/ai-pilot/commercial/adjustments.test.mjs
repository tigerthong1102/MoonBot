import test from "node:test";
import assert from "node:assert/strict";
import { fixture, id } from "./paddle-fixture.mjs";

const authorize = async () => {};
async function setup(basisPoints = 1000) {
  const f = fixture(),
    { s, t, b, checkout } = f;
  s.ledger.issue("partner");
  s.referrals.publish("admin", 1, { ...s.referrals.policy(), basisPoints, holdDays: 0, methods: ["paypal"] });
  s.referrals.attribute("buyer", s.referrals.code("partner"), 2);
  Object.assign(t.details.totals, { tax: "190", total: "2090", grand_total: "2090" });
  await checkout();
  await b.reconcile(t.id);
  const totals = (n) => ({
    subtotal: String(n),
    tax: String(n / 10),
    total: String(n + n / 10),
    currency_code: "USD",
  });
  function change(n, status = "approved", action = "refund", day = 1) {
    t.adjustments = [
      {
        id: id("adj"),
        transaction_id: t.id,
        subscription_id: t.subscription_id,
        customer_id: t.customer_id,
        currency_code: "USD",
        updated_at: new Date(day * 86400000).toISOString(),
        status,
        action,
        totals: totals(n),
      },
    ];
    t.details.adjusted_totals = totals(status === "approved" ? 1900 - n : 1900);
  }
  return {
    ...f,
    change,
    row: () => s.get("SELECT * FROM ai_retained"),
    commission: () => s.get("SELECT * FROM ai_commissions"),
  };
}

test("partial refund requires current evidence and preserves spend and reviewed approval on replay", async () => {
  const { s, b, t, change, event, row, commission } = await setup();
  s.run("UPDATE grants SET spent=290000");
  change(950);
  b.accept(...event("adjustment.created"));
  await b.drain();
  assert.equal(row().resolution, "partial");
  assert.equal(commission().amount, 95);
  assert.equal(commission().state, "withheld");
  await assert.rejects(b.release(t.id, "stale", "admin", authorize));
  await assert.rejects(
    b.release(t.id, row().evidence, "admin", async () => {
      throw Error("expired");
    }),
  );
  assert.equal(s.current("buyer").frozen, 1);
  await b.release(t.id, row().evidence, "admin", authorize);
  s.referrals.approve("admin", t.id, true);
  await b.reconcile(t.id);
  assert.equal(s.active("buyer").spent, 290000);
  assert.equal(commission().state, "approved");
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 1);
});
test("older snapshot cannot reopen a signed approved refund", async () => {
  const { s, b, t, change, event, row, commission } = await setup();
  change(1900, "approved", "refund", 2);
  b.accept(...event("adjustment.updated"));
  change(1900, "pending_approval");
  await b.drain();
  assert.equal(row(), undefined);
  assert.equal(s.current("buyer").frozen, 1);
  assert.equal(s.get("SELECT state FROM ai_events").state, "queued");
  change(1900, "approved", "refund", 2);
  s.run("UPDATE ai_events SET nextAt=0");
  await b.drain();
  assert.equal(row().resolution, "refunded");
  assert.equal(commission().amount, 0);
  change(1900, "rejected");
  await assert.rejects(b.reconcile(t.id), /stale/);
  assert.equal(s.current("buyer").frozen, 1);
});
test("later dispute and reversal preserve exact payout history", async () => {
  const { s, b, t, change, row, commission } = await setup();
  s.referrals.approve("admin", t.id, true);
  s.referrals.record("admin", { payments: [t.id], reference: "batch001", method: "paypal", amount: 190 });
  change(1900, "approved", "chargeback");
  await b.reconcile(t.id);
  assert.equal(row().resolution, "disputed");
  assert.equal(commission().state, "recover");
  assert.equal(s.get("SELECT amount FROM ai_payout_items").amount, 190);
  change(1900, "reversed", "chargeback", 2);
  await b.reconcile(t.id);
  assert.equal(s.active("buyer").spent, 0);
  assert.equal(commission().state, "paid");
});
test("pending and mismatched amounts stay held, rejected refund restores original period", async () => {
  const { s, b, t, change, row } = await setup();
  change(950, "pending_approval");
  await b.reconcile(t.id);
  assert.equal(row().resolution, "pending");
  change(950, "rejected", "refund", 2);
  await b.reconcile(t.id);
  assert.equal(s.active("buyer").credits, 15000000);
  t.details.adjusted_totals.subtotal = "0";
  await assert.rejects(b.reconcile(t.id), /adjustment_total/);
  assert.equal(s.current("buyer").frozen, 1);
});

test("commission revisions keep the original buyer rate even when later adjusting a partial payment", async () => {
  const { s, b, change, commission, event } = await setup(625);
  try {
    assert.equal(commission().amount, 118);
    s.referrals.publish("admin", 2, { ...s.referrals.policy(), basisPoints: 400 });
    change(950);
    b.accept(...event("adjustment.created"));
    await b.drain();
    assert.equal(commission().amount, 59);
    assert.equal(commission().state, "withheld");
    assert.equal(s.referrals.policy(2).basisPoints, 625);
  } finally { s.db.close(); }
});
