import assert from "node:assert/strict";
import test from "node:test";
import { commercialPlans } from "./catalog.mjs";
import { upgradeContribution, upgradePrice } from "./upgrade-pricing.mjs";

const day = 86400000;
const start = Date.parse("2026-12-12T09:36:55.733Z");
const [, , pro, , max] = commercialPlans;
function grant(days, spent, plan = pro) {
  return { start, end: start + days * day, credits: plan.allowance, spent, pending: 0, plan: plan.id };
}

test("Pro to Max after 8 days transfers only the lesser of unused time and unused AI", () => {
  const price = (days, spent, age = 8) => upgradePrice(grant(days, spent), pro, max, start + age * day);
  assert.deepEqual(price(30, 20000000), { list: 20000, amount: 17500, credit: 2500, elapsedBps: 2666, usageBps: 5000 });
  assert.equal(price(28, 20000000).amount, 17500);
  assert.equal(price(30, Math.floor(40000000 * 14 / 30)).amount, 17334);
  assert.equal(price(30, 0).amount, 16334);
  assert.equal(price(30, 1000000, 24).amount, 19000);
  assert.equal(price(31, 40000000).amount, 20000);
  assert.equal(price(30, 20000001).amount, 17501);
  assert.equal(price(30, 0, 0).amount, 15000);
  assert.equal(price(30, 0, 30 - 1 / day).amount, 20000);
  assert.throws(() => price(30, 0, 30), /upgrade_review/);
  for (const invalid of [{ spent:-1 }, { spent:NaN }, { credits:0 }, { pending:1 }])
    assert.throws(() => upgradePrice({ ...grant(30, 0), ...invalid }, pro, max, start));
});

test("all 15 upgrades, 28–31 days, every hour and usage decile preserve 80% backing and monotonicity", () => {
  for (const from of commercialPlans) for (const to of commercialPlans) {
    if (to.amount <= from.amount) continue;
    for (let days = 28; days <= 31; days++) {
      const last = Array(11).fill(0);
      for (let h = 0; h < days * 24; h++) {
        let prior = 0;
        for (let i = 0; i <= 10; i++) {
          const g = grant(days, from.allowance * i / 10, from);
          const { amount, credit } = upgradePrice(g, from, to, start + h * 3600000);
          assert.ok(amount >= prior && amount >= last[i] && amount + credit === to.amount);
          assert.ok(g.spent + to.allowance <= (from.amount + amount) * 8000);
          assert.ok(upgradeContribution(amount, Math.ceil(amount * 0.1), 0) > 0);
          prior = last[i] = amount;
        }
      }
    }
  }
  assert.ok(upgradeContribution(17500, 1750, 1750) < 0);
});

test("custom rates retain only paid value after a campaign, including sponsored AI", () => {
  const atRate = p => ({ ...p, aiBps: 7351, allowance: p.amount * 7351 });
  const from = atRate(pro), to = atRate(max);
  for (const promoFunded of [0, 1]) {
    const credits = (promoFunded ? 5000 : 4900) * 7351;
    const g = { ...grant(30, credits / 2, from), promoAmount: 100, promoFunded, credits };
    assert.deepEqual(upgradePrice(g, from, to, start + 8 * day),
      { amount: 17550, list: 20000, credit: 2450, usageBps: 5000, elapsedBps: 2666 });
    assert.throws(() => upgradePrice(g, from, max, start), /upgrade_review/);
    assert.throws(() => upgradePrice({ ...g, credits: credits + 1 }, from, to, start), /upgrade_review/);
  }
});

test("upgrade cost uses the selected AI rate and includes only marketing-funded discounts", () => {
  const contribution = options => upgradeContribution(17500, 1750, 50, options);
  assert.equal(contribution(), contribution({ aiBps: 8000, fundedDiscount: 0 }));
  assert.equal(contribution({ aiBps: 7351 }), 2682);
  assert.equal(contribution({ aiBps: 7351, fundedDiscount: 199 }), 2528);
  for (const options of [{ aiBps: -1 }, { aiBps: 0 }, { aiBps: 10001 }, { aiBps: 5000.01 },
    { fundedDiscount: -1 }, { fundedDiscount: 1.5 }, { fundedDiscount: Number.MAX_SAFE_INTEGER }])
    assert.throws(() => contribution(options), /upgrade_review/);
});

test("successive switches can transfer residual value but never spend the same credit twice", () => {
  let paid = commercialPlans[0].amount, spent = 0;
  for (let i = 1; i < commercialPlans.length; i++) {
    const from = commercialPlans[i - 1], to = commercialPlans[i];
    const g = grant(31, Math.floor(from.allowance / 5), from);
    const { amount } = upgradePrice(g, from, to, start + day);
    paid += amount;
    spent += g.spent;
    assert.ok(paid * 8000 >= spent + to.allowance);
  }
});
