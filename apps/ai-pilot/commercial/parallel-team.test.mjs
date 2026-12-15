import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inferenceFixture } from "./inference-fixture.mjs";
import { fixture } from "./paddle-fixture.mjs";
import { models } from "./offers.mjs";
import { plans } from "./catalog.mjs";

async function setup(t, limit = 5, capacity = 5) {
  const { s, b, t: txn } = fixture(plans[2]);
  t.after(() => s.db.close());
  const f = inferenceFixture(s, undefined, false, undefined, () => capacity);
  const items = s.catalog.read().plans;
  assert.equal(items[2].concurrency, 1);
  items[2].concurrency = limit;
  s.catalog.publish("admin", 1, items);
  await b.checkout("buyer", "buyer@example.org", "ultra", async () => {}, 2);
  await b.reconcile(txn.id);
  const input = {
    task: randomUUID(),
    period: s.active("buyer").id,
    model: models[0],
    kind: "team",
    operation: "step",
    step: 0,
    text: "Review this launch",
    budget: 100000,
    parallel: true,
  };
  const run = (patch = {}, auth = async () => {}) => f.ai.work("buyer", { ...input, ...patch }, auth);
  return { ...f, input, run };
}

test("five simultaneous reviewers share one paid account and one aggregate cap before coordination", async (t) => {
  const { s, keys, options, calls, input, run, draft } = await setup(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let active = 0;
  options.dispatch = async (_, key, body) => {
    const { id } = calls.find((c) => c.body === body && c.key === key);
    if (++active === 5) started.resolve();
    await release.promise;
    active--;
    return {
      id,
      model: body.model,
      usage: { cost: 0.0000033 },
      choices: [{ message: { content: "Review " + id.slice(-4) } }],
    };
  };
  const running = run();
  try {
    await Promise.race([started.promise, running.then(() => assert.fail("expected overlapping reviews"))]);
    assert.equal(active, 5);
    assert.equal(keys.length, 1);
    const held = s.active("buyer");
    assert.ok(held.pending > 0 && held.pending === held.spent && held.pending <= input.budget);
    assert.equal(
      s.get("SELECT count(DISTINCT role) n FROM ai_steps WHERE owner='buyer' AND task=?", input.task).n,
      5,
    );
    await assert.rejects(draft("buyer"), /pending_reconciliation/);
    await assert.rejects(run(), /work_changed/);
    assert.equal(calls.length, 5);
  } finally {
    release.resolve();
  }
  const group = await running;
  assert.equal(group.pending, 0);
  assert.equal(group.cost, 20);
  assert.deepEqual(
    group.reviews.map((r) => r.role),
    ["chief", "salesDesk", "finance", "growth", "operations"],
  );
  const coordination = { step: 5, continuation: group.continuation };
  const last = await run(coordination);
  assert.equal(last.done, true);
  assert.equal(last.role, "coordinator");
  assert.equal(last.cost, 24);
  assert.equal(s.active("buyer").spent, 24);
  await assert.rejects(run(coordination), /work_changed/);
  assert.equal(calls.length, 6);
});

test("commercial parallel review is opt-in, checks capacity and requires headroom before dispatch", async (t) => {
  const low = await setup(t, 1);
  await assert.rejects(low.run(), /team_capacity/);
  const busy = await setup(t, 5, 4);
  await assert.rejects(busy.run(), /opc_busy/);
  const f = await setup(t);
  await assert.rejects(f.run({ budget: 50000 }), /task_budget/);
  await assert.rejects(f.run({ saveProgress: true }), /invalid_work/);
  f.s.run("UPDATE ai_periods SET ceiling=50000");
  await assert.rejects(f.run(), /allowance_exhausted/);
  await assert.rejects(f.run({ budget: null }), /allowance_exhausted/);
  for (const sample of [low, busy, f]) {
    assert.equal(sample.keys.length, 0);
    assert.equal(sample.calls.length, 0);
    assert.equal(sample.s.active("buyer").spent, 0);
  }
});

test("delayed receipts block coordination while keeping each full hold", async (t) => {
  const { s, ai, options, calls, run } = await setup(t);
  options.pending = true;
  const group = await run();
  assert.equal(group.steps, 5);
  assert.ok(group.pending > 0);
  const next = { step: 5, continuation: group.continuation };
  await assert.rejects(run(next), /pending_reconciliation/);
  assert.equal(calls.length, 5);
  options.pending = false;
  for (const { request } of s.all("SELECT request FROM ai_steps")) await ai.reconcile("buyer", request);
  assert.equal((await run(next)).cost, 24);
  assert.equal(calls.length, 6);
});

test("a provider interruption stops the remaining work and never replays an uncertain review", async (t) => {
  const { s, options, calls, run } = await setup(t);
  options.interrupt = true;
  const result = await run();
  assert.ok(result.stopped && result.done);
  assert.ok(result.pending > 0);
  const n = calls.length;
  await assert.rejects(run(), /work_changed/);
  assert.equal(calls.length, n);
  assert.equal(s.active("buyer").pending, result.pending);
});

test("a second device can stop a running team without losing the five reservations", async (t) => {
  const { s, options, calls, run } = await setup(t);
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  options.dispatch = async (_, key, body) => {
    if (calls.length === 5) started.resolve();
    const { id } = calls.find((c) => c.key === key && c.body === body);
    await release.promise;
    return {
      id,
      model: body.model,
      usage: { cost: 0.0000033 },
      choices: [{ message: { content: "Review" } }],
    };
  };
  const running = run();
  try {
    await Promise.race([started.promise, running.then(() => assert.fail("not started"))]);
    const stopped = await run({ operation: "stop" });
    assert.equal(stopped.stopped, true);
    assert.ok(stopped.pending > 0);
  } finally {
    release.resolve();
  }
  const group = await running;
  assert.ok(group.stopped && group.done && !group.continuation);
  assert.equal(s.active("buyer").spent, 20);
  assert.equal(s.active("buyer").pending, 0);
  await assert.rejects(run({ parallel: false }), /work_changed/);
  assert.equal(calls.length, 5);
});

test("one thousand competing starts cannot duplicate dispatch or reserve the last budget twice", async (t) => {
  const { s, run, calls, keys } = await setup(t);
  const attempts = await Promise.allSettled(Array.from({ length: 1000 }, () => run()));
  assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
  assert.ok(
    attempts.every(
      (r) =>
        r.status === "fulfilled" || r.reason.message === "opc_busy" || r.reason.message === "work_changed",
    ),
  );
  assert.equal(keys.length, 1);
  assert.equal(calls.length, 5);
  assert.equal(s.active("buyer").spent, 20);
  assert.equal(s.active("buyer").pending, 0);
});

test("five paid reviews with nested JSON escapes still fit one final coordinator request", async (t) => {
  for (const token of ['"', "\\", "💼\n\""]) {
    const { s, calls, options, run } = await setup(t);
    const text = '"'.repeat(2000);
    options.reply = token.repeat(500);
    const group = await run({ text });
    assert.equal(group.cost, 20);
    assert.equal(group.reviews.length, 5);
    assert.equal(calls.length, 5);
    const finish = { step: 5, continuation: group.continuation };
    options.reply = "Combined report";
    const result = await run(finish);
    assert.equal(result.done, true);
    assert.equal(result.reply, "Combined report");
    const { messages } = calls[5].body;
    assert.ok(Buffer.byteLength(JSON.stringify({ messages })) <= 13000);
    const input = JSON.parse(messages.at(-1).content);
    assert.equal(input.brief, text);
    assert.deepEqual(input.reviews.map(r => r.role), group.reviews.map(r => r.role));
    for (const review of input.reviews) {
      assert.ok(review.analysis.length > 0 && review.analysis.isWellFormed());
      assert.ok(token.repeat(500).startsWith(review.analysis));
    }
    await assert.rejects(run(finish), /work_changed/);
    assert.equal(calls.length, 6);
    assert.equal(s.active("buyer").spent, 24);
    assert.equal(s.active("buyer").pending, 0);
  }
});

test("parallel reviews can draw on the grant without an additional task cap", async (t) => {
  const { run, calls } = await setup(t);
  const r = await run({ budget: null });
  assert.equal(calls.length, 5);
  assert.equal(r.steps, 5);
});
