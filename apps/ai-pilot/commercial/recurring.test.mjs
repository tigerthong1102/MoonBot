import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { recurring } from "./recurring.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
async function setup(runs = 2) {
  const f = inferenceFixture(),
    { ai, s } = f;
  const master = randomBytes(32);
  const config = { owners: ["a", "b", "c"] };
  const proof = {
    issue: async () => ({ proof: "qa-proof", expiresAt: Date.now() + 7 * 86400000 }),
    check: async (receipt, owner) => owner === "a" && receipt === "qa-proof",
  };
  const create = () => recurring(s, ai, config, master, proof);
  const jobs = create(),
    edit = (data, owner = "a") => jobs.edit(owner, data, "test", async () => {});
  const request = {
    model: "openai/gpt-4.1-mini",
    prompt: "QA daily priorities",
    runs,
    period: s.active("a").id,
    time: "09:00",
    timeZone: "Asia/Ho_Chi_Minh",
  };
  const quote = await edit({ ...request, operation: "quote" });
  const enable = {
    ...request,
    ...quote,
    operation: "enable",
    id: randomUUID(),
    consent: "schedule-commercial-ai",
  };
  const due = () => s.run("UPDATE ai_schedules SET nextAt=?", Date.now());
  return { ...f, proof, create, jobs, edit, enable, due };
}
test("a restart before model discovery refreshes charges the consented period exactly once", async () => {
  const { s, calls, create, edit, enable, due } = await setup();
  await assert.rejects(edit({ ...enable, consent: "schedule-managed-ai" }));
  await assert.rejects(edit({ ...enable, runs: 3 }));
  await edit(enable);
  const stored = s.get("SELECT * FROM ai_schedules");
  assert.notEqual(stored.prompt, enable.prompt);
  assert.ok(!stored.issuerProof.includes("qa-proof"));
  assert.equal((await edit({ operation: "list" }, "b")).schedules.length, 0);
  due();
  s.availableModels = () => [];
  const restarted = create();
  await Promise.all([restarted.tick(), restarted.tick()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.messages[1].content, enable.prompt);
  assert.equal(calls[0].body.model, "openai/gpt-4.1-mini");
  assert.equal(s.current("a").spent, 4);
  assert.equal(s.current("b").spent, 0);
  const result = await edit({ operation: "list" });
  assert.equal(result.runs[0].status, "completed");
  assert.equal(result.runs[0].output, "Draft");
  assert.notEqual(s.get("SELECT output FROM ai_schedule_runs").output, "Draft");
});
test("commercial routine stops on revoked proof, grant freeze, budget pause or revoked schedule", async () => {
  for (const reason of ["proof", "grant", "limit", "revoke", "pause"]) {
    const { s, calls, edit, jobs, proof, enable, due } = await setup();
    await edit(enable);
    due();
    if (reason === "proof") proof.check = async () => false;
    if (reason === "grant") s.run("UPDATE ai_periods SET frozen=1");
    if (reason === "limit") s.run("UPDATE ai_periods SET ceiling=1");
    if (reason === "revoke") await edit({ operation: "revoke", id: enable.id, version: 1 });
    if (reason === "pause") s.run("UPDATE ai_controls SET paused=1 WHERE scope='inference'");
    await jobs.tick();
    assert.equal(calls.length, 0);
    assert.equal(s.current("a").spent, 0);
  }
});
test("truncated routine is charged once and never presented as completed", async () => {
  const { s, calls, edit, jobs, options, enable, due } = await setup();
  options.truncated = true;
  await edit(enable);
  due();
  await jobs.tick();
  await jobs.tick();
  assert.equal(calls.length, 1);
  assert.equal(s.current("a").spent, 4);
  const result = await edit({ operation: "list" });
  assert.notEqual(result.runs[0].status, "completed");
  assert.equal(result.runs[0].output, null);
});
test("a whitespace-only provider response cannot become completed ciphertext", async () => {
  const { s, options, edit, jobs, enable, due } = await setup();
  options.reply = "  \n ";
  await edit(enable);
  due();
  await jobs.tick();
  const [row] = (await edit({ operation: "list" })).runs;
  assert.equal(row.status, "incomplete");
  assert.equal(row.output, null);
  assert.equal(s.current("a").spent, 4);
});

test("Luna schedules pin the quote through restart, skip unavailable routes and never substitute", async () => {
  const { fixture } = await import("./paddle-fixture.mjs");
  const { s, b, t } = fixture();
  const luna = "openai/gpt-6-luna";
  const mini = "openai/gpt-4.1-mini";
  const { plans } = s.catalog.read();
  plans[0].models = [luna, mini];
  s.catalog.publish("founder", 1, plans);
  const allow = async () => {};
  await b.checkout("buyer", "buyer@example.org", "plus", allow, 2);
  await b.reconcile(t.id);
  const { ai, calls } = inferenceFixture(s);
  const config = { owners: ["buyer"], managedModels: [mini, luna] };
  const master = randomBytes(32);
  const create = () => recurring(s, ai, config, master, {
    issue: async () => ({ proof: "fixture", expiresAt: Date.now() + 7 * 86400000 }),
    check: async () => true,
  });
  const jobs = create();
  const edit = (data) => jobs.edit("buyer", data, "fixture", allow);
  const request = {
    operation: "quote", prompt: "Review the inventory", runs: 2, model: luna,
    period: s.active("buyer").id, time: "09:00", timeZone: "Asia/Ho_Chi_Minh",
  };
  s.availableModels = () => [mini];
  await assert.rejects(edit(request), /model_unavailable/);
  s.availableModels = () => [mini, luna];
  const quote = await edit(request);
  assert.equal(quote.model, luna);
  const enable = { ...request, ...quote, operation: "enable", id: randomUUID(), consent: "schedule-commercial-ai" };
  await assert.rejects(edit({ ...enable, model: mini }), /routine_changed/);
  await edit(enable);
  assert.equal((await edit({ operation: "list" })).schedules[0].model, luna);
  const due = () => s.run("UPDATE ai_schedules SET nextAt=?", Date.now());
  due();
  await create().tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, luna);
  assert.equal(s.current("buyer").spent, 4);
  config.managedModels = [mini];
  s.availableModels = () => [mini];
  due();
  await create().tick();
  assert.equal(calls.length, 1);
  assert.equal(s.current("buyer").spent, 4);
});

