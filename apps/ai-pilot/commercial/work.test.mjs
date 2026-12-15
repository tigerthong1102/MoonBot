import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { inferenceFixture } from "./inference-fixture.mjs";
import { models } from "./offers.mjs";
const allow = async () => {};
function setup(kind = "team") {
  const f = inferenceFixture();
  const input = {
    task: randomUUID(),
    period: f.s.active("a").id,
    kind,
    budget: 50000,
    operation: "step",
    step: 0,
    text: "12\n33\n-4",
    model: models[0],
  };
  const step = (patch = {}, guard = allow) => f.ai.work("a", { ...input, ...patch }, guard);
  const next = async (patch = {}) => {
    const result = await step(patch);
    Object.assign(input, { step: result.steps, continuation: result.continuation });
    return result;
  };
  return { ...f, step, next, input };
}
test("explicit rejections preserve accounting and allow the same first and subsequent steps", async () => {
  const { options, s, next, step, calls } = setup();
  for (let n = 0; n < 2; n++) {
    options.reject = true;
    await assert.rejects(step(), /router_429/);
    assert.equal((await step({ operation: "status" })).steps, n);
    options.reject = false;
    assert.equal((await next()).steps, n + 1);
  }
  assert.equal(s.get("SELECT count(*) n FROM ai_rejected_steps").n, 2);
  assert.equal(s.get("SELECT count(*) n FROM requests").n, 4);
  assert.equal(calls.length, 4);
  assert.equal(s.current("a").spent, 8);
});
test("five distinct reviews and synthesis share one account, task, period and cost", async () => {
  const { s, next, input, step, calls } = setup();
  const roles = new Set();
  for (let n = 0; n < 6; n++) {
    const result = await next();
    roles.add(result.role);
    assert.equal(result.cost, (n + 1) * 4);
    assert.equal(result.done, n === 5);
  }
  assert.equal(roles.size, 6);
  assert.equal(calls.length, 6);
  assert.equal(s.active("a").spent, 24);
  assert.equal(s.active("b").spent, 0);
  assert.equal(JSON.parse(calls[5].body.messages[1].content).reviews.length, 5);
  assert.equal(s.get("SELECT COUNT(*) n FROM ai_steps WHERE task=?", input.task).n, 6);
  await assert.rejects(step(), /invalid_work/);
});
test("30 sequential turns keep bounded context and model authorization across rate windows", async () => {
  const { s, step, next, calls, input } = setup("chat");
  for (let n = 0; n < 30; n++) {
    if (n && n % 10 === 0) {
      await assert.rejects(step(), /rate_limit/);
      s.run("UPDATE requests SET created=created-61000");
    }
    await next({ model: models[n % 2], text: "turn " + n });
    assert.ok(calls[n].body.messages.length <= 10);
  }
  assert.equal(s.active("a").spent, 120);
  assert.equal(calls[1].body.messages[1].content, "turn 0");
  assert.equal(calls[1].body.model, models[1]);
  assert.equal(input.step, 30);
  await assert.rejects(step(), /invalid_work/);
});
test("five competing starts, duplicate step, crossed account, altered context, stop", async () => {
  const { s, ai, step, input, calls } = setup();
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => step()));
  const ok = results.filter((r) => r.status === "fulfilled");
  assert.equal(ok.length, 1);
  assert.equal(calls.length, 1);
  await assert.rejects(step(), /work_changed/);
  input.step = 1;
  input.continuation = ok[0].value.continuation;
  await assert.rejects(ai.work("b", input, allow));
  await assert.rejects(step({ continuation: "invalid" }), /work_changed/);
  await assert.rejects(step({ period: s.active("b").id }));
  await assert.rejects(step({ model: "other" }), /model_unavailable/);
  await assert.rejects(step({ budget: 50001 }));
  await step({ operation: "stop" });
  await assert.rejects(step(), /work_changed/);
  assert.equal(calls.length, 1);
});
test("unknown cost, interrupted dispatch and task ceiling prevent further paid calls", async () => {
  const { options, step, next, calls, s } = setup();
  await assert.rejects(step({ budget: 1 }), /task_budget/);
  assert.equal(s.get("SELECT count(*) n FROM requests").n, 0);
  options.pending = true;
  const hold = await next();
  assert.ok(hold.pending > 0);
  await assert.rejects(step(), /pending_reconciliation/);
  assert.equal(calls.length, 1);
  const other = setup();
  other.options.interrupt = true;
  await assert.rejects(other.step(), /timeout/);
  assert.ok((await other.step({ operation: "status" })).pending > 0);
  await assert.rejects(other.step(), /work_changed/);
  assert.equal(other.calls.length, 1);
});
test("only the requested integer column can be totaled, no model-selected external actions", async () => {
  const { next, step, calls } = setup("sheet");
  await assert.rejects(step({ text: "1\n=2+2" }), /invalid_column/);
  assert.match((await next()).reply, /Tổng 41/);
  await next({ text: "500" });
  assert.equal(JSON.parse(calls[1].body.messages[3].content).total, 41);
  const invalid = setup("sheet");
  invalid.options.tool = "unexpected";
  await assert.rejects(invalid.step(), /tool_result/);
  assert.equal(invalid.s.current("a").spent, 4);
});
test("streaming records one generation and one charge, incomplete stream holds until verified", async () => {
  const { ai, s, calls, input } = setup("chat");
  const parts = [];
  const r = await ai.work("a", input, allow, (t) => parts.push(t));
  assert.deepEqual(parts, ["Hello", "!"]);
  assert.equal(r.reply, "Hello!");
  assert.equal(r.cost, 4);
  assert.equal(calls.length, 1);
  assert.equal(s.current("a").pending, 0);
  const broken = setup("chat");
  broken.options.truncated = true;
  const started = Date.now();
  await assert.rejects(
    broken.ai.work("a", broken.input, allow, () => {}),
    /incomplete_stream/,
  );
  assert.ok(broken.s.current("a").pending > 0);
  const evidence = broken.s.get("SELECT * FROM ai_evidence");
  assert.equal(evidence.generation, broken.calls[0].id);
  const retry = broken.s.get("SELECT nextAt FROM ai_retries WHERE owner=? AND request=?", "a", evidence.request);
  assert.ok(retry.nextAt >= started + 60000);
  assert.ok(retry.nextAt <= Date.now() + 60000);
  await broken.ai.reconcile("a", evidence.request);
  assert.equal(broken.s.current("a").spent, 4);
  assert.equal(broken.s.current("a").pending, 0);
  assert.equal(broken.calls.length, 1);
});
test("late generation metadata unlocks only one next step via read-only polling", async () => {
  const { waitForSettlement } = await import("./work-ui.js");
  const { s, ai, next, options, step, calls } = setup();
  options.pending = true;
  const result = await next();
  let elapsed = 0;
  const totals = await waitForSettlement({
    result,
    active: { kind: "team", step: 1 },
    current: () => true,
    wait: async (ms) => {
      elapsed += ms;
      if (elapsed >= 110000) {
        options.pending = false;
        await ai.reconcile("a", s.get("SELECT request FROM ai_steps").request);
      }
    },
    status: () => step({ operation: "status" }),
    show: () => {},
    usd: String,
  });
  assert.equal(calls.length, 1);
  assert.equal(totals.pending, 0);
  assert.equal(totals.cost, 4);
  assert.equal((await next()).steps, 2);
  assert.equal(calls.length, 2);
});
test("stopping during the wait and exhausting the polling window never dispatch a paid call", async () => {
  const { waitForSettlement } = await import("./work-ui.js");
  for (const stop of [true, false]) {
    let current = true,
      reads = 0;
    const result = { pending: 1000 };
    const totals = await waitForSettlement({
      result,
      active: { kind: "team", step: 1 },
      current: () => current,
      show: () => {},
      usd: String,
      wait: async () => {
        current = !stop;
      },
      status: async () => {
        reads++;
        return result;
      },
    });
    assert.equal(reads, stop ? 0 : 32);
    assert.equal(totals.pending, 1000);
  }
});

