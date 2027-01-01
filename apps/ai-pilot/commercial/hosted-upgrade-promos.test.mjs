import assert from "node:assert/strict";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { billingStatusReads, hostedBilling } from "./hosted-billing.mjs";
import { periods } from "./periods.mjs";
import { upgradeContribution } from "./upgrade-pricing.mjs";

const now = Date.parse("2026-12-20T00:00:00Z");
const day = 86400000;
const campaign = {
  code: "WINTER-E12CD7A48B95F032BDA0", active: true, actions: ["upgrade"], plans: ["max"], start: now, end: now + day,
  bps: 1000, maxUses: 1, perBuyer: 1, allowReferral: true, funded: false,
};
const authorize = async () => {};

function fixture(t, settings = {}) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const s = periods(new Ledger(":memory:"), "sandbox", { commercial: true });
  t.after(() => s.db.close());
  s.run("UPDATE ai_controls SET paused=0");
  for (const owner of ["buyer", "other"]) s.ledger.issue(owner);
  const publish = (...rows) => s.promotions.publish("admin", s.promotions.read().revision, rows);
  publish({ ...campaign, ...settings });
  const discounts = [], charges = [], behavior = {};
  const sub = { id: "sub_one", customer: "cus_one", product: "pdt_super", amount: 10000, state: "active",
    renews: true, previousAt: now - 15 * day, nextAt: now + 15 * day };
  const adapter = {
    provider: "dodo", merchant: "test", subscription: async () => sub, offer: async p => "pdt_" + p.id,
    discount: async (q, customer) => {
      assert.equal(customer, sub.customer);
      discounts.push(q.credit);
      return { discountId: "dis_" + q.request, discountCode: "PRIVATE_" + q.request };
    },
    previewUpgrade: async (_, q) => {
      assert.equal(q.discountCode, "PRIVATE_" + q.request);
      return { tax: Math.floor(q.amount / 10), nextAt: Date.now() + 30 * day };
    },
    upgrade: async (_, q) => {
      charges.push(q);
      if (behavior.error) throw new Error(behavior.error);
    },
    upgradePayments: async () => behavior.payment ? [behavior.payment.id] : [],
    upgradeStatus: async () => behavior.failed ? "failed" : "succeeded",
    payment: async () => behavior.payment,
  };
  const billing = hostedBilling(s, adapter);
  sub.order = s.order("buyer", "super").orderId;
  s.run("INSERT INTO hosted_orders(orderId,product) VALUES(?,?)", sub.order, sub.product);
  s.run("UPDATE ai_customers SET customer='dodo:cus_one'");
  s.run("UPDATE orders SET session='dodo:pay_original'");
  s.grant(s.contract("buyer"), { payment: "dodo:pay_original", subscription: "dodo:sub_one", plan: "super",
    start: sub.previousAt, end: sub.nextAt, fee: null, tax: 1000, invoice: null });
  s.run("UPDATE ai_contracts SET state='active',renew=1,nextAt=?", sub.nextAt);
  s.funding = { refresh: async () => {}, requireCoverage() {
    if (behavior.unfunded) throw new Error("funding_unknown");
  } };
  const quote = (code, auth = authorize) => billing.upgradeQuote("buyer", "max", auth, 1, code);
  const confirm = (q, auth = authorize) =>
    billing.manage("buyer", "upgrade", "max", auth, 1, { quote: q.request, total: q.total });
  const status = () => billing.checkUpgrade("buyer", authorize);
  function paid(id = "pay_upgrade") {
    const q = charges.at(-1);
    const plan = s.catalog.read().plans.find(p => p.id === q.plan);
    Object.assign(sub, { previousAt: Date.now(), nextAt: q.nextAt, product: q.product, amount: plan.amount });
    behavior.payment = { id, customer: sub.customer, subscription: sub.id, order: sub.order,
      planChange: true, renewal: true, upgrade: q.request, amount: q.amount, tax: q.tax, discountId: q.discountId,
      discounts: [q.discountId], start: sub.previousAt, end: sub.nextAt };
  }
  return { s, adapter, billing, publish, discounts, charges, behavior, quote, confirm, status, paid };
}

