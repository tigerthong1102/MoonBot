import assert from "node:assert/strict";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { windowsFor } from "./allowance.mjs";
import { commercialPlans, plans } from "./catalog.mjs";
import { catalogReader } from "./offers.mjs";
import { id } from "./paddle-fixture.mjs";
import { periods } from "./periods.mjs";
import { configuredPeriods } from "./runtime.mjs";

const day = 86400000;
const prices = [10, 20, 50, 100, 200, 500];
const config = {
  environment: "sandbox",
  ...Object.fromEntries(commercialPlans.map(({ id: key }, i) =>
    [key, { product: id("pro", i), price: id("pri", i) }])),
};

function open(t) {
  const ledger = new Ledger(":memory:");
  t.after(() => ledger.db.close());
  const s = configuredPeriods(ledger, config);
  s.run("UPDATE ai_controls SET paused=0");
  s.availableModels = () => ["openai/gpt-4.1-mini"];
  return s;
}

function previousCatalog(s) {
  const items = s.catalog.read().plans;
  const [max, ultra] = items.splice(4);
  items.push({ ...ultra, amount: 20000, allowance: 160000000, concurrency: 3 },
    { ...max, amount: 50000, allowance: 400000000, weekly: 300000000 });
  s.run("UPDATE ai_catalog SET terms=? WHERE revision=1", JSON.stringify(items));
  return s.catalog.read(1);
}

test("a six-plan upgrade preserves paid terms on renewal and applies new prices only to new orders", (t) => {
  const s = open(t);
  const old = previousCatalog(s);
  const boundary = Date.now() - 1000;
  const receipt = (plan, start) => ({
    payment: start < boundary ? plan : plan + "-renewal", subscription: plan, plan,
    start, end: start + 30 * day, tax: 0, fee: null, invoice: null,
  });
  for (const plan of ["max", "ultra"]) {
    s.ledger.issue(plan);
    s.order(plan, plan, 1);
    s.run("UPDATE ai_customers SET customer=? WHERE owner=?", plan, plan);
    s.run("UPDATE orders SET session=? WHERE owner=?", plan, plan);
    s.grant(s.contract(plan), receipt(plan, boundary - 30 * day));
    s.run("UPDATE ai_contracts SET state='active' WHERE owner=?", plan);
  }
  const migrated = configuredPeriods(s.ledger, config);
  const { revision, plans: current } = migrated.catalog.read();
  assert.equal(revision, 2);
  assert.equal(configuredPeriods(s.ledger, config).catalog.read().revision, 2);
  assert.deepEqual(migrated.catalog.read(1), old);
  assert.deepEqual(current.map(p => p.id), ["starter", "plus", "pro", "super", "max", "ultra"]);
  assert.equal(current[4].weekly, 160000000);
  assert.equal(current[5].concurrency, 3);
  for (const [plan, oldAmount, newAmount] of [["max", 50000, 20000], ["ultra", 20000, 50000]]) {
    migrated.grant(migrated.contract(plan), receipt(plan, boundary));
    assert.equal(migrated.active(plan).revision, 1);
    assert.equal(migrated.active(plan).credits, oldAmount * 8000);
    const buyer = "new-" + plan;
    s.ledger.issue(buyer);
    assert.throws(() => migrated.order(buyer, plan, 1), /stale_catalog/);
    const c = migrated.order(buyer, plan, revision);
    const order = migrated.get("SELECT amount,credits FROM orders WHERE id=?", c.orderId);
    assert.equal(order.amount, newAmount);
    assert.equal(order.credits, newAmount * 8000);
  }
});

test("upgrading a six-plan ledger preserves explicit rates and sale controls by plan ID", (t) => {
  const s = open(t);
  const old = previousCatalog(s);
  old.plans[4].available = false;
  s.catalog.publish("admin", 1, old.plans, 7497);
  const price = id("pri", 98);
  s.catalog.recordRate("admin", 2, { plan: "ultra", price, amount: 51000 });
  const migrated = configuredPeriods(s.ledger, config);
  const current = migrated.catalog.read();
  assert.equal(current.revision, 4);
  assert.ok(current.plans.every(p => p.aiBps === 7497 && p.allowance === p.amount * 7497));
  assert.deepEqual(current.plans.at(-1), migrated.catalog.read(3).plans[4]);
  assert.equal(current.plans.at(-1).price, price);
  assert.throws(() => migrated.catalog.sale("ultra", 4), /sale_paused/);
  assert.equal(migrated.catalog.sale("max", 4), 4);
});

