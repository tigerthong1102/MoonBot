import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { periods } from "./periods.mjs";

const start = Date.parse("2026-12-20T00:00:00Z");
const day = 86400000;
const campaign = {
  code: "WINTER_10", active: true, start, end: start + day, plans: ["plus", "max"],
  actions: ["checkout", "upgrade"], bps: 1000, maxUses: 2, perBuyer: 1, allowReferral: false, funded: false,
};
const none = { checkout: false, upgrade: false };
const both = { checkout: true, upgrade: true };
const original = ["buyer", "checkout", "plus", 2000, "winter_10"];
const saved = { promoCode: campaign.code, promoAmount: 200, funded: false, allowReferral: false };
const invalidPromo = work => assert.throws(work, { message: "promo_unavailable", status: 409 });

function store(t, file = ":memory:") {
  const s = periods(new Ledger(file), "sandbox", { commercial: true });
  t.after(() => s.db.close());
  return s;
}

function fixture(t, file) {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const s = store(t, file);
  for (const owner of ["admin", "buyer", "other", "third", "affiliate"]) s.ledger.issue(owner);
  return { s, p: s.promotions };
}

test("no default promotion, revisioned operator settings and no campaign codes in buyer availability", t => {
  const { s, p } = fixture(t);
  assert.deepEqual(p.read(), { revision: 1, campaigns: [] });
  assert.deepEqual(p.available("buyer"), none);
  invalidPromo(() => p.quote(...original));
  const fullPrice = { promoCode: "", promoAmount: 0, funded: false, allowReferral: true };
  assert.deepEqual(p.quote("buyer", "checkout", "plus", 2000), fullPrice);
  assert.deepEqual(p.reserve("buyer", "checkout", "plus", 2000, "", 0, "order"), fullPrice);
  assert.equal(p.get("order"), undefined);
  assert.equal(p.publish("admin", 1, [{ ...campaign, code: " winter_10 " }]), 2);
  assert.deepEqual(p.read(), { revision: 2, campaigns: [campaign] });
  assert.deepEqual(p.available("buyer"), both);
  assert.throws(() => p.publish("admin", 1, []), /stale_promotions/);
  assert.equal(s.get("SELECT count(*) n FROM ai_promo_uses").n, 0);
  const history = s.all("SELECT * FROM ai_history WHERE action='promotions'");
  assert.deepEqual(history.map(r => JSON.parse(r.detail)), [{ actor: "admin", previous: 1, count: 1 }]);
});

test("invalid policy, duplicate normalized codes and provider fields never reach the published snapshot", t => {
  const { p } = fixture(t);
  for (const overrides of [
    { code: "A-" }, { code: "_OFF" }, { code: "A".repeat(33) }, { code: "A B" }, { code: "groß" },
    { active: 1 }, { allowReferral: 1 }, { funded: null }, { start: -1 }, { start: 1.5 }, { end: start },
    { end: Infinity }, { plans: [] }, { plans: ["starter", "starter"] }, { plans: ["other"] },
    { actions: [] }, { actions: ["renewal"] }, { actions: ["upgrade", "upgrade"] },
    { bps: NaN }, { bps: 1.5 }, { bps: 0 }, { bps: 10000 }, { cents: 1 }, { cents: undefined },
    { maxUses: -1 }, { perBuyer: 0 }, { perBuyer: 3 }, { maxUses: "1" }, { discountCode: "raw" },
  ]) assert.throws(() => p.publish("admin", 1, [{ ...campaign, ...overrides }]), /invalid_promotions/);
  const { bps: _bps, ...base } = campaign;
  for (const row of [base, { ...base, cents: 0 }, { ...base, cents: 1.5 }, { ...base, cents: 100000000 }])
    assert.throws(() => p.publish("admin", 1, [row]), /invalid_promotions/);
  for (const rows of [null, [null], [campaign, { ...campaign, code: " winter_10" }]])
    assert.throws(() => p.publish("admin", 1, rows), /invalid_promotions/);
  assert.deepEqual(p.read(), { revision: 1, campaigns: [] });
});

