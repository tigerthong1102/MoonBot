import assert from "node:assert/strict";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { windowsFor } from "./allowance.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import { inference, models } from "./inference.mjs";
import { periods } from "./periods.mjs";
import { applyPaidUpgrade, upgradeCarryUsed } from "./upgrade-allowance.mjs";

const day = 86400000;
const week = 7 * day;
const start = Date.parse("2026-02-22T11:01:33.410Z");
const buyer = "buyer";
const subscription = "dodo:sub_one";

async function setup(t, { live = false, referrals = false, aiBps } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: start + day });
  const s = periods(new Ledger(":memory:"), live ? "live" : "sandbox", { commercial: true });
  t.after(() => s.db.close());
  s.run("UPDATE ai_controls SET paused=0");
  let provider;
  if (live) {
    const { config, api, keys, calls, options, s: fixture } = inferenceFixture();
    fixture.db.close();
    options.limit = options.credits.total_credits = 500;
    const ai = inference(s, {
      ...config, environment: "live",
      liveFunding: { workspace: config.workspace, ceilingMicros: 500000000, reserveMicros: 1000000 },
    }, api);
    await ai.funding();
    provider = { ai, keys, calls };
  }
  s.ledger.issue(buyer);
  if (referrals) {
    s.ledger.issue("affiliate");
    s.referrals.publish("admin", 1, {
      ...s.referrals.policy(), periods: 2, renewals: true, eligiblePlans: ["starter", "plus"],
    });
    s.referrals.attribute(buyer, s.referrals.code("affiliate"), 2);
  }
  const revision = aiBps === undefined ? 1 : s.catalog.publish("admin", 1, s.catalog.read().plans, aiBps);
  s.order(buyer, "starter", revision);
  s.run("UPDATE ai_customers SET customer='dodo:cus_buyer'");
  s.run("UPDATE orders SET session='dodo:pay_original'");
  const receipt = {
    payment: "dodo:pay_original", subscription, plan: "starter",
    start, end: start + 30 * day, tax: 100, fee: null, invoice: null,
  };
  const grantId = s.grant(s.contract(buyer), receipt);
  s.run("UPDATE ai_contracts SET state='active',renew=1");
  const upgrade = {
    grantId, payment: "dodo:pay_extra", subscription, amount: 1033, tax: 103, plan: "plus",
    start: Date.now(), end: Date.now() + 30 * day,
  };
  const reserve = (id, amount, grant = s.active(buyer)) =>
    s.reserve(buyer, grant.id, id, models[0], amount, grant.credits);
  const pay = (id, amount) => {
    reserve(id, amount);
    s.ledger.settle(buyer, id, "gen-" + id, amount);
  };
  const plan = name => s.catalog.read().plans.find(p => p.id === name);
  const balance = () => windowsFor(s, s.active(buyer)).at(-1);
  return { s, receipt, upgrade, reserve, pay, plan, balance, ...provider };
}

