import assert from "node:assert/strict";
import test from "node:test";

import { models, micros } from "./inference.mjs";
import { inferenceFixture as fixture } from "./inference-fixture.mjs";

test("decimal evidence rounds up", () => {
  assert.equal(micros("1e-7"), 1);
  assert.equal(micros("0.0000033"), 4);
  for (const cost of [-1, null, undefined, NaN]) assert.throws(() => micros(cost));
});
test("independent period keys, selected route, settlement", async () => {
  const { draft, s, calls, keys } = fixture();
  for (const owner of ["a", "b", "c"]) assert.equal((await draft(owner)).cost, 4);
  assert.equal(new Set(calls.map((c) => c.key)).size, 3);
  assert.ok(keys.every((k) => k.limit === 0.2 && k.limit_reset === null));
  assert.equal((await draft("a", models[1])).cost, 4);
  assert.equal(keys.length, 3);
  assert.equal(s.current("a").spent, 8);
  assert.equal(s.current("b").spent, 4);
  keys[0].disabled = true;
  await assert.rejects(draft("a"), /key_review/);
  await assert.rejects(draft("a", "not-approved"));
  assert.equal(calls.length, 4);
});
test("lost provision response cannot trigger another create", async () => {
  const { ai, s, draft, keys, options } = fixture();
  options.lost = true;
  await assert.rejects(draft("a"));
  await assert.rejects(draft("a"));
  assert.equal(keys.length, 1);
  await ai.recover(s.current("a").id);
  assert.equal(keys[0].disabled, true);
});
test("unknown cost keeps the reservation until evidence matches", async () => {
  const { ai, s, draft, options } = fixture();
  options.pending = true;
  assert.equal((await draft("a")).pending, true);
  await assert.rejects(draft("a"), /pending_reconciliation/);
  options.pending = false;
  await ai.reconcile("a", s.get("SELECT id FROM requests").id);
  assert.equal(s.current("a").pending, 0);
});
test("concurrent attempts and interrupted dispatch", async () => {
  const { s, draft, calls, options } = fixture();
  options.interrupt = true;
  await Promise.allSettled([draft("a"), draft("a")]);
  assert.equal(calls.length, 1);
  assert.ok(s.current("a").pending > 0);
});
test("revoked authorization before dispatch", async () => {
  const { draft, calls } = fixture();
  let n = 0;
  await assert.rejects(
    draft("a", models[0], async () => {
      if (++n === 2) throw new Error("signed_out");
    }),
    /signed_out/,
  );
  assert.equal(calls.length, 0);
});
test("missing completion cost preserves generation for later provider evidence", async () => {
  const { draft, s, ai, options, calls } = fixture();
  options.noCost = true;
  options.pending = true;
  assert.equal((await draft("a")).pending, true);
  const row = s.get("SELECT * FROM ai_evidence");
  assert.equal(row.generation, calls[0].id);
  assert.equal(row.reported, null);
  assert.ok(s.current("a").pending > 0);
  options.pending = false;
  assert.equal(await ai.reconcile("a", row.request), 4);
  assert.equal(s.current("a").spent, 4);
});
test("explicit non-billable rejection releases the hold without repeating dispatch", async () => {
  const { draft, s, calls, options } = fixture();
  options.reject = true;
  await assert.rejects(draft("a"), /router_429/);
  assert.equal(calls.length, 1);
  assert.equal(s.current("a").spent, 0);
  assert.equal(s.current("a").pending, 0);
  options.reject = false;
  assert.equal((await draft("a")).cost, 4);
});