async function checkScheduledPriceIncrease(coldCache) {
  const { s, ai, calls, options } = inferenceFixture(undefined, undefined, true);
  const model = "openai/gpt-6.3-astra";
  const pricing = { prompt: "0.000008", completion: "0.00004" };
  options.rows = [{ id: model, canonical_slug: model + "-v2", context_length: 32000, pricing,
    architecture: { input_modalities: ["text"], output_modalities: ["text"] }, supported_parameters: ["max_tokens"] }];
  const { routeFixture } = await import("./inference-fixture.mjs");
  options.endpoint = routeFixture(model);
  options.endpoint.endpoints[0].pricing = pricing;
  const routes = await ai.refreshRoutes();
  s.availableModels = () => routes;
  const key = randomBytes(32);
  const create = () => recurring(s, ai, { owners: ["a"] }, key, {
    issue: async () => ({ proof: "qa", expiresAt: Date.now() + 7 * 86400000 }),
    check: async () => true,
  });
  const jobs = create();
  const edit = data => jobs.edit("a", data, "fixture", async () => {});
  const request = { operation: "quote", prompt: "Draft a daily recap", runs: 2, period: s.active("a").id,
    time: "09:00", timeZone: "Asia/Ho_Chi_Minh" };
  await assert.rejects(edit(request), /model_unavailable/);
  const quote = await edit({ ...request, model });
  assert.ok(quote.perRunMicros > 16536);
  await edit({ ...request, ...quote, operation: "enable", id: randomUUID(), consent: "schedule-commercial-ai" });
  const due = () => s.run("UPDATE ai_schedules SET nextAt=?", Date.now());
  if (coldCache) {
    s.availableModels = () => [];
    const active = options.rows;
    options.rows = [];
    await ai.refreshRoutes();
    options.rows = active;
  }
  due();
  await create().tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, model);
  pricing.completion = "0.00015";
  due();
  await create().tick();
  assert.equal(calls.length, 1);
  assert.equal(s.active("a").spent, 4);
  assert.equal(s.active("b").spent, 0);
  const { schedules: [job], runs } = await edit({ operation: "list" });
  assert.equal(job.active, 0);
  assert.equal(s.active("a").pending, 0);
  assert.equal(job.pauseReason, "quote_paused");
  assert.equal(job.remaining, 1);
  assert.equal(runs[0].status, "quote_paused");
  assert.equal(s.get("SELECT count(*) n FROM requests").n, 1);
}

