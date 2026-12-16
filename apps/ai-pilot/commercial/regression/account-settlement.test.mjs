import assert from "node:assert/strict";
import test from "node:test";
import { inferenceFixture } from "../inference-fixture.mjs";

test("an account switch and concurrent recovery cannot transfer or duplicate a pending charge", async () => {
  const { s, draft, ai, calls, options } = inferenceFixture();
  options.pending = true;
  assert.equal((await draft("a")).pending, true);
  const { request } = s.get("SELECT request FROM ai_evidence WHERE owner=?", "a");
  const held = s.current("a").pending;
  assert.ok(held > 0);
  options.pending = false;
  await assert.rejects(ai.reconcile("b", request), /pending_reconciliation/);
  assert.equal(s.current("a").pending, held);
  assert.equal(s.current("b").spent, 0);
  assert.equal(s.current("b").pending, 0);
  assert.equal((await draft("b")).cost, 4);
  await Promise.all([ai.reconcile("a", request), ai.reconcile("a", request)]);
  for (const owner of ["a", "b"]) {
    assert.equal(s.current(owner).spent, 4);
    assert.equal(s.current(owner).pending, 0);
  }
  assert.equal(calls.length, 2);
});
