import { randomUUID, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { inferenceFixture } from "./inference-fixture.mjs";
import { workEngine } from "./work.mjs";
import { consumption } from "./consumption.mjs";
const allow = async () => {};
function fixture(t, kind = "chat", master) {
  const f = inferenceFixture(undefined, master);
  t.after(() => f.s.db.close());
  const job = {
    task: randomUUID(),
    period: f.s.active("a").id,
    kind,
    budget: 50000,
    model: f.s.catalog.read().plans[0].models[0],
    text: "30\n120\n90",
    step: 0,
    saveProgress: true,
  };
  const op = (operation, extra = {}) => f.ai.work("a", { ...job, operation, ...extra }, allow);
  return { ...f, op, job };
}
test("progress is opt-in at first reservation only and hidden from recent by default", async (t) => {
  const { op, s } = fixture(t);
  const r = await op("step", { saveProgress: false });
  await op("step", { step: 1, continuation: r.continuation });
  assert.deepEqual((await op("recent")).jobs, []);
  assert.equal(s.get("select count(*) n from ai_saved_result").n, 0);
  await assert.rejects(op("restore"), /work_changed/);
});
test("resume on companion uses original task and allowance without replaying a billed step", async (t) => {
  const { op, job, s, ai, calls } = fixture(t, "sheet");
  const one = await op("step");
  const mobile = consumption(s, ai, ["a", "b"]);
  const invoke = (owner, patch) => mobile.work(owner, { ...job, account: owner, ...patch }, allow);
  const list = await invoke("a", { operation: "recent" });
  assert.equal(list.jobs[0].steps, 1);
  assert.ok(!JSON.stringify(list).includes("120\\n90"));
  const restored = await invoke("a", { operation: "restore" });
  assert.equal(restored.log[0].question, job.text);
  assert.equal(restored.continuation, one.continuation);
  assert.ok(!Buffer.from(s.get("SELECT content FROM ai_saved_result").content).includes("120"));
  assert.equal(calls.length, 1);
  await assert.rejects(invoke("b", { operation: "restore", period: s.active("b").id }), /work_changed/);
  await assert.rejects(invoke("a", { operation: "restore", budget: 70000 }), /work_changed/);
  const next = { step: 1, continuation: restored.continuation, operation: "step" };
  const results = await Promise.allSettled([invoke("a", next), invoke("a", next)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const last = await op("restore");
  assert.equal(last.done, true);
  assert.equal(last.log.length, 2);
  assert.equal(last.cost, 8);
  assert.equal(calls.length, 2);
  assert.equal(s.active("a").spent, 8);
});
test("deletion disables old continuations, removes encrypted output and keeps billing", async (t) => {
  const { op, s, calls } = fixture(t, "team");
  const first = await op("step");
  await op("forget");
  assert.equal(s.get("SELECT COUNT(*) n FROM ai_saved_result").n, 0);
  await assert.rejects(op("restore"), /work_changed/);
  await assert.rejects(op("step", { step: 1, continuation: first.continuation }), /work_changed/);
  assert.equal((await op("status")).cost, 4);
  assert.equal(calls.length, 1);
});
test("expiry, a wrong key or period, revoked session and frozen entitlement prevent recovery", async (t) => {
  const { op, s, ai, job } = fixture(t);
  await op("step");
  const other = workEngine(s, randomBytes(32), () => assert.fail());
  await assert.rejects(other("a", { ...job, operation: "restore" }, allow), /work_changed/);
  await assert.rejects(op("restore", { period: "different" }), /work_changed/);
  await assert.rejects(
    ai.work("a", { ...job, operation: "restore" }, async () => {
      throw Error("signed_out");
    }),
    /signed_out/,
  );
  s.run("UPDATE ai_periods SET frozen=1");
  await assert.rejects(op("restore"), /no_active_period/);
  s.run("UPDATE ai_periods SET frozen=0");
  s.run("UPDATE ai_saved_work SET expires=0");
  await assert.rejects(op("restore"), /work_changed/);
  ai.work.prune();
  assert.equal(s.get("SELECT count(*) n FROM ai_saved_result").n, 0);
  assert.equal(s.active("a").spent, 4);
});
test("interrupted step stays held and cannot be rerun after recovery", async (t) => {
  const { options, op, calls } = fixture(t);
  options.interrupt = true;
  await assert.rejects(op("step"), /timeout/);
  const state = await op("restore");
  assert.equal(state.incomplete, true);
  assert.equal(state.done, true);
  assert.ok(state.pending);
  assert.equal(state.continuation, undefined);
  await assert.rejects(op("step"), /work_changed/);
  assert.equal(calls.length, 1);
});
test("deleting while a provider runs prevents a late result from recreating a copy", async (t) => {
  const { options, op, s, calls } = fixture(t);
  options.dispatch = async () => {
    await op("forget");
    return {
      id: calls[0].id,
      model: calls[0].body.model,
      usage: { cost: 0.0000033 },
      choices: [{ message: { content: "test" } }],
    };
  };
  assert.ok((await op("step")).done);
  assert.equal(s.get("SELECT count(*) n FROM ai_saved_result").n, 0);
  assert.equal(s.active("a").spent, 4);
});

test("a restarted ledger can open a saved step without contacting any provider", async (t) => {
  const { backup } = await import("node:sqlite");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { periods } = await import("./periods.mjs");
  const { Ledger } = await import("../ledger.mjs");
  const key = randomBytes(32);
  const { s, job, op } = fixture(t, "team", key);
  const first = await op("step");
  const dir = mkdtempSync(join(tmpdir(), "commercial-restore-"));
  const db = join(dir, "saved.sqlite");
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  await backup(s.db, db);
  const store = periods(new Ledger(db), "sandbox");
  try {
    const restart = workEngine(store, key, () => assert.fail("no provider call on open"));
    const opened = await restart("a", { ...job, operation: "restore" }, allow);
    assert.equal(opened.continuation, first.continuation);
    assert.equal(opened.log.length, 1);
    assert.equal(store.active("a").spent, first.cost);
  } finally {
    store.db.close();
  }
});

test("a resumed sheet keeps the original report language and totals even on a different device", async (t) => {
  const { op, calls } = fixture(t, "sheet");
  const first = await op("step", { reportLanguage: "en" });
  assert.match(first.reply, /Rows 3 · Total 240 · Minimum 30 · Maximum 120/);
  const saved = await op("restore");
  assert.equal(saved.log[0].reply, first.reply);
  const end = await op("step", {
    step: saved.steps, continuation: saved.continuation, text: "999", reportLanguage: "vi",
  });
  assert.equal(calls.length, 2);
  assert.equal(end.cost, 8);
  const messages = calls[1].body.messages;
  assert.match(messages[0].content, /English management report/);
  assert.match(messages.at(-1).content, /selected column/);
  assert.equal(JSON.parse(messages[3].content).total, 240);
});

test("an unsupported report language cannot be forwarded to the model", async (t) => {
  const { op, calls } = fixture(t, "sheet");
  await assert.rejects(op("step", { reportLanguage: "fr" }), /invalid_work/);
  assert.equal(calls.length, 0);
  await op("step");
  const saved = await op("restore");
  await op("step", { step: saved.steps, continuation: saved.continuation, reportLanguage: "en" });
  assert.match(calls[1].body.messages[0].content, /Vietnamese management report/);
});

test("saved work with no per-task cap restores without inventing a zero dollar limit", async (t) => {
  const { op, job } = fixture(t);
  job.budget = null;
  await op("step");
  assert.equal((await op("recent")).jobs[0].budget, null);
  const restored = await op("restore");
  assert.equal((await op("step", { step: 1, continuation: restored.continuation })).steps, 2);
});