test("a paid upgrade restarts today, preserving the original receipt, activity and remaining personal ceiling", async t => {
  const { s, receipt, upgrade, reserve, pay, plan, balance } = await setup(t, { referrals: true });
  pay("past", 1200000);
  s.run("UPDATE ai_periods SET ceiling=1400000");
  const before = s.active(buyer);
  const carryUsed = upgradeCarryUsed(before, plan("plus"), upgrade.amount);
  assert.equal(carryUsed, 936000);
  const id = s.ledger.tx(() => applyPaidUpgrade(s, { ...upgrade, carryUsed }));
  assert.notEqual(id, before.id);
  const g = s.active(buyer);
  assert.deepEqual({ ...g }, {
    ...before, id, plan: "plus", payment: upgrade.payment, start: upgrade.start, end: upgrade.end,
    credits: 15064000, ceiling: 200000, spent: 0,
  });
  assert.equal(s.contract(buyer).subscription, subscription);
  const previous = s.current(buyer, g.start - 1);
  assert.deepEqual({ ...previous }, { ...before, end: g.start });
  assert.equal(s.grant(s.contract(buyer), receipt), before.id);
  assert.equal(s.get("SELECT tax FROM ai_periods WHERE grantId=?", id).tax, upgrade.tax);
  assert.equal(s.get("SELECT tax FROM ai_periods WHERE grantId=?", before.id).tax, receipt.tax);
  assert.equal(s.get("SELECT previousEnd FROM ai_paid_upgrades WHERE grantId=?", id).previousEnd, receipt.end);
  const audit = JSON.parse(s.get("SELECT detail FROM ai_history WHERE action='paid_upgrade'").detail);
  assert.equal(audit.previousEnd, receipt.end);
  assert.equal(audit.credits, g.credits);
  assert.equal(s.get("SELECT cost FROM requests WHERE id='past'").cost, before.spent);
  assert.equal(balance().limit, Math.floor(g.credits * 7 / 30));
  assert.equal(balance().remaining, balance().limit);
  assert.equal(balance().nextAt, g.start + week);
  assert.throws(() => reserve("stale", 1, before), /allowance_exhausted/);
  assert.throws(() => reserve("excess", 200001), /allowance_exhausted/);
  pay("after", 200000);
  assert.throws(() => reserve("spent", 1), /allowance_exhausted/);
  assert.deepEqual(
    s.all("SELECT * FROM ai_commissions ORDER BY rowid").map(r => [r.payment, r.eligible, r.amount]),
    [[receipt.payment, 1000, 100], [upgrade.payment, 1033, 103]],
  );
  const renewal = { ...receipt, start: g.end, end: g.end + 30 * day, plan: "plus", payment: "renewal" };
  const next = s.grant(s.contract(buyer), renewal);
  assert.notEqual(next, g.id);
  t.mock.timers.setTime(g.end);
  assert.equal(s.active(buyer).credits, plan("plus").allowance);
  assert.equal(s.active(buyer).spent, 0);
  assert.equal(balance().nextAt, g.end + week);
});

for (const days of [28, 29, 30, 31])
  test("fresh " + days + "-day cycle allocates its actual funded balance once across seven-day windows", async t => {
    const { s, upgrade, pay, plan, balance } = await setup(t);
    pay("prior", 1800001);
    upgrade.end = upgrade.start + days * day;
    upgrade.carryUsed = upgradeCarryUsed(s.active(buyer), plan("plus"), upgrade.amount);
    applyPaidUpgrade(s, upgrade);
    const g = s.active(buyer);
    assert.equal(g.credits, 8000000 - 1800001 + 1033 * 8000);
    let allocated = 0;
    for (let elapsed = 0; elapsed < days; elapsed += 7) {
      t.mock.timers.setTime(g.start + elapsed * day);
      const next = Math.min(elapsed + 7, days);
      const w = balance();
      assert.equal(w.nextAt, next === days ? null : g.start + next * day);
      allocated += w.limit;
      assert.equal(allocated, Math.floor(g.credits * next / days));
    }
    assert.equal(allocated, g.credits);
  });

test("a second upgrade cannot erase a previous deduction or charge it twice, including on replay after restart", async t => {
  const { s, receipt, upgrade, pay, plan } = await setup(t);
  pay("first", 1200000);
  upgrade.carryUsed = 936000;
  const first = applyPaidUpgrade(s, upgrade);
  pay("second", 200000);
  t.mock.timers.setTime(upgrade.start + day);
  const next = {
    ...upgrade, grantId: first, amount: 3067, payment: "dodo:pay_third", plan: "pro",
    start: Date.now(), end: Date.now() + 31 * day,
  };
  next.carryUsed = upgradeCarryUsed(s.active(buyer), plan("pro"), next.amount);
  assert.equal(next.carryUsed, 600000);
  const id = applyPaidUpgrade(s, next);
  assert.equal(s.active(buyer).credits, 39400000);
  const restored = periods(s.ledger, "sandbox", { commercial: true });
  assert.equal(applyPaidUpgrade(restored, next), id);
  assert.equal(applyPaidUpgrade(restored, upgrade), first);
  assert.equal(restored.grant(restored.contract(buyer), receipt), upgrade.grantId);
  assert.equal(restored.get("SELECT count(*) n FROM grants").n, 3);
  assert.equal(restored.get("SELECT count(*) n FROM ai_history WHERE action='paid_upgrade'").n, 2);
  assert.equal(restored.get("PRAGMA foreign_key_check"), undefined);
});

