import { test } from "node:test";
import assert from "node:assert/strict";
import { inferenceFixture } from "./inference-fixture.mjs";
import { exposure } from "./exposure.mjs";

test("excess completion cost stops dispatch and stays reserved through expiry while receipts disagree", async (t) => {
  const { s, ai, draft, options, calls } = inferenceFixture();
  t.after(() => s.db.close());
  const g = s.active("a");
  options.pending = true;
  options.dispatch = async (_path, _key, body) => ({
    id: calls.at(-1).id, model: body.model, usage: { cost: 0.025 }, choices: [{ message: { content: "Test" } }],
  });
  assert.equal((await draft("a")).pending, true);
  const request = s.get("SELECT id FROM requests WHERE owner='a'").id;
  const { held } = s.get("SELECT held FROM allocations WHERE owner='a'");
  assert(held > 0 && held < 25000);
  assert.equal(s.get("SELECT paused FROM ai_controls WHERE scope='inference'").paused, 1);
  assert.equal(exposure(s, "founder").usage.overruns, 1);
  assert.equal(exposure(s, "founder").usage.reserved, 25000);
  assert.equal(ai.fundingGuard.snapshot(g.end + 86400000).held, 25000);
  assert.equal(s.current("a").pending, held);
  await assert.rejects(draft("b"), /service_paused/);
  options.pending = false;
  await assert.rejects(ai.reconcile("a", request), /pending_reconciliation/);
  assert.equal(s.current("a").spent, held);
  assert.equal(s.get("SELECT state FROM requests WHERE id=?", request).state, "held");
  assert.equal(calls.length, 1);
});

test("a larger matching generation receipt is reserved once until evidence converges", async (t) => {
  const { s, ai, draft, options } = inferenceFixture();
  t.after(() => s.db.close());
  options.receiptCost = 0.05;
  assert.equal((await draft("a")).pending, true);
  const { id } = s.get("SELECT id FROM requests WHERE owner='a'");
  assert.equal(exposure(s, "admin").usage.reserved, 50000);
  options.receiptCost = 0.04;
  await assert.rejects(ai.reconcile("a", id), /pending_reconciliation/);
  assert.equal(exposure(s, "admin").usage.reserved, 50000);
  assert.equal(s.get("SELECT count(*) n FROM ai_history WHERE action='cost_overrun'").n, 1);
  delete options.receiptCost;
  assert.equal(await ai.reconcile("a", id), 4);
  assert.equal(s.current("a").spent, 4);
  assert.equal(exposure(s, "admin").usage.reserved, 0);
  assert.equal(s.get("SELECT paused FROM ai_controls WHERE scope='inference'").paused, 1);
});