for (const funded of [false, true]) test(`upgrade funded=${funded} discounts only the balance and pins the paid receipt`, async t => {
  const f = fixture(t, { funded });
  const q = await f.quote(" winter-e12cd7a48b95f032bda0 ");
  assert.deepEqual([q.list, q.credit, q.promoCode, q.promoAmount, q.amount, q.tax, q.total],
    [20000, 5000, "WINTER-E12CD7A48B95F032BDA0", 1500, 13500, 1350, 14850]);
  assert.equal(q.allowancePercent, funded ? 100 : 92.5);
  assert.deepEqual(f.discounts, [6500]);
  assert.equal(f.s.promotions.get(q.request), undefined);
  await f.confirm(q);
  assert.deepEqual(f.s.promotions.available("other"), { checkout: false, upgrade: false });
  assert.equal(f.charges[0].credit, 5000);
  assert.equal(f.charges[0].discountCode, "PRIVATE_" + q.request);
  await assert.rejects(f.confirm(q), /checkout_in_review/);
  f.publish({ ...campaign, active: false, funded: !funded });
  f.paid();
  assert.equal(await f.status(), false);
  const grant = f.s.active("buyer");
  assert.equal(grant.credits, (funded ? 20000 : 18500) * 8000);
  const receipt = f.billing.upgradeBreakdown(grant.id);
  assert.deepEqual(receipt, { list: 20000, from: "StartupBot Super", credit: 5000, elapsedBps: 5000, usageBps: 0,
    promoCode: q.promoCode, promoAmount: q.promoAmount, allowancePercent: q.allowancePercent });
  assert.doesNotMatch(JSON.stringify([q, receipt]), /PRIVATE_|dis_|allowReferral|funded/);
  assert.equal(f.s.get("SELECT payment FROM ai_promo_uses").payment, "dodo:pay_upgrade");
  const report = f.s.get("SELECT detail FROM ai_history WHERE action='upgrade_cost_estimate'");
  assert.equal(JSON.parse(report.detail).contribution, upgradeContribution(13500, 1350, 0, { fundedDiscount: funded ? 1500 : 0 }));
  assert.equal(await f.status(), false);
  assert.equal(f.charges.length, 1);
});

for (const funded of [false, true])
for (const transfer of [false, true])
test(`a late source dispute follows transferred credit, funded=${funded}, transfer=${transfer}`, async t => {
  const f = fixture(t, { funded });
  if (!transfer) f.s.run("UPDATE grants SET spent=credits");
  const first = await f.quote(campaign.code);
  assert.equal(first.credit, transfer ? 5000 : 0);
  assert.ok(first.promoAmount > 0);
  await f.confirm(first);
  f.paid();
  assert.equal(await f.status(), false);

  t.mock.timers.setTime(now + 60000);
  const next = await f.billing.upgradeQuote("buyer", "ultra", authorize, 1);
  assert.ok(next.credit > 0);
  await f.billing.manage("buyer", "upgrade", "ultra", authorize, 1, {quote: next.request, total: next.total});
  f.paid("pay_ultra");
  const active = [];
  f.billing.watchPayments({queued() {}, active: id => active.push(id)});
  f.adapter.delivery = () => ({ id: "evt_hold", kind: "hold", resource: "pay_original" });
  f.billing.accept("evt_hold");
  assert.equal(f.s.current("buyer").frozen, Number(transfer));
  if (!transfer) {
    f.s.freeze("dodo:pay_upgrade", "manual_review");
    await assert.rejects(f.status(), /upgrade_review/);
    assert.equal(f.s.get("SELECT state FROM hosted_upgrades WHERE request=?", next.request).state, "pending");
    assert.equal(f.s.current("buyer").plan, "max");
  } else {
    assert.equal(await f.status(), false);
    f.adapter.delivery = () => ({ id: "evt_replay", kind: "payment", resource: "pay_ultra" });
    f.billing.accept("evt_replay");
    await f.billing.drain();
    assert.equal(f.s.current("buyer").plan, "ultra");
    assert.equal(f.s.get("SELECT state FROM hosted_upgrades WHERE request=?", next.request).state, "paid");
  }
  assert.equal(f.s.current("buyer").frozen, 1);
  assert.equal(f.s.get("SELECT count(*) n FROM grants").n, transfer ? 3 : 2);
  assert.deepEqual(active, []);
});