test("a late adjustment freezes dependent upgrades and leaves a separate paid renewal and its receipt intact", async t => {
  const { s, receipt, upgrade, pay, plan, reserve } = await setup(t, { referrals: true });
  pay("starter-use", 1200000);
  upgrade.carryUsed = upgradeCarryUsed(s.active(buyer), plan("plus"), upgrade.amount);
  const plus = applyPaidUpgrade(s, upgrade);
  pay("plus-use", 200000);
  t.mock.timers.setTime(upgrade.start + day);
  const pro = {
    ...upgrade, grantId: plus, plan: "pro", payment: "dodo:pay_pro", amount: 3067,
    start: Date.now(), end: Date.now() + 30 * day,
  };
  pro.carryUsed = upgradeCarryUsed(s.active(buyer), plan("pro"), pro.amount);
  const current = applyPaidUpgrade(s, pro);
  const renewal = s.grant(s.contract(buyer), {
    ...receipt, payment: "dodo:pay_renewal", plan: "pro", start: pro.end, end: pro.end + 30 * day,
  });
  const holds = () => s.all("SELECT p.frozen FROM grants g JOIN ai_periods p ON p.grantId=g.id ORDER BY g.start")
    .map(p => p.frozen);
  assert.deepEqual(holds(), [0, 0, 0, 0]);
  assert.throws(() => s.ledger.tx(() => {
    s.freezeInTransaction(receipt.payment, "dispute");
    throw Error("rollback");
  }), /rollback/);
  assert.deepEqual(holds(), [0, 0, 0, 0]);
  s.freeze(receipt.payment, "provider_adjustment");
  s.freeze(receipt.payment, "provider_adjustment");
  assert.deepEqual(holds(), [1, 1, 1, 0]);
  assert.equal(applyPaidUpgrade(s, pro), current);
  assert.throws(() => reserve("blocked", 1), /no_active_period/);
  assert.deepEqual(s.all("SELECT payment,state FROM ai_commissions ORDER BY rowid").map(c => [c.payment, c.state]),
    [[receipt.payment, "withheld"], [upgrade.payment, "pending"]]);
  t.mock.timers.setTime(pro.end);
  assert.equal(s.active(buyer).id, renewal);
  reserve("paid-renewal", 1);
});

test("a full-price upgrade breaks the dependency on an exhausted previous period", async t => {
  const { s, receipt, upgrade, plan, pay, balance } = await setup(t);
  for (let i = 0; i < 5; i++) {
    t.mock.timers.setTime(start + i * week + day);
    pay("week-" + i, balance().remaining);
  }
  assert.equal(s.active(buyer).spent, s.active(buyer).credits);
  const plus = applyPaidUpgrade(s, {
    ...upgrade, amount: plan("plus").amount, start: Date.now(), end: Date.now() + 30 * day,
  });
  t.mock.timers.setTime(Date.now() + day);
  const pro = applyPaidUpgrade(s, {
    ...upgrade, grantId: plus, plan: "pro", payment: "dodo:pay_pro", amount: 3067,
    start: Date.now(), end: Date.now() + 30 * day,
  });
  s.freeze(receipt.payment, "provider_adjustment");
  assert.equal(s.current(buyer, start).frozen, 1);
  assert.equal(s.get("SELECT frozen FROM ai_periods WHERE grantId=?", plus).frozen, 0);
  assert.equal(s.active(buyer).id, pro);
  s.freeze(upgrade.payment, "provider_adjustment");
  assert.equal(s.get("SELECT frozen FROM ai_periods WHERE grantId=?", plus).frozen, 1);
  assert.throws(() => s.active(buyer), /no_active_period/);
});

