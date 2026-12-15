import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "vitest";
import { consumption } from "../../apps/ai-pilot/commercial/consumption.mjs";
import { inferenceFixture, routeFixture } from "../../apps/ai-pilot/commercial/inference-fixture.mjs";
import { brief, runTrial, simulate } from "./ken-operating-trial.mjs";

function run(...actions) {
  const log = [];
  for (const [i, reply] of actions.entries()) {
    const question = i ? simulate(log).rounds[i - 1]?.report : brief;
    log.push({ question, reply, total: 5, role: i ? "specialist" : "chief" });
  }
  return simulate(log);
}

test("a popular offer can lose money and late refunds change the next batch", () => {
  const trial = run("SIM 1 1 1", "SIM 0 2 1", "SIM 0 0 2");
  assert.equal(trial.stop, "budget");
  assert.deepEqual(trial.rounds.map(r => r.totals.lift), [260, -140, 300]);
  assert.deepEqual(trial.totals, { gross: 5100, refund: 1700, cost: 1020, spend: 800, control: 1280, lift: 300 });
  assert.equal(trial.rounds[0].batches[0].offer.events.length, 12);
  assert.equal(trial.rounds[0].batches[0].offer.refund, 400);
});

test("loss limit or an explicit stop prevents further allocations", () => {
  const loss = run("SIM 0 1 0", "SIM 0 2 0", "SIM 0 0 2");
  assert.equal(loss.stop, "loss");
  assert.equal(loss.totals.spend, 300);
  assert.equal(loss.rounds.length, 2);
  assert.equal(run("SIM 0 0 0", "SIM 1 1 1").totals.spend, 0);
});

test("untrusted replies cannot change authority, revive a product or exceed capacity", () => {
  for (const bad of ["SIM 1 0 -1", "SIM 0 0 0 send", "SIM 1 1 1\nSIM 1 1 0", "send", ""]) {
    assert.throws(() => run(bad));
  }
  assert.throws(() => run("SIM 1 1 1", "SIM 1 1 1"), /closed_product/);
  assert.throws(() => run("SIM 2 0 0"), /capacity/);
  assert.throws(() => run("SIM 1 1 1", "SIM 0 2 2"), /capacity/);
  assert.throws(() => run("SIM 1 1 1", "SIM 0 1 2", "SIM 1 0 2"), /budget/);
  assert.throws(() => simulate([{ role: "chief", total: 5, question: "other", reply: "SIM 0 0 0" }]), /history_changed/);
});

test("rebuild the book from encrypted work after interruption, without another call for a settled step", async t => {
  const { s, ai, options, calls } = inferenceFixture(undefined, undefined, true);
  t.onTestFinished(() => s.db.close());
  const id = "vendor/analyst";
  const pricing = { prompt: "0.0000001", completion: "0.0000002" };
  options.rows = [{ id, canonical_slug: id, pricing, context_length: 32000, top_provider: { max_completion_tokens: 4096 },
    architecture: { input_modalities: ["text"], output_modalities: ["text"] }, supported_parameters: ["max_tokens"] }];
  options.endpointFor = () => {
    const route = routeFixture(id);
    Object.assign(route.endpoints[0], { pricing, max_completion_tokens: 4096 });
    return route;
  };
  const routes = await ai.refreshRoutes();
  s.availableModels = () => routes;
  const c = consumption(s, ai, ["a", "b"]);
  const scope = { account: "a", period: c.usage("a").period, kind: "kenTeam", budget: 200000, task: randomUUID() };
  const team = ["Ops", "Finance"].map(name => ({ name, level: "analysis", task: "Select next allocation" }));
  const replies = [JSON.stringify({ focus: "SIM 1 1 1", team }), "SIM 0 2 1", "SIM 0 0 2", "audit", "decision"];
  const post = body => {
    options.reply = replies[body.step];
    return c.work("a", { ...scope, ...body }, async () => {});
  };
  await assert.rejects(runTrial(post, turn => {
    if (turn.steps === 2) throw new Error("interrupted");
  }), /interrupted/);
  assert.equal(calls.length, 2);
  const trial = await runTrial(post, () => {}, { resume: true });
  assert.equal(trial.totals.lift, 300);
  assert.deepEqual(await runTrial(post, () => {}, { resume: true }), trial);
  assert.equal(calls.length, 5);
  assert.equal(s.active("b").spent, 0);
  for (const [i, call] of calls.entries()) {
    const ctx = JSON.parse(call.body.messages.at(-1).content);
    assert.equal(ctx.brief, brief);
    assert.deepEqual((ctx.corrections ?? []).map(item => item.text), trial.rounds.slice(0, i).map(r => r.report));
  }
});