for (const manualFirst of [true, false])
test(`an unrelated hold stays effective alongside a provider dispute, manualFirst=${manualFirst}`, async t => {
  const f = fixture(t, { funded: false });
  const first = await f.quote(campaign.code);
  assert.ok(first.credit > 0);
  await f.confirm(first);
  f.paid();
  assert.equal(await f.status(), false);
  f.s.run("UPDATE grants SET spent=credits");
  t.mock.timers.setTime(now + 60000);
  const next = await f.billing.upgradeQuote("buyer", "ultra", authorize, 1);
  assert.equal(next.credit, 0);
  await f.billing.manage("buyer", "upgrade", "ultra", authorize, 1, {quote: next.request, total: next.total});
  f.paid("pay_ultra");
  const active = [];
  f.billing.watchPayments({queued() {}, active: id => active.push(id)});
  const manual = () => f.s.freeze("dodo:pay_upgrade", "manual_review");
  f.adapter.delivery = () => ({ id: "evt_hold", kind: "hold", resource: "pay_original" });
  if (manualFirst) manual();
  f.billing.accept("evt_hold");
  if (!manualFirst) manual();
  await assert.rejects(f.status(), /upgrade_review/);
  assert.equal(f.s.get("SELECT state FROM hosted_upgrades WHERE request=?", next.request).state, "pending");
  assert.equal(f.s.current("buyer").plan, "max");
  assert.equal(f.s.current("buyer").frozen, 1);
  assert.deepEqual(active, []);
});

test("cached quotes separate campaign identity, terms and full price even across authorization changes", async t => {
  const f = fixture(t);
  const another = { ...campaign, code: "OTHER-E12CD7A48B95F032BDA1" };
  f.publish(campaign, another);
  const base = await f.quote();
  const q = await f.quote(campaign.code);
  const other = await f.quote("OTHER-E12CD7A48B95F032BDA1");
  assert.equal(new Set([base.request, q.request, other.request]).size, 3);
  assert.deepEqual(await f.quote("winter-e12cd7a48b95f032bda0"), q);
  assert.deepEqual(await f.quote(), base);
  assert.equal("promoCode" in base, false);
  assert.deepEqual(f.discounts, [5000, 6500, 6500]);
  const funded = { ...campaign, funded: true };
  f.publish(funded, another);
  await assert.rejects(f.confirm(q), /upgrade_quote_changed/);
  const fresh = await f.quote(campaign.code);
  assert.notEqual(fresh.request, q.request);
  assert.equal(fresh.allowancePercent, 100);
  await assert.rejects(f.quote(campaign.code, () => f.publish({ ...funded, active: false }, another)), /promo_unavailable/);
  await assert.rejects(f.confirm(fresh), /promo_unavailable/);
  await assert.rejects(f.confirm(other, () => f.publish({ ...another, allowReferral: false })), /upgrade_quote_changed/);
  assert.equal(f.charges.length, 0);
  assert.equal(f.s.get("SELECT count(*) n FROM ai_promo_uses").n, 0);
});

test("stale cross-session cap and funding failures never dispatch a charge or strand a reservation", async t => {
  const f = fixture(t, { bps: 777 });
  const q = await f.quote(campaign.code);
  assert.equal(q.promoAmount, 1165);
  assert.equal(q.allowancePercent, 94.17);
  f.behavior.unfunded = true;
  await assert.rejects(f.confirm(q), /funding_unknown/);
  assert.equal(f.s.promotions.get(q.request), undefined);
  f.behavior.unfunded = false;
  await assert.rejects(f.confirm(q, () =>
    f.s.promotions.reserve("other", "upgrade", "max", 15000, "WINTER-E12CD7A48B95F032BDA0", 1165, "more")), /promo_unavailable/);
  assert.equal(f.s.promotions.get(q.request), undefined);
  assert.equal(f.charges.length, 0);
  assert.equal(f.s.get("SELECT state FROM hosted_upgrades").state, "offered");
});

