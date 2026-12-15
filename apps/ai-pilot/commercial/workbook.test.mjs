import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { inferenceFixture } from "./inference-fixture.mjs";
import { models } from "./offers.mjs";
import { localMetrics, metricText } from "./workbook.js";
import { workbookSelection } from "./workbook-turn.mjs";

function setup(name = "split_changes") {
  const f = inferenceFixture();
  f.options.tool = name;
  const input = {
    kind: "workbook", task: randomUUID(), budget: 50000, model: models[0],
    step: 0, period: f.s.active("a").id, operation: "step", text: "Tôi nên kiểm tra gì?",
  };
  const send = (patch = {}, owner = "a") => f.ai.work(owner, { ...input, ...patch }, async () => {});
  const start = async () => {
    const first = await send();
    return { step: 1, continuation: first.continuation, text: undefined,
      metrics: localMetrics(first.analysis, [-20, 0, 20]), approved: true };
  };
  return { ...f, input, send, start };
}

test("device tools compute signed offsets and top three absolute discrepancies without row data", () => {
  const values = [-20, 0, 20, -5, 10];
  assert.deepEqual(localMetrics("split_changes", values), [5, 2, 30, 2, 25]);
  assert.deepEqual(localMetrics("rank_gaps", values), [5, 4, 55, 20, 50]);
  assert.equal(localMetrics("other", values), undefined);
  for (const impossible of [[2, 2, 2, 2, 2], [5, 5, 400, 100, 101]])
    assert.equal(metricText("rank_gaps", impossible), undefined);
  for (const tool of ["split_changes", "rank_gaps"]) {
    for (const rows of [[0], [0, 0], [5], [-5, 5], values, Array(500).fill(1999999999998)])
      assert.ok(metricText(tool, localMetrics(tool, rows)));
    for (const invalid of [[3, 4, 44, 1, 4], [3, 0, 1, 0, 0], [501, 0, 0, 0, 0], [1, 1, 2e12, 0, 0]])
      assert.equal(metricText(tool, invalid), undefined);
  }
});

test("both provider decisions use the same task grant, only after approving the selected numeric result", async () => {
  for (const tool of ["split_changes", "rank_gaps"]) {
    const { calls, send, start, input, s } = setup(tool);
    await assert.rejects(send({ saveProgress: true }), /invalid_work/);
    await assert.rejects(send({ metrics: [] }), /invalid_work/);
    assert.equal(calls.length, 0);
    const next = await start();
    assert.equal(calls[0].body.messages.at(-1).content, input.text);
    assert.deepEqual(calls[0].body.tools.map((t) => t.function.name), ["split_changes", "rank_gaps"]);
    assert.equal(calls[0].body.tool_choice, "required");
    assert.equal(s.active("a").spent, 4);
    for (const patch of [{ approved: false }, { metrics: [1, 1, 3, 0, "private"] },
      { metrics: [...next.metrics, 5] }, { text: "changed" }, { saveProgress: true }])
      await assert.rejects(send({ ...next, ...patch }), /invalid_work/);
    await assert.rejects(send({ ...next, period: s.active("b").id }, "b"), /work_changed/);
    await assert.rejects(send({ ...next, budget: 150000 }), /work_changed/);
    assert.equal(calls.length, 1);
    const result = await send(next);
    assert.equal(result.cost, 8);
    assert.equal(result.pending, 0);
    assert.equal(result.done, true);
    const { messages, tools } = calls[1].body;
    assert.equal(tools, undefined);
    assert.equal(messages[2].tool_calls[0].function.name, tool);
    const approvedDisclosure = metricText(tool, next.metrics);
    assert.equal(approvedDisclosure, tool === "split_changes"
      ? "3 dòng · Cột thứ hai trừ cột đầu\n1 dòng tăng tổng cộng 20 · 1 dòng giảm tổng cộng 20\nKhông đổi 1 dòng · Chênh lệch ròng 0"
      : "3 dòng · Cột thứ hai trừ cột đầu\n2 dòng lệch · Tổng độ lệch tuyệt đối 40\nLệch lớn nhất 20 · Tổng 2 mức lệch tuyệt đối lớn nhất 40");
    assert.equal(messages[3].content, approvedDisclosure);
    assert.equal(messages[3].tool_call_id, messages[2].tool_calls[0].id);
    await assert.rejects(send(next), /work_changed/);
    assert.equal(calls.length, 2);
    assert.equal(s.active("a").spent, 8);
    assert.equal(s.active("b").spent, 0);
    assert.equal(s.get("SELECT count(*) n FROM ai_saved_work").n, 0);
  }
});

test("stop and pending charges each prevent the report from being dispatched", async () => {
  for (const pending of [true, false]) {
    const { send, start, options, calls } = setup();
    options.pending = pending;
    const next = await start();
    if (!pending) await send({ operation: "stop" });
    await assert.rejects(send(next), pending ? /pending_reconciliation/ : /work_changed/);
    assert.equal(calls.length, 1);
  }
});

test("only one argument-free workbook tool can reach the device", async () => {
  const good = { id: "call_1", type: "function", function: { name: "split_changes", arguments: "{}" } };
  for (const calls of [undefined, [], [good, good], [{ ...good, id: "" }],
    [{ ...good, function: { ...good.function, arguments: '{"column":"C"}' } }]])
    assert.throws(() => workbookSelection(calls), /tool_result/);
  const { send, calls, s } = setup("unsupported");
  await assert.rejects(send(), /tool_result/);
  await assert.rejects(send(), /work_changed/);
  assert.equal(calls.length, 1);
  assert.equal(s.active("a").spent, 4);
});

test("the approved English preview reaches the model unchanged, even if the next request changes language", async () => {
  for (const name of ["rank_gaps", "split_changes"]) {
    const { send, calls } = setup(name);
    await assert.rejects(send({ reportLanguage: "invalid" }), /invalid_work/);
    assert.equal(calls.length, 0);
    const first = await send({ reportLanguage: "en" });
    assert.match(first.reply, /changes|differences/);
    const metrics = localMetrics(name, [-4, 2, 8]);
    const preview = metricText(name, metrics, "en");
    assert.match(preview, /Rows: 3/);
    assert.match(preview, name === "rank_gaps" ? /Total absolute difference: 14/ : /Net change: 6/);
    await send({ step: 1, continuation: first.continuation, metrics, approved: true, text: undefined, reportLanguage: "vi" });
    assert.equal(calls[1].body.messages.at(-1).content, preview);
  }
});