test("a scheduled price increase preserves work before the next catalog refresh", () => checkScheduledPriceIncrease(false));
test("a scheduled price increase preserves work after a cold start", () => checkScheduledPriceIncrease(true));

test("an unfunded run preserves the remaining work and cannot restart without fresh approval", async () => {
  const { s, calls, create, edit, enable, due } = await setup();
  await edit(enable);
  s.run("UPDATE ai_periods SET ceiling=1");
  due();
  await Promise.all([create().tick(), create().tick()]);
  const list = () => create().edit("a", { operation: "list" }, "test", async () => {});
  const { schedules: [job], runs } = await list();
  assert.equal(job.active, 0);
  assert.equal(job.remaining, 2);
  assert.equal(job.pauseReason, "budget_paused");
  assert.equal(job.prompt, enable.prompt);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "budget_paused");
  assert.equal(s.current("a").spent, 0);
  assert.equal(s.get("SELECT count(*) n FROM requests").n, 0);
  assert.deepEqual((await edit({ operation: "list" }, "b")).schedules, []);
  s.run("UPDATE ai_periods SET ceiling=NULL");
  due();
  assert.equal(await create().tick(), false);
  assert.equal(calls.length, 0);
  await assert.rejects(edit(enable), /routine_changed/);
  const quote = await edit({ ...enable, operation: "quote" });
  await edit({ ...enable, ...quote, id: randomUUID() });
  due();
  await create().tick();
  assert.equal(calls.length, 1);
  assert.equal(s.current("a").spent, 4);
  assert.equal((await list()).schedules.find(row => row.id === job.id).active, 0);
});

test("a completed result survives a later budget stop with no second charge", async () => {
  const { s, calls, jobs, edit, enable, due } = await setup();
  await edit(enable);
  due();
  await jobs.tick();
  const first = (await edit({ operation: "list" })).runs[0];
  assert.equal(first.status, "completed");
  s.run("UPDATE ai_periods SET ceiling=4");
  s.run("UPDATE ai_schedules SET nextAt=?", first.due + 1);
  await jobs.tick();
  const { schedules: [job], runs } = await edit({ operation: "list" });
  assert.equal(job.remaining, 1);
  assert.equal(job.active, 0);
  assert.equal(runs[0].status, "budget_paused");
  assert.deepEqual(runs[1], first);
  assert.equal(calls.length, 1);
  assert.equal(s.current("a").spent, 4);
});

test("rolling daily and weekly caps stop further automation before a paid request", async () => {
  for (const field of ["daily", "weekly"]) {
    const { s, calls, jobs, edit, enable, due } = await setup();
    s.run("UPDATE ai_catalog SET terms=json_set(terms,?,1) WHERE revision=1", "$[0]." + field);
    await edit(enable);
    due();
    await jobs.tick();
    const { schedules: [job], runs: [run] } = await edit({ operation: "list" });
    assert.equal(job.pauseReason, "budget_paused");
    assert.equal(run.status, "budget_paused");
    assert.equal(calls.length, 0);
    assert.equal(s.current("a").spent, 0);
  }
});

test("an interrupted dispatch stays unconfirmed and keeps its hold", async () => {
  const { s, calls, jobs, edit, enable, due, options } = await setup();
  options.interrupt = true;
  await edit(enable);
  due();
  await jobs.tick();
  const { schedules: [job], runs: [run] } = await edit({ operation: "list" });
  assert.equal(run.status, "unconfirmed");
  assert.equal(job.pauseReason, undefined);
  assert.equal(job.remaining, 1);
  assert.equal(calls.length, 1);
  assert.ok(s.current("a").spent > 0);
  assert.equal(s.get("SELECT state FROM requests").state, "held");
});

test("a prior hold blocking concurrency also preserves a due run when its daily balance is insufficient", async () => {
  const { s, calls, jobs, edit, enable, due, options } = await setup();
  s.run("UPDATE ai_catalog SET terms=json_set(terms,'$[0].daily',2000) WHERE revision=1");
  options.pending = true;
  await edit(enable);
  due();
  await jobs.tick();
  const held = s.current("a").spent;
  assert.ok(held > 1000 && held <= 2000);
  const first = (await edit({ operation: "list" })).runs[0];
  s.run("UPDATE ai_schedules SET nextAt=?", first.due + 1);
  await jobs.tick();
  const { schedules: [job], runs } = await edit({ operation: "list" });
  assert.equal(job.remaining, 1);
  assert.equal(job.active, 0);
  assert.equal(job.pauseReason, "reconciliation_paused");
  assert.equal(runs[0].status, "reconciliation_paused");
  assert.equal(calls.length, 1);
  assert.equal(s.current("a").spent, held);
});