test("a promo works after exhaustion and only confirmed rejections return its slot", async t => {
  const f = fixture(t);
  f.s.run("UPDATE grants SET spent=credits");
  const q = await f.quote(campaign.code);
  assert.deepEqual([q.credit, q.promoAmount, q.amount], [0, 2000, 18000]);
  assert.deepEqual(f.discounts, [2000]);
  f.behavior.error = "change_rejected";
  await assert.rejects(f.confirm(q), /change_rejected/);
  assert.equal(f.s.promotions.get(q.request), undefined);
  const retry = await f.quote(campaign.code);
  f.behavior.error = "timeout";
  await f.confirm(retry);
  assert.equal(await f.status(), true);
  assert.equal(f.s.promotions.available("other").upgrade, false);
  f.behavior.payment = { id: "pay_failed" };
  f.behavior.failed = true;
  assert.equal(await f.status(), false);
  assert.equal(f.s.promotions.available("other").upgrade, true);
  assert.equal(f.s.active("buyer").plan, "super");
  assert.equal(f.charges.length, 2);
});

test("an uncertain charge keeps its slot and a failed grant rolls back redemption until payment can settle", async t => {
  const f = fixture(t);
  const q = await f.quote(campaign.code);
  f.behavior.error = "timeout";
  await f.confirm(q);
  f.paid();
  f.s.run("UPDATE ai_periods SET frozen=1");
  await assert.rejects(f.status(), /upgrade_review/);
  assert.equal(f.s.get("SELECT payment FROM ai_promo_uses").payment, null);
  assert.equal(f.s.promotions.available("other").upgrade, false);
  f.s.run("UPDATE ai_periods SET frozen=0");
  assert.equal(await f.status(), false);
  assert.equal(f.s.get("SELECT payment FROM ai_promo_uses").payment, "dodo:pay_upgrade");
  assert.equal(f.charges.length, 1);
});

test("a pre-promotion quote survives migration and repeated initialization", async t => {
  const f = fixture(t);
  const q = await f.quote();
  for (const column of ["promoCode", "promoAmount", "funded", "allowReferral"])
    f.s.db.exec("ALTER TABLE hosted_upgrades DROP COLUMN " + column);
  hostedBilling(f.s, f.adapter);
  const reloaded = hostedBilling(f.s, f.adapter);
  assert.deepEqual(await reloaded.upgradeQuote("buyer", "max", authorize, 1), q);
  await f.confirm(q);
  f.paid();
  assert.equal(await f.status(), false);
  assert.equal(f.s.get("SELECT count(*) n FROM ai_promo_uses").n, 0);
  assert.equal(f.s.active("buyer").credits, 160000000);
});

test("concurrent status reads share capacity across ledgers but never share results across ledgers", async () => {
  const first = billingStatusReads(), second = billingStatusReads();
  const gate = Promise.withResolvers();
  const requests = Array.from({ length: 8 }, (_, i) => first(String(i), () => gate.promise));
  const joined = first("0", () => assert.fail("duplicate read"));
  await assert.rejects(second("0", () => assert.fail("over capacity")), /checkout_in_review/);
  gate.resolve("first");
  assert.equal(await joined, "first");
  await Promise.all(requests);
  assert.equal(await second("0", () => "second"), "second");
});

test("shared pending upgrade checks authorize each caller and clear failed and settled reads", async t => {
  const f = fixture(t);
  const q = await f.quote(campaign.code);
  f.behavior.error = "timeout";
  await f.confirm(q);
  let reads = 0, approvals = 0;
  const lookup = f.adapter.upgradePayments;
  f.adapter.upgradePayments = async () => {
    reads++;
    throw new Error("provider_unavailable");
  };
  const status = () => f.billing.checkUpgrade("buyer", async () => { approvals++; });
  const results = await Promise.allSettled([status(), status(), status()]);
  assert.ok(results.every(r => r.status === "rejected" && r.reason.message === "provider_unavailable"));
  assert.equal(approvals, 3);
  assert.equal(reads, 1);
  f.adapter.upgradePayments = async (...args) => {
    reads++;
    return lookup(...args);
  };
  f.paid();
  const denied = f.billing.checkUpgrade("buyer", async () => { throw new Error("signed_out"); });
  const [, a, b] = await Promise.all([assert.rejects(denied, /signed_out/), status(), status()]);
  assert.deepEqual([a, b], [false, false]);
  assert.equal(approvals, 5);
  assert.equal(await status(), false);
  assert.equal(reads, 2);
  assert.equal(f.s.get("SELECT count(*) n FROM ai_paid_upgrades").n, 1);
  assert.equal(f.charges.length, 1);
});