test("a long chat turn retains the last pair and refuses an oversized follow-up before charging", async () => {
  const { next, calls, options } = setup("chat");
  options.reply = "y".repeat(1900);
  await next({ text: "x".repeat(5600) });
  await assert.rejects(next({ text: "z".repeat(6000) }), /invalid_work/);
  assert.equal(calls.length, 1);
  await next({ text: "Tóm tắt lại" });
  assert.equal(calls[1].body.messages[1].content, "x".repeat(5600));
  assert.equal(calls[1].body.messages[2].content, options.reply);
});
test("team input must fit synthesis before first charge, including escaped and multibyte reviews", async () => {
  const { next, calls, options } = setup();
  await assert.rejects(next({ text: '"A",'.repeat(1500) }), /invalid_work/);
  assert.equal(calls.length, 0);
  options.reply = '😀"'.repeat(250);
  for (let i = 0; i < 6; i++) await next({ text: "x".repeat(6000) });
  assert.equal(calls.length, 6);
  const reviews = JSON.parse(calls[5].body.messages[1].content).reviews;
  assert.equal(reviews.length, 5);
  assert.ok(reviews.every((r) => r.analysis.length && options.reply.startsWith(r.analysis)));
});

test("manual work without a task limit is still metered and bound to its original choice", async () => {
  const { next, step, input, s } = setup("chat");
  delete input.budget;
  await next();
  await assert.rejects(step({ budget: 50000 }), /work_changed/);
  await assert.rejects(step({ budget: 0 }), /invalid_work/);
  await next({ budget: null });
  assert.equal(s.active("a").spent, 8);
  const capped = setup("chat");
  await capped.next({ budget: 1000000 });
  await assert.rejects(capped.step({ budget: null }), /work_changed/);
});

test("invalid amounts and missing memory approvals never become uncapped jobs", async () => {
  const { step, calls } = setup("chat");
  for (const budget of [0, -1, 0.5, "", "10", false, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(step({ budget }), /invalid_work/);
  await assert.rejects(step({ kind: "memory", approved: true, budget: null }), /invalid_work/);
  assert.equal(calls.length, 0);
});