test("discounts use the post-credit subtotal, floor fractional cents and preserve a one-dollar minimum", t => {
  const { p } = fixture(t);
  const { bps: _bps, ...base } = campaign;
  p.publish("admin", 1, [
    { ...campaign, actions: ["upgrade"] },
    { ...base, actions: ["checkout"], code: "FLAT-50", cents: 50, funded: true },
    { ...campaign, code: "SMALL", bps: 1 },
  ]);
  const quote = (subtotal, code = "WINTER_10") => p.quote("buyer", "upgrade", "max", subtotal, code);
  assert.deepEqual(quote(17509), { ...saved, promoAmount: 1750 });
  assert.deepEqual(p.quote("buyer", "checkout", "plus", 150, "FLAT-50"),
    { ...saved, promoCode: "FLAT-50", promoAmount: 50, funded: true });
  invalidPromo(() => p.quote("buyer", "checkout", "plus", 149, "FLAT-50"));
  invalidPromo(() => quote(110));
  invalidPromo(() => quote(500, "SMALL"));
  invalidPromo(() => quote(2000, "FLAT-50"));
  invalidPromo(() => p.quote(...original));
  invalidPromo(() => p.quote("buyer", "upgrade", "pro", 5000, "WINTER_10"));
  for (const n of [NaN, -1, 0, 1.5, "2000", 100000000]) invalidPromo(() => quote(n));
  for (const code of [[], {}, 12, false, "unknown", " "]) invalidPromo(() => quote(2000, code));
  t.mock.timers.setTime(start - 1);
  assert.deepEqual(p.available("buyer"), none);
  invalidPromo(() => quote(2000));
  t.mock.timers.setTime(start + day);
  assert.deepEqual(p.available("buyer"), none);
  invalidPromo(() => quote(2000));
});

test("fresh policy and referral attribution are rechecked at reservation, even after a valid quote", t => {
  const { s, p } = fixture(t);
  p.publish("admin", 1, [campaign]);
  assert.deepEqual(p.quote(...original), saved);
  p.publish("admin", 2, [{ ...campaign, bps: 1500 }]);
  invalidPromo(() => p.reserve(...original, 200, "checkout"));
  s.referrals.attribute("buyer", s.referrals.code("affiliate"));
  assert.deepEqual(p.available("buyer"), none);
  assert.deepEqual(p.available("other"), both);
  invalidPromo(() => p.reserve(...original, 300, "checkout"));
  assert.equal(p.get("checkout"), undefined);
  p.publish("admin", 3, [{ ...campaign, allowReferral: true, actions: ["checkout"] }]);
  assert.deepEqual(p.available("buyer"), { checkout: true, upgrade: false });
  assert.deepEqual(p.reserve(...original, 200, "checkout"), { ...saved, allowReferral: true });
});