function promotion(s, funded) {
  s.promotions.publish("admin", 1, [{ code: "SPRING", active: true, start, end: start + 5 * day,
    plans: ["plus", "pro"], actions: ["upgrade"], cents: 100, maxUses: 10, perBuyer: 10,
    allowReferral: false, funded }]);
  return adjustment => {
    const { plan, amount, payment } = adjustment;
    s.promotions.reserve(buyer, "upgrade", plan, amount, "SPRING", 100, payment);
    s.promotions.redeem(payment, payment);
    return { ...adjustment, amount: amount - 100 };
  };
}

for (const funded of [true, false]) {
  test("discounted upgrades retain their original rate and freeze through transferred value, funded=" + funded, async t => {
    const aiBps = 7321;
    const { s, receipt, upgrade, balance } = await setup(t, { aiBps });
    s.catalog.publish("admin", 2, s.catalog.read().plans, 9100);
    const discount = promotion(s, funded);
    const plus = applyPaidUpgrade(s, discount(upgrade));
    assert.equal(s.active(buyer).credits, (funded ? 2000 : 1900) * aiBps);
    assert.equal(balance().limit, Math.floor(s.active(buyer).credits * 7 / 30));
    t.mock.timers.setTime(Date.now() + day);
    const pro = { ...upgrade, grantId: plus, plan: "pro", payment: "dodo:pay_pro", amount: 3200,
      start: Date.now(), end: Date.now() + 30 * day };
    // Even when marketing funded AI, the previous $1 discount is not transferable.
    assert.throws(() => applyPaidUpgrade(s, { ...pro, amount: 3000 }), /upgrade_review/);
    const second = discount(pro);
    const id = applyPaidUpgrade(s, second);
    assert.equal(applyPaidUpgrade(s, second), id);
    assert.equal(s.active(buyer).credits, (funded ? 5000 : 4900) * aiBps);
    s.freeze(receipt.payment, "refund");
    assert.deepEqual(s.all("SELECT frozen FROM ai_periods").map(r => r.frozen), [1, 1, 1]);
  });

  test("a standalone promotional upgrade breaks a freeze chain only at the verified balance, funded=" + funded, async t => {
    const { s, receipt, upgrade } = await setup(t, { aiBps: 7531 });
    const discount = promotion(s, funded);
    const plus = applyPaidUpgrade(s, discount({ ...upgrade, amount: 2000 }));
    t.mock.timers.setTime(Date.now() + day);
    applyPaidUpgrade(s, discount({ ...upgrade, grantId: plus, plan: "pro", payment: "dodo:pay_pro", amount: 3300,
      start: Date.now(), end: Date.now() + 30 * day }));
    s.catalog.publish("admin", 2, s.catalog.read().plans, 6600);
    const held = () => s.all("SELECT frozen FROM ai_periods ORDER BY rowid").map(r => r.frozen);
    s.freeze(receipt.payment, "refund");
    assert.deepEqual(held(), [1, 0, 0]);
    s.run("UPDATE grants SET credits=credits+1 WHERE id=?", plus);
    s.freeze(receipt.payment, "refund");
    assert.deepEqual(held(), [1, 1, 1]);
  });
}

test("unreadable pinned terms cannot prevent refund holds on disputed payments", async t => {
  const { s, receipt, upgrade } = await setup(t);
  const plus = applyPaidUpgrade(s, { ...upgrade, amount: 2000 });
  s.run("UPDATE ai_catalog SET terms='malformed'");
  s.freeze(receipt.payment, "refund");
  for (const id of [upgrade.grantId, plus])
    assert.equal(s.get("SELECT frozen FROM ai_periods WHERE grantId=?", id).frozen, 1);
});

test("a hold arriving before the upgrade payment blocks that receipt without freezing the original", async t => {
  const { s, upgrade } = await setup(t);
  s.run("INSERT INTO ai_adjustment_holds(payment,event) VALUES(?,?)", upgrade.payment, "dodo:evt_early");
  const id = applyPaidUpgrade(s, upgrade);
  assert.equal(s.current(buyer).id, id);
  assert.equal(s.current(buyer).frozen, 1);
  assert.equal(s.current(buyer, upgrade.start - 1).frozen, 0);
  assert.throws(() => s.active(buyer), /no_active_period/);
});

