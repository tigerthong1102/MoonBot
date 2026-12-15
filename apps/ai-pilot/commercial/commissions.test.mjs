import assert from "node:assert/strict";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { periods } from "./periods.mjs";

function fixture() {
  const s = periods(new Ledger(":memory:"), "sandbox");
  for (const user of ["a", "b", "affiliate", "other", "admin"]) s.ledger.issue(user);
  s.run("UPDATE ai_controls SET paused=0");
  const terms = {
    ...s.referrals.policy(),
    periods: 2,
    renewals: true,
    holdDays: 0,
    minimumCents: 300,
    methods: ["bank_transfer"],
  };
  const code = s.referrals.code("affiliate");
  const start = Date.now() - 60000;
  function pay(owner, i = 0) {
    if (i === 0) {
      s.order(owner, "plus");
      s.run("UPDATE ai_customers SET customer=? WHERE owner=?", owner, owner);
      s.run("UPDATE orders SET session=? WHERE owner=?", owner + i, owner);
    }
    return s.grant(s.contract(owner), {
      payment: owner + i,
      subscription: owner,
      plan: "plus",
      start: start + i * 30 * 86400000,
      end: start + (i + 1) * 30 * 86400000,
      tax: 190,
      invoice: null,
      fee: null,
    });
  }
  return { s, terms, code, pay };
}

test("attribution pins policy and limits renewals to the approved count", () => {
  const { s, terms, code, pay } = fixture();
  s.referrals.attribute("a", code, 1);
  assert.equal(s.referrals.publish("admin", 1, terms), 2);
  assert.throws(() => s.referrals.attribute("b", code, 1), /stale/);
  s.referrals.attribute("b", code, 2);
  s.referrals.publish("admin", 2, { ...terms, eligiblePlans: [] });
  for (const owner of ["a", "b"]) for (const i of [0, 1, 2]) pay(owner, i);
  const rows = s.all("SELECT * FROM ai_commissions ORDER BY payment");
  assert.deepEqual(
    rows.map((r) => [r.payment, r.amount, r.policy]),
    [
      ["a0", 190, 1],
      ["b0", 190, 2],
      ["b1", 190, 2],
    ],
  );
  assert.throws(() => s.referrals.approve("admin", "a0", true), /commission_review/);
  assert.throws(() => s.referrals.approve("admin", "b0", false), /fraud_review/);
  assert.throws(() => s.referrals.publish("admin", 2, terms), /stale/);
  assert.throws(() => s.referrals.publish("admin", 3, { ...terms, periods: Infinity }), /invalid_referral_policy/);
});

test("batch payment checks method, threshold, approval, reference and subsequent reversal", () => {
  const { s, terms, code, pay } = fixture();
  s.referrals.publish("admin", 1, terms);
  s.referrals.attribute("a", code, 2);
  pay("a");
  pay("a", 1);
  const batch = { payments: ["a0", "a1"], method: "bank_transfer", reference: "settled_01", amount: 380 };
  s.referrals.approve("admin", "a0", true);
  assert.throws(() => s.referrals.record("admin", batch));
  assert.throws(() => s.referrals.record("admin", { ...batch, payments: ["a0"], amount: 190 }), /payout_amount/);
  s.referrals.approve("admin", "a1", true);
  assert.throws(() => s.referrals.record("admin", { ...batch, method: "paypal" }), /payout_method/);
  assert.throws(() => s.referrals.record("admin", { ...batch, payments: ["a0", "a0"] }));
  assert.throws(() => s.referrals.record("admin", { ...batch, amount: 381 }));
  assert.equal(s.get("SELECT count(*) n FROM ai_payout_items").n, 0);
  s.referrals.record("admin", batch);
  assert.throws(() => s.referrals.record("admin", batch));
  s.freeze("a0", "refund");
  s.freeze("a0", "duplicate");
  assert.equal(s.get("SELECT state FROM ai_commissions WHERE payment='a0'").state, "recover");
  assert.equal(s.get("SELECT state FROM ai_commissions WHERE payment='a1'").state, "paid");
  assert.equal(s.get("SELECT sum(amount) n FROM ai_payout_items").n, 380);
});

test("separate affiliates cannot share a transfer or record a held commission", () => {
  const { s, terms, code, pay } = fixture();
  s.referrals.publish("admin", 1, terms);
  s.referrals.attribute("a", code, 2);
  s.referrals.attribute("b", s.referrals.code("other"), 2);
  for (const owner of ["a", "b"]) {
    pay(owner);
    s.referrals.approve("admin", owner + "0", true);
  }
  const batch = { payments: ["a0", "b0"], method: "bank_transfer", reference: "settled_02", amount: 380 };
  assert.throws(() => s.referrals.record("admin", batch));
  s.freeze("a0", "chargeback");
  assert.throws(() => s.referrals.approve("admin", "a0", true));
  assert.equal(s.get("SELECT count(*) n FROM ai_payouts").n, 0);
});
