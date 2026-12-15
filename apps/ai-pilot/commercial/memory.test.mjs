import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { inferenceFixture } from "./inference-fixture.mjs";
import { models } from "./offers.mjs";

function start(t) {
  const fixture = inferenceFixture();
  const { ai, s } = fixture;
  t.after(() => s.db.close());
  const input = {
    operation: "step", kind: "memory", step: 0, period: s.active("a").id, task: randomUUID(),
    model: models[0], text: "Tôi thích nhận báo cáo vào thứ Sáu.", budget: 50000, approved: true,
  };
  const send = (patch = {}, owner = "a") => ai.work(owner, { ...input, ...patch }, async () => {});
  return { ...fixture, send, input };
}

test("one approved memory extraction bills only its owner, with neither a continuation nor saved content", async (t) => {
  const { s, calls, input, send } = start(t);
  const result = await send();
  assert.equal(result.role, "memory");
  assert.equal(result.done, true);
  assert.equal(result.continuation, undefined);
  assert.equal(result.cost, 4);
  assert.equal(result.pending, 0);
  assert.equal(s.active("a").spent, 4);
  assert.equal(s.active("b").spent, 0);
  assert.equal(calls.length, 1);
  const { messages, tools } = calls[0].body;
  assert.equal(tools, undefined);
  assert.equal(messages.length, 2);
  assert.match(messages[0].content, /memory note/);
  assert.equal(messages[1].content, input.text);
  assert.equal(s.get("SELECT count(*) n FROM ai_saved_work").n, 0);
  assert.equal(s.get("SELECT count(*) n FROM ai_saved_result").n, 0);
  assert.equal(s.get("SELECT kind FROM ai_work WHERE task=?", input.task).kind, "memory");
  assert.equal(s.get("SELECT role FROM ai_steps WHERE task=?", input.task).role, "memory");
  await assert.rejects(send(), /work_changed/);
  await assert.rejects(send({ step: 1 }), /invalid_work/);
  assert.equal(calls.length, 1);
});

test("memory has no implicit approval, automatic retention or budget fallback", async (t) => {
  const { s, calls, send } = start(t);
  for (const change of [{ approved: undefined }, { approved: 1 }, { saveProgress: true }, { parallel: true }, { continuation: "old" }, { text: "😀".repeat(1501) }])
    await assert.rejects(send(change), /invalid_work/);
  await assert.rejects(send({}, "b"), /period_changed/);
  await assert.rejects(send({ budget: 1 }), /task_budget/);
  assert.equal(calls.length, 0);
  assert.equal(s.active("a").spent, 0);
  assert.equal(s.get("SELECT count(*) n FROM ai_steps").n, 0);
});

test("a pending memory receipt keeps the reservation and prevents duplicate dispatch", async (t) => {
  const { options, s, calls, send } = start(t);
  options.pending = true;
  const result = await send();
  assert.ok(result.pending > 0);
  assert.equal(s.active("a").pending, result.pending);
  await assert.rejects(send(), /work_changed/);
  assert.equal((await send({ operation: "status" })).pending, result.pending);
  assert.equal(calls.length, 1);
});