test("only the matching grant is blocked while the upgrade is pending and unresolved holds prevent switching", async t => {
  const { s, upgrade, reserve } = await setup(t);
  s.db.exec("CREATE TABLE hosted_upgrades(grantId TEXT, state TEXT)");
  s.run("INSERT INTO hosted_upgrades VALUES('other','pending')");
  reserve("preexisting", 10);
  s.run("INSERT INTO hosted_upgrades VALUES(?,'pending')", upgrade.grantId);
  assert.throws(() => applyPaidUpgrade(s, upgrade), /upgrade_review/);
  s.ledger.settle(buyer, "preexisting", "gen-preexisting", 4);
  assert.throws(() => reserve("blocked", 1), /upgrade_pending/);
  s.run("UPDATE hosted_upgrades SET state='failed' WHERE grantId=?", upgrade.grantId);
  reserve("normal", 1);
  s.ledger.settle(buyer, "normal", "gen-normal", 1);
  s.run("UPDATE hosted_upgrades SET state='pending' WHERE grantId=?", upgrade.grantId);
  applyPaidUpgrade(s, upgrade);
  reserve("fresh", 1);
});

test("reject conflicting payments, foreign subscriptions, invalid cycles and stale usage without partial writes", async t => {
  const { s, receipt, upgrade, pay } = await setup(t);
  const before = s.active(buyer);
  for (const change of [
    { grantId: "missing" }, { payment: receipt.payment }, { payment: "" }, { plan: "starter" }, { plan: "bogus" },
    { subscription: "other" }, { amount: 999 }, { amount: 1000.1 }, { amount: 2001 }, { carryUsed: 1 },
    { start: start - 1 }, { start }, { start: Date.now() + 1 }, { tax: -1 },
    { end: upgrade.start + 28 * day - 1 }, { end: upgrade.start + 31 * day + 1 },
  ]) assert.throws(() => applyPaidUpgrade(s, { ...upgrade, ...change }), /review/);
  assert.throws(() => s.ledger.tx(() => {
    applyPaidUpgrade(s, upgrade);
    throw Error("rollback");
  }), /rollback/);
  assert.deepEqual(s.active(buyer), before);
  assert.equal(s.get("SELECT count(*) n FROM ai_paid_upgrades").n, 0);
  pay("spent", 1000000);
  assert.throws(() => applyPaidUpgrade(s, upgrade), /upgrade_review/);
  upgrade.carryUsed = 736000;
  s.freeze(before.payment, "test");
  assert.throws(() => applyPaidUpgrade(s, upgrade), /upgrade_review/);
  s.run("UPDATE ai_periods SET frozen=0");
  const id = applyPaidUpgrade(s, upgrade);
  for (const change of [{ amount: 1200 }, { tax: 0 }, { plan: "pro" }, { grantId: id }, { payment: "other" }])
    assert.throws(() => applyPaidUpgrade(s, { ...upgrade, ...change }), /upgrade_review/);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 2);
});

test("the activation worker provisions one fresh key at the funded cap without modifying the old key", async t => {
  const { s, upgrade, ai, keys, calls, pay } = await setup(t, { live: true });
  await ai.activate(upgrade.grantId);
  pay("used", 1200001);
  const id = applyPaidUpgrade(s, { ...upgrade, carryUsed: 936001 });
  await Promise.all([ai.activate(), ai.activate(id), ai.activate(upgrade.grantId)]);
  assert.equal(keys.length, 2);
  assert.equal(calls.length, 0);
  assert.notEqual(keys[0].hash, keys[1].hash);
  assert.equal(keys[0].limit, 8);
  assert.equal(keys[1].limit, 15.063999);
  assert.equal(Date.parse(keys[1].expires_at), upgrade.end);
  assert.equal(keys[1].limit_reset, null);
  assert.equal((await ai.providerUsage(keys[1].name)).matches, true);
  await ai.disable(upgrade.grantId);
  assert.equal(keys[0].disabled, true);
  assert.equal(keys[1].disabled, false);
});