test("commercial startup binds all six plans and rejects incomplete configuration before migration", (t) => {
  const ledger = new Ledger(":memory:");
  t.after(() => ledger.db.close());
  const old = periods(ledger, "sandbox");
  const before = old.catalog.read();
  before.plans[0].available = false;
  before.plans[1].daily = 100000;
  old.catalog.publish("admin", 1, before.plans);
  assert.throws(() => configuredPeriods(ledger, { ...config, max: undefined }), /paddle_mapping/);
  assert.equal(old.catalog.read().revision, 2);
  const s = configuredPeriods(ledger, config);
  assert.equal(s.catalog.read().revision, 3);
  assert.equal(configuredPeriods(ledger, config).catalog.read().revision, 3);
  assert.equal(periods(ledger, "sandbox").catalog.read().revision, 3);
  assert.throws(() => s.catalog.sale("plus", 3), /sale_paused/);
  assert.equal(s.catalog.sale("starter", 3), 3);
  assert.equal(s.catalog.read().plans.find(p => p.id === "super").daily, 100000);
  assert.deepEqual(s.catalog.read(2).plans.map(p => p.amount), plans.map(p => p.amount));
});

test("rate changes derive the allowance in integer micros and keep existing orders pinned", (t) => {
  const s = open(t);
  for (const owner of ["early", "later"]) s.ledger.issue(owner);
  const first = s.order("early", "max");
  const update = { price: id("pri", 99), plan: "max", amount: 1379 };
  for (const extra of [{ allowance: 1 }, { aiBps: 7900 }, { amount: 12.5 }])
    assert.throws(() => s.catalog.recordRate("admin", 1, { ...update, ...extra }), /invalid_catalog/);
  assert.equal(s.catalog.recordRate("admin", 1, update), 2);
  assert.throws(() => s.order("later", "max", 1), /stale_catalog/);
  const next = s.order("later", "max", 2);
  const order = (c) => s.get("SELECT * FROM orders WHERE id=?", c.orderId);
  assert.equal(order(first).amount, 20000);
  assert.equal(order(first).credits, 160000000);
  assert.equal(order(next).credits, 11032000);
  assert.equal(order(next).amount, 1379);
  const rows = s.catalog.read().plans;
  rows[0].aiBps = 8100;
  assert.throws(() => s.catalog.publish("admin", 2, rows), /invalid_catalog/);
  assert.equal(s.catalog.read().revision, 2);
});

test("one budget rate applies to all six plans across price and policy revisions, without rewriting past terms", t => {
  const s = open(t);
  const first = s.catalog.read();
  const price = id("pri", 99);
  s.catalog.recordRate("admin", 1, { price, plan: "max", amount: 1379 });
  const original = s.catalog.read();
  const items = s.catalog.read().plans;
  items[0].daily = 200000;
  items[0].weekly = items[0].allowance;
  assert.equal(s.catalog.publish("admin", 2, items, 7351), 3);
  const discounted = s.catalog.read();
  assert.equal(discounted.plans[0].daily, 200000);
  assert.equal(discounted.plans[0].weekly, 7351000);
  assert.equal(discounted.plans[4].amount, 1379);
  assert.equal(discounted.plans[4].price, price);
  for (const p of discounted.plans) {
    assert.equal(p.aiBps, 7351);
    assert.equal(p.allowance, p.amount * 7351);
    assert.equal(p.windows.at(-1).limit, Math.ceil(p.allowance / 4));
  }
  assert.throws(() => s.catalog.publish("admin", 2, items, 7900), /stale_catalog/);
  const next = s.catalog.read().plans;
  next[1].available = false;
  assert.equal(s.catalog.publish("admin", 3, next), 4);
  assert.equal(s.catalog.recordRate("admin", 4, { price: id("pri", 98), plan: "plus", amount: 1797 }), 5);
  const edited = s.catalog.read();
  assert.equal(edited.plans[1].allowance, 1797 * 7351);
  assert.equal(s.catalog.publish("admin", 5, edited.plans, 8000), 6);
  const restored = configuredPeriods(s.ledger, config);
  for (const revision of [first, original, discounted, edited])
    assert.deepEqual(restored.catalog.read(revision.revision), revision);
  const current = restored.catalog.read();
  assert.equal(current.revision, 6);
  assert.equal(current.plans[1].available, false);
  assert.equal(current.plans[1].allowance, 1797 * 8000);
  assert.equal(current.plans[4].allowance, 1379 * 8000);
  assert.deepEqual(s.all("SELECT detail FROM ai_history WHERE action='ai_budget' ORDER BY rowid")
    .map(r => JSON.parse(r.detail).aiBps), [7351, 8000]);
  s.run("UPDATE ai_rates SET allowance=amount*8000 WHERE revision=5");
  assert.throws(() => restored.catalog.read(), /invalid_catalog/);
});

