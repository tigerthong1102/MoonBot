import assert from "node:assert/strict";
import test from "node:test";
import { lookupAccounts } from "./account-lookup.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import { fixture, id } from "./paddle-fixture.mjs";
import { plans } from "./catalog.mjs";
import { periods } from "./periods.mjs";
import { windowsFor } from "./allowance.mjs";

const day = 86400000;
const week = 7 * day;
const owner = "buyer";
const model = "openai/gpt-4.1-mini";

async function paid(t, days, plan = plans[0]) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-02-25T05:32:17.456Z") });
  const { s, b, checkout, t: payment } = fixture(plan);
  t.after(() => s.db.close());
  const start = Date.parse(payment.billing_period.starts_at);
  payment.billing_period.ends_at = new Date(start + days * day).toISOString();
  await checkout();
  await b.reconcile(payment.id);
  const g = s.active(owner);
  assert.equal(g.credits, plan.allowance);
  const balance = () => windowsFor(s, s.active(owner)).find((w) => w.fixed);
  const reserve = (key, amount) => s.reserve(owner, g.id, key, model, amount, g.credits);
  const settle = (key, amount) => s.ledger.settle(owner, key, "gen-" + key, amount);
  return { s, g, start, balance, reserve, settle };
}

for (const plan of plans) for (const days of [28, 29, 30, 31])
  test(plan.name + " resets every 168 hours and apportions exactly " + days + " days", async (t) => {
    const { s, start, balance, reserve, settle } = await paid(t, days, plan);
    let total = 0;
    for (let n = 0; n * 7 < days; n++) {
      const next = start + Math.min((n + 1) * 7, days) * day;
      const expected = Math.floor(plan.allowance * Math.min((n + 1) * 7, days) / days) - total;
      const final = next === start + days * day;
      assert.equal(balance().remaining, expected);
      assert.equal(balance().limit, expected);
      assert.equal(balance().nextAt, final ? null : next);
      let left = expected;
      for (let k = 0; left; k++) {
        const key = n + "-" + k;
        const amount = Math.min(left, plan.id === "plus" ? 750000 : expected);
        reserve(key, amount);
        settle(key, amount);
        left -= amount;
        t.mock.timers.tick(18000001);
      }
      total += expected;
      t.mock.timers.setTime(next - 1);
      assert.equal(balance().remaining, 0);
      assert.throws(() => reserve("excess", 1), final ? /allowance_exhausted/ : /weekly_limit/);
      t.mock.timers.setTime(next);
    }
    assert.equal(total, plan.allowance);
    assert.equal(s.current(owner), undefined);
  });

test("a late hold stays reserved across reset and settles against the original interval only", async (t) => {
  const { s, start, reserve, settle, balance } = await paid(t, 30);
  t.mock.timers.setTime(start + week - 1000);
  reserve("late", 500000);
  t.mock.timers.setTime(start + week);
  assert.equal(balance().remaining, 3000000);
  const reopened = periods(s.ledger, "sandbox");
  assert.deepEqual(windowsFor(reopened, reopened.active(owner)).at(-1), balance());
  settle("late", 300000);
  assert.equal(balance().remaining, 3500000);
  reserve("now", 200000);
  settle("now", 200000);
  assert.equal(balance().remaining, 3300000);
  assert.equal(s.current(owner).spent, 500000);
  inferenceFixture(s);
  const [card] = lookupAccounts(s, { field: "owner", value: owner }).rows;
  assert.deepEqual(card.week, balance());
  t.mock.timers.setTime(start + 4 * week);
  assert.equal(balance().remaining, 1000000);
  assert.equal(balance().nextAt, null);
});

test("upgrade preserves a signed $10 offer, its rolling week, customer decisions and prior terms", async (t) => {
  const { s, b, t: payment, checkout } = fixture();
  t.after(() => s.db.close());
  const old = JSON.parse(s.get("SELECT terms FROM ai_catalog WHERE revision=1").terms);
  for (const p of old) delete p.weekReset;
  Object.assign(old[0], { allowance: 10000000, name: "Custom Plus", daily: 100000 });
  old[1].available = false;
  const saved = JSON.stringify(old);
  s.run("UPDATE ai_catalog SET terms=? WHERE revision=1", saved);
  await checkout();
  const updated = periods(s.ledger, "sandbox");
  await b.reconcile(payment.id);
  const pinned = updated.active(owner);
  assert.equal(pinned.credits, 10000000);
  assert.equal(pinned.revision, 1);
  assert.equal(windowsFor(updated, pinned).at(-1).fixed, undefined);
  assert.equal(updated.get("SELECT terms FROM ai_catalog WHERE revision=1").terms, saved);
  const latest = updated.catalog.read();
  assert.equal(latest.revision, 2);
  assert.equal(latest.plans[0].amount, 1900);
  assert.equal(latest.plans[0].allowance, 15000000);
  assert.equal(latest.plans[0].daily, 100000);
  assert.equal(latest.plans[0].name, "Custom Plus");
  assert.equal(latest.plans[1].available, false);
  assert.equal(latest.plans[0].windows.at(-1).fixed, true);
  assert.deepEqual(periods(s.ledger, "sandbox").catalog.read(), latest);
});

test("a founder-defined Plus price and allowance survive a cycle policy upgrade", (t) => {
  const { s } = fixture();
  t.after(() => s.db.close());
  const rate = { plan: "plus", price: id("pri", 81), amount: 2400, allowance: 14000000 };
  s.catalog.recordRate("admin", 1, rate);
  const old = s.catalog.read().plans;
  for (const p of old) delete p.weekReset;
  s.run("UPDATE ai_catalog SET terms=? WHERE revision=2", JSON.stringify(old));
  const updated = periods(s.ledger, "sandbox");
  const { plans, revision } = updated.catalog.read();
  assert.equal(revision, 3);
  assert.equal(plans[0].price, rate.price);
  assert.equal(plans[0].allowance, rate.allowance);
  assert.equal(plans[0].amount, rate.amount);
  assert.equal(plans[0].windows.at(-1).limit, 3500000);
});
