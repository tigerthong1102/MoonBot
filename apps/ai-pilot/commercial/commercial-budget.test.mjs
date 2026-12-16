import assert from "node:assert/strict";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { windowsFor } from "./allowance.mjs";
import { commercialPlans, plans } from "./catalog.mjs";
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
  assert.equal(order(first).credits, 400000000);
  assert.equal(order(next).credits, 11032000);
  assert.equal(order(next).amount, 1379);
  const rows = s.catalog.read().plans;
  rows[0].aiBps = 8100;
  assert.throws(() => s.catalog.publish("admin", 2, rows), /invalid_catalog/);
  assert.equal(s.catalog.read().revision, 2);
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