test("revocation during authorization wins over a budget stop", async () => {
  const { s, calls, jobs, edit, enable, due, proof } = await setup();
  await edit(enable);
  s.run("UPDATE ai_periods SET ceiling=1");
  let checked = 0;
  proof.check = async () => {
    if (++checked === 2) await edit({ operation: "revoke", id: enable.id, version: 1 });
    return true;
  };
  due();
  await jobs.tick();
  const { schedules: [job], runs: [run] } = await edit({ operation: "list" });
  assert.ok(checked >= 2);
  assert.equal(job.active, 0);
  assert.equal(job.version, 2);
  assert.equal(job.pauseReason, undefined);
  assert.equal(run.status, "skipped");
  assert.equal(calls.length, 0);
});

test("the last run stays cancellable during issuer verification, with no charge after revocation", async () => {
  const { s, calls, edit, jobs, proof, enable, due } = await setup(1);
  await edit(enable);
  due();
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  proof.check = async () => {
    entered.resolve();
    await resume.promise;
    return true;
  };
  const running = jobs.tick();
  try {
    await entered.promise;
    const { schedules: [row] } = await edit({ operation: "list" });
    assert.equal(row.remaining, 0);
    assert.equal(row.pendingDispatch, true);
    assert.equal((await edit({ operation: "list" }, "b")).schedules.length, 0);
    const stopped = await edit({ operation: "revoke", id: row.id, version: row.version });
    assert.ok(!stopped.schedules[0].pendingDispatch);
  } finally {
    resume.resolve();
    await running;
  }
  assert.equal(calls.length, 0);
  assert.equal(s.current("a").spent, 0);
  assert.equal((await edit({ operation: "list" })).runs[0].status, "skipped");
});

for (const state of ["planned", "reserved"]) {
  test(`a restart does not show an abandoned ${state} claim as pending`, async () => {
    const { s, calls, edit, enable, create } = await setup(1);
    const { schedules: [row] } = await edit(enable);
    const past = Date.now() - 301000;
    s.run("UPDATE ai_schedules SET remaining=0 WHERE owner=? AND id=?", "a", row.id);
    s.run("INSERT INTO ai_schedule_runs VALUES (?,?,?,?,?,?,?,NULL,NULL,NULL)",
      "a", randomUUID(), row.id, row.version, past, past, state);
    const restarted = create();
    await restarted.tick();
    const result = await restarted.edit("a", { operation: "list" }, "test", async () => {});
    assert.equal(result.runs[0].status, "skipped");
    assert.equal(result.schedules[0].pendingDispatch, false);
    assert.equal(calls.length, 0);
    assert.equal(s.current("a").spent, 0);
  });
}

test("a pending last run remains cancellable outside the owner's recent history", async () => {
  const { s, edit, enable } = await setup(1);
  const { schedules: [row] } = await edit(enable);
  const now = Date.now();
  s.run("UPDATE ai_schedules SET remaining=0 WHERE owner=? AND id=?", "a", row.id);
  for (let i = 0; i <= 32; i++)
    s.run("INSERT INTO ai_schedule_runs VALUES (?,?,?,?,?,?,?,NULL,NULL,NULL)",
      "a", randomUUID(), i ? randomUUID() : row.id, row.version, now - 32 + i, now, i ? "skipped" : "planned");
  const result = await edit({ operation: "list" });
  assert.equal(result.runs.length, 32);
  assert.ok(result.runs.every(run => run.routine !== row.id));
  assert.equal(result.schedules[0].pendingDispatch, true);
});

test("a late issuer response cannot dispatch a run already shown as skipped", async (t) => {
  const { s, edit, jobs, proof, enable, calls, due } = await setup(1);
  await edit(enable);
  due();
  const clock = t.mock.method(Date, "now", Date.now);
  const start = Date.now();
  proof.check = async () => {
    clock.mock.mockImplementation(() => start + 302000);
    return true;
  };
  await jobs.tick();
  const result = await edit({ operation: "list" });
  assert.equal(result.runs[0].status, "skipped");
  assert.equal(result.schedules[0].pendingDispatch, false);
  assert.equal(calls.length, 0);
  assert.equal(s.current("a").spent, 0);
});