test("budget publication is explicit, validated centrally and compatible with older read-only ledgers", t => {
  const s = open(t);
  const initial = s.catalog.read();
  const publish = (aiBps, items = initial.plans) => s.catalog.publish("admin", 1, items, aiBps);
  for (const rate of [0, -1, 10001, 0.5, "7500", NaN, null, false])
    assert.throws(() => publish(rate), /invalid_catalog/);
  const tampered = s.catalog.read().plans;
  Object.assign(tampered[0], { aiBps: 7500, allowance: 7500000 });
  assert.throws(() => publish(7500, tampered), /invalid_catalog/);
  assert.deepEqual(s.catalog.read(), initial);
  s.db.exec("DROP TABLE ai_budget_rates");
  assert.deepEqual(catalogReader(s.get).read(), initial);
  const reopened = configuredPeriods(s.ledger, config);
  assert.equal(reopened.catalog.publish("admin", 1, initial.plans, 1), 2);
  assert.equal(reopened.catalog.read().plans[0].allowance, 1000);
  assert.equal(reopened.catalog.publish("admin", 2, reopened.catalog.read().plans, 10000), 3);
  assert.equal(reopened.catalog.read().plans[0].allowance, 10000000);
  const legacy = periods(new Ledger(":memory:"), "sandbox");
  t.after(() => legacy.db.close());
  assert.throws(() => legacy.catalog.publish("admin", 1, legacy.catalog.read().plans, 7500), /invalid_catalog/);
});

test("orders, delayed payments and renewals keep the rate agreed at checkout", t => {
  const start = Date.parse("2026-05-01T10:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const s = open(t);
  for (const [owner, rate] of [["first", 8000], ["second", 7321]]) {
    s.ledger.issue(owner);
    const { revision, plans } = s.catalog.read();
    const order = s.order(owner, "starter", revision);
    s.catalog.publish("admin", revision, plans, owner === "first" ? 7321 : 6500);
    assert.equal(s.get("SELECT credits FROM orders WHERE id=?", order.orderId).credits, 1000 * rate);
    s.run("UPDATE ai_customers SET customer=? WHERE owner=?", owner, owner);
    s.run("UPDATE orders SET session=? WHERE owner=?", owner, owner);
    const receipt = { payment: owner, subscription: owner, plan: "starter",
      start, end: start + 30 * day, tax: 0, fee: null, invoice: null };
    s.grant(s.contract(owner), receipt);
    s.run("UPDATE ai_contracts SET state='active' WHERE owner=?", owner);
    assert.equal(s.active(owner).credits, 1000 * rate);
    s.grant(s.contract(owner), { ...receipt, payment: owner + "-renewal", start: receipt.end, end: start + 60 * day });
    const next = s.current(owner, receipt.end);
    assert.equal(next.credits, 1000 * rate);
    assert.equal(next.revision, revision);
  }
});

for (const days of [28, 29, 30, 31]) {
  test("six subscribers on a single ledger exhaust exactly 80% over " + days + " days", (t) => {
    const start = Date.parse("2026-03-05T17:15:23.456Z");
    t.mock.timers.enable({ apis: ["Date"], now: start });
    const s = open(t);
    const rows = s.catalog.read().plans;
    assert.deepEqual(rows.map(p => p.amount), prices.map(n => n * 100));
    const end = start + day * days;
    for (const [i, p] of rows.entries()) {
      const owner = p.id;
      assert.equal(p.allowance, prices[i] * 800000);
      assert.equal(p.allowance / 100, [80000,160000,400000,800000,1600000,4000000][i]);
      s.ledger.issue(owner);
      s.order(owner, p.id);
      s.run("UPDATE ai_customers SET customer=? WHERE owner=?", owner, owner);
      s.run("UPDATE orders SET session=? WHERE owner=?", owner, owner);
      const receipt = { payment: owner, subscription: owner, start, end, plan: p.id, fee: null, tax: 0, invoice: null };
      const grant = () => s.grant(s.contract(owner), receipt);
      assert.equal(grant(), grant());
      s.run("UPDATE ai_contracts SET state='active' WHERE owner=?", owner);
    }
    for (let offset = 0; offset < days; offset += 7) {
      t.mock.timers.setTime(start + offset * day);
      for (const p of rows) {
        const owner = p.id, g = s.active(owner);
        const [w] = windowsFor(s, g);
        const through = Math.min(days, offset + 7);
        assert.equal(w.nextAt, through === days ? null : start + through * day);
        const expected = Math.floor(p.allowance * through / days) - Math.floor(p.allowance * offset / days);
        assert.equal(w.remaining, expected);
        const request = owner + "-" + offset;
        const reserve = (key, n) => s.reserve(owner, g.id, key, "openai/gpt-4.1-mini", n, p.allowance);
        reserve(request, expected);
        s.ledger.settle(owner, request, "gen-" + request, expected);
        assert.throws(() => reserve(request + "-extra", 1), through === days ? /allowance_exhausted/ : /weekly_limit/);
        assert.equal(s.active(owner).spent, Math.floor(p.allowance * through / days));
      }
    }
    assert.equal(s.get("SELECT sum(spent) AS total FROM grants").total, 704000000);
  });
}
