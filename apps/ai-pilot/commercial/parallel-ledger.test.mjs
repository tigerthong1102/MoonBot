import test from "node:test";
import assert from "node:assert/strict";
import { inferenceFixture } from "./inference-fixture.mjs";

test("five in-flight generations share three period limits and cannot spend a last reservation twice", async (t) => {
  const { s, calls, options, draft } = inferenceFixture();
  t.after(() => s.db.close());
  const revision = s.catalog.publish(
    "admin",
    1,
    s.catalog.read().plans.map((p) => ({ ...p, concurrency: 2 })),
  );
  s.run("UPDATE ai_contracts SET revision=?", revision);
  const owners = ["a", "b", "c"];
  for (const owner of owners) await draft(owner);
  const allStarted = Promise.withResolvers();
  const release = Promise.withResolvers();
  let inFlight = 0;
  options.dispatch = async (_, key, body) => {
    const id = calls.find((c) => c.body === body && c.key === key).id;
    if (++inFlight === 5) allStarted.resolve();
    await release.promise;
    --inFlight;
    return { id, model: body.model, usage: { cost: 0.0000033 }, choices: [{ message: { content: "test" } }] };
  };
  const jobs = ["a", "a", "b", "b", "c"].map((owner) => draft(owner));
  try {
    await Promise.race([allStarted.promise, ...jobs.map((j) => j.then(() => assert.fail("early completion")))]);
    assert.equal(inFlight, 5);
    assert.equal(s.get("SELECT count(*) n FROM requests WHERE state='held'").n, 5);
    for (const owner of owners) {
      const period = s.active(owner);
      const { reserved } = s.get(
        "SELECT sum(held) reserved FROM allocations a JOIN requests r ON r.id=a.request AND r.owner=a.owner WHERE r.owner=? AND r.state='held'",
        owner,
      );
      assert.ok(reserved > 0);
      assert.equal(period.pending, reserved);
      assert.equal(period.spent, 4 + reserved);
    }
    await assert.rejects(draft("a"), /pending_reconciliation/);
    const c = s.active("c");
    s.run("UPDATE ai_periods SET ceiling=? WHERE grantId=?", c.spent, c.id);
    await assert.rejects(draft("c"), /allowance_exhausted/);
    assert.equal(calls.length, 8);
  } finally {
    release.resolve();
    await Promise.allSettled(jobs);
  }
  assert.equal(
    (await Promise.all(jobs)).reduce((n, r) => n + r.cost, 0),
    20,
  );
  assert.deepEqual(
    owners.map((o) => s.active(o).spent),
    [12, 12, 8],
  );
  assert.ok(owners.every((o) => s.active(o).pending === 0));
  assert.equal(s.get("SELECT count(distinct generation) n FROM requests WHERE state='settled'").n, 8);
});
