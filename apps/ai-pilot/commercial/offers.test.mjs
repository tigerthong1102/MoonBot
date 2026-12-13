import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./paddle-fixture.mjs";
import { models } from "./offers.mjs";

test("catalog rejects monetary drift, stale approvals and sale of unavailable offers", async () => {
  const { s, b } = fixture();
  const { plans } = s.catalog.read();
  for (const patch of [
    { amount: 1 },
    { allowance: 100 },
    { managedCloud: true },
    { currency: "VND" },
    { interval: "year" },
    { concurrency: 4 },
    { models: [] },
    { models: ["test"] },
    { daily: 100, weekly: 90 },
    { daily: -1 },
  ]) {
    assert.throws(
      () => s.catalog.publish("founder", 1, [{ ...plans[0], ...patch }, ...plans.slice(1)]),
      /invalid_catalog/,
    );
  }
  plans[0].available = false;
  assert.equal(s.catalog.publish("founder", 1, plans), 2);
  assert.throws(() => s.catalog.publish("founder", 1, plans), /stale_catalog/);
  await assert.rejects(
    b.checkout("buyer", "buyer@example.org", "plus", async () => {}, 2),
    /sale_paused/,
  );
  assert.equal(s.contract("buyer"), undefined);
});
test("catalog change while authorizing payment prevents a stale sale", async () => {
  const { s, checkout } = fixture();
  const { plans } = s.catalog.read();
  await assert.rejects(fixtureCheckout(), /stale_catalog/);
  async function fixtureCheckout() {
    const result = checkout();
    s.catalog.publish("founder", 1, plans);
    return result;
  }
  assert.equal(s.contract("buyer"), undefined);
});
test("pinned limits count holds and actual costs, rolling within the paid period", async () => {
  const { s, b, t } = fixture();
  const { plans } = s.catalog.read();
  Object.assign(plans[0], { models: [models[1]], concurrency: 2, daily: 500, weekly: 700 });
  s.catalog.publish("founder", 1, plans);
  await b.checkout("buyer", "buyer@example.org", "plus", async () => {}, 2);
  s.catalog.publish("founder", 2, s.catalog.read(1).plans);
  await b.reconcile(t.id);
  const g = s.active("buyer");
  assert.equal(g.revision, 2);
  const reserve = (id, n, model = models[1]) => s.reserve("buyer", g.id, id, model, n, g.credits);
  assert.throws(() => reserve("a", 1, models[0]), /model_unavailable/);
  reserve("a", 400);
  assert.throws(() => reserve("b", 101), /daily_limit/);
  reserve("b", 100);
  assert.throws(() => reserve("c", 1), /pending_reconciliation/);
  s.ledger.settle("buyer", "a", "gen-a", 300);
  reserve("c", 100);
  s.ledger.settle("buyer", "b", "gen-b", 100);
  s.run("UPDATE requests SET created=created-86400001 WHERE id IN ('a','b')");
  assert.throws(() => reserve("d", 201), /weekly_limit/);
  reserve("d", 200);
  assert.equal(s.current("buyer").spent, 700);
});
