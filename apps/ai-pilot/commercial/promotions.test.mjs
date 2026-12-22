import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { periods } from "./periods.mjs";
import { promotionPeer } from "./promotions.mjs";

const start = Date.parse("2026-12-20T00:00:00Z");
const day = 86400000;
const campaign = {
  code: "WINTER_10-E12CD7A48B95F032BDA0", active: true, start, end: start + day, plans: ["plus", "max"],
  actions: ["checkout", "upgrade"], bps: 1000, maxUses: 2, perBuyer: 1, allowReferral: false, funded: false,
};
const none = { checkout: false, upgrade: false };
const both = { checkout: true, upgrade: true };
const original = ["buyer", "checkout", "plus", 2000, campaign.code.toLowerCase()];
const saved = { promoCode: campaign.code, promoAmount: 200, funded: false, allowReferral: false };
const invalidPromo = work => assert.throws(work, { message: "promo_unavailable", status: 409 });

function fixture(t, { persistent = false } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const dir = persistent ? mkdtempSync(join(tmpdir(), "ai-promos-")) : null;
  const stores = [];
  const close = () => {
    for (const db of stores) if (db.isOpen) db.close();
  };
  t.after(() => {
    close();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const open = () => {
    const ledger = new Ledger(dir ? join(dir, "ledger.db") : ":memory:");
    stores.push(ledger.db);
    return periods(ledger, "sandbox", { commercial: true });
  };
  const s = open();
  for (const owner of ["admin", "buyer", "other", "third", "affiliate"]) s.ledger.issue(owner);
  return { s, p: s.promotions, open, close };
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
  assert.equal(p.publish("admin", 1, [{ ...campaign, code: " " + original[4] + " " }]), 2);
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
  for (const rows of [null, [null], [campaign, { ...campaign, code: " " + original[4] }]])
    assert.throws(() => p.publish("admin", 1, rows), /invalid_promotions/);
  assert.deepEqual(p.read(), { revision: 1, campaigns: [] });
});

test("discounts use the post-credit subtotal, floor fractional cents and preserve a one-dollar minimum", t => {
  const { p } = fixture(t);
  const { bps: _bps, ...base } = campaign;
  const flat = "FLAT-50-E12CD7A48B95F032BDA2";
  const small = "SMALL-E12CD7A48B95F032BDA1";
  p.publish("admin", 1, [
    { ...campaign, actions: ["upgrade"] },
    { ...base, actions: ["checkout"], code: flat, cents: 50, funded: true },
    { ...campaign, code: small, bps: 1 },
  ]);
  const quote = (subtotal, code = campaign.code) => p.quote("buyer", "upgrade", "max", subtotal, code);
  assert.deepEqual(quote(17509), { ...saved, promoAmount: 1750 });
  assert.deepEqual(p.quote("buyer", "checkout", "plus", 150, flat),
    { ...saved, promoCode: flat, promoAmount: 50, funded: true });
  invalidPromo(() => p.quote("buyer", "checkout", "plus", 149, flat));
  invalidPromo(() => quote(110));
  invalidPromo(() => quote(500, small));
  invalidPromo(() => quote(2000, flat));
  invalidPromo(() => p.quote(...original));
  invalidPromo(() => p.quote("buyer", "upgrade", "pro", 5000, campaign.code));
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
  const { p, open, close } = fixture(t, { persistent: true });
  p.publish("admin", 1, [campaign]);
  const other = open().promotions;
  const upgrade = owner => [owner, "upgrade", "max", 17500, campaign.code, 1750];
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
  close();
  const reopened = open().promotions;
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

test("the operator chooses a prefix, only an issued code works and edits preserve it", t => {
  const { p } = fixture(t);
  const row = { ...campaign, code: "LAUNCH" };
  assert.throws(() => p.publish("admin", 1, [row]), /invalid_promotions/);
  assert.throws(() => p.publishFromAdmin("admin", 1, [campaign]), /invalid_promotions/);
  p.publishFromAdmin("admin", 1, [row]);
  const [issued] = p.read().campaigns;
  assert.match(issued.code, /^LAUNCH-[A-F0-9]{20}$/);
  invalidPromo(() => p.quote("buyer", "checkout", "plus", 2000, "LAUNCH"));
  p.publishFromAdmin("admin", 2, [{ ...issued, bps: 2000 }]);
  assert.equal(p.quote("buyer", "checkout", "plus", 2000, issued.code).promoAmount, 400);
});

test("short codes in earlier campaigns are paused without deleting past redemptions", t => {
  const { p, s } = fixture(t);
  const legacy = { ...campaign, code: "EARLY" };
  s.run("INSERT INTO ai_promo_revisions VALUES(2,?)", JSON.stringify([legacy]));
  s.run("INSERT INTO ai_promo_uses VALUES('prior','buyer','checkout','plus',2000,'EARLY',2,200,0,0,'dodo:pay_old',0)");
  assert.equal(p.read().campaigns[0].active, false);
  assert.deepEqual(p.available("other"), none);
  invalidPromo(() => p.quote("other", "checkout", "plus", 2000, legacy.code));
  assert.throws(() => p.publishFromAdmin("admin", 2, [legacy]), /invalid_promotions/);
  p.publishFromAdmin("admin", 2, [...p.read().campaigns, { ...campaign, code: "NEW" }]);
  assert.equal(p.get("prior").promoCode, legacy.code);
});

test("promotion addresses require a configured proxy and its exact socket peer", () => {
  const req = { socket: { remoteAddress: "192.0.2.4" }, headers: { "x-real-ip": "192.0.2.3" } };
  assert.equal(promotionPeer(req), "192.0.2.4");
  assert.throws(() => promotionPeer(req, "127.0.0.1"), { status: 403 });
});

test("peer and buyer counters expire and roll back together", t => {
  const { s, p } = fixture(t);
  const limited = fn => assert.throws(fn, { status: 429, message: "promo_limited" });
  for (let i = 0; i < 120; i++) p.attempt("customer" + i, "192.0.2.1");
  limited(() => p.attempt("buyer", "192.0.2.1"));
  for (let i = 0; i < 12; i++) p.attempt("buyer", "192.0.2.2");
  limited(() => s.promotions.attempt("buyer", "192.0.2.3"));
  assert.equal(s.get("SELECT count(*) n FROM ai_promo_attempts").n, 123);
  t.mock.timers.tick(600000);
  p.attempt("buyer", "192.0.2.1");
  assert.equal(s.get("SELECT count(*) n FROM ai_promo_attempts").n, 2);
});