test("concurrent stores share both caps across actions and restarts, including pending and released requests", t => {
  const dir = mkdtempSync(join(tmpdir(), "ai-promos-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "ledger.db");
  const { p } = fixture(t, file);
  p.publish("admin", 1, [campaign]);
  const other = store(t, file).promotions;
  const upgrade = owner => [owner, "upgrade", "max", 17500, "WINTER_10", 1750];
  assert.deepEqual(p.reserve(...original, 200, "first"), saved);
  assert.deepEqual(other.reserve(...original, 200, "first"), saved);
  invalidPromo(() => other.reserve(...upgrade("buyer"), "second"));
  assert.deepEqual(other.available("buyer"), none);
  assert.deepEqual(p.available("other"), both);
  other.reserve(...upgrade("other"), "second");
  assert.deepEqual(p.available("third"), none);
  invalidPromo(() => p.reserve(...upgrade("third"), "third"));
  assert.equal(p.release("first"), true);
  assert.equal(other.release("first"), false);
  assert.equal(other.get("first"), undefined);
  invalidPromo(() => p.reserve(...original, 200, "first"));
  invalidPromo(() => p.redeem("first", "dodo:pay_late"));
  assert.deepEqual(other.available("third"), both);
  p.reserve(...upgrade("third"), "third");
  p.redeem("third", "dodo:pay_third");
  const reopened = store(t, file).promotions;
  assert.equal(reopened.get("second").promoAmount, 1750);
  assert.equal(reopened.get("third").promoAmount, 1750);
  assert.deepEqual(reopened.available("buyer"), none);
  assert.equal(reopened.release("third"), false);
});

test("request identity and paid reference cannot cross buyers, products, prices or campaign revisions", t => {
  const { s, p } = fixture(t);
  p.publish("admin", 1, [campaign]);
  p.reserve(...original, 200, "order");
  for (const [i, replacement] of ["other", "upgrade", "max", 2001, "OTHER", 201].entries()) {
    const copy = [...original, 200];
    copy[i] = replacement;
    invalidPromo(() => p.reserve(...copy, "order"));
  }
  assert.throws(() => p.publish("admin", 2, [{ ...campaign, code: "NEW" }]), /invalid_promotions/);
  p.publish("admin", 2, [{ ...campaign, active: false, funded: true, bps: 1500 }]);
  assert.deepEqual(p.available("other"), none);
  assert.deepEqual(p.reserve(...original, 200, "order"), saved);
  t.mock.timers.setTime(start + day);
  for (const ref of ["", "pay_raw", "dodo:", "dodo:pay 1", null]) invalidPromo(() => p.redeem("order", ref));
  assert.deepEqual(p.redeem("order", "dodo:pay_one"), saved);
  assert.deepEqual(p.redeem("order", "dodo:pay_one"), saved);
  invalidPromo(() => p.redeem("order", "dodo:pay_two"));
  assert.equal(p.release("order"), false);
  assert.deepEqual(p.get("order"), saved);
  p.publish("admin", 3, [{ ...campaign, end: start + 2 * day }]);
  assert.deepEqual(p.available("buyer"), none);
  p.reserve("other", "checkout", "plus", 2000, campaign.code, 200, "another");
  invalidPromo(() => p.redeem("another", "dodo:pay_one"));
  assert.equal(s.get("SELECT count(*) n FROM ai_promo_uses WHERE payment IS NOT NULL").n, 1);
  assert.equal(p.release("another"), true);
  assert.equal(p.release("missing"), false);
});

test("reservation, redemption and release share the caller's rollback boundary", t => {
  const { s, p } = fixture(t);
  p.publish("admin", 1, [campaign]);
  function abort(work) {
    assert.throws(() => s.ledger.tx(() => {
      work();
      throw new Error("rollback");
    }), /rollback/);
  }
  abort(() => p.reserve(...original, 200, "order"));
  assert.equal(p.get("order"), undefined);
  p.reserve(...original, 200, "order");
  abort(() => p.release("order"));
  assert.deepEqual(p.get("order"), saved);
  abort(() => p.redeem("order", "dodo:pay_failed"));
  assert.equal(p.release("order"), true);
});

for (const funded of [false, true]) test(`checkout funded=${funded} gives net commission, then renews at full price`, t => {
  const { s, p } = fixture(t);
  s.run("UPDATE ai_controls SET paused=0");
  s.referrals.attribute("buyer", s.referrals.code("affiliate"));
  p.publish("admin", 1, [{ ...campaign, funded, allowReferral: true }]);
  const { orderId } = s.order("buyer", "plus");
  p.reserve(...original, 200, orderId);
  s.run("UPDATE ai_customers SET customer='dodo:cus_buyer'");
  s.run("UPDATE orders SET session='dodo:pay_order'");
  const receipt = { payment: "dodo:pay_order", plan: "plus", subscription: "dodo:sub_buyer",
    start, end: start + 30 * day, tax: 180, fee: null, invoice: null };
  s.ledger.tx(() => {
    p.redeem(orderId, receipt.payment);
    s.grant(s.contract("buyer"), receipt);
    s.run("UPDATE ai_contracts SET state='active',renew=1 WHERE orderId=?", orderId);
  });
  assert.equal(s.active("buyer").credits, (funded ? 2000 : 1800) * 8000);
  assert.deepEqual({ ...s.get("SELECT eligible,amount FROM ai_commissions WHERE payment=?", receipt.payment) },
    { eligible: 1800, amount: 180 });
  const renewal = { ...receipt, payment: "dodo:pay_renewal", start: receipt.end, end: receipt.end + 30 * day, tax: 200 };
  s.grant(s.contract("buyer"), renewal);
  t.mock.timers.setTime(renewal.start);
  assert.equal(s.active("buyer").credits, 2000 * 8000);
  assert.equal(s.get("SELECT count(*) n FROM ai_promo_uses").n, 1);
});
