import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { recurring } from "./recurring.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
async function setup() {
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
    runs: 2,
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

test("a new workspace quotes Astra, survives a cold cache and refuses a cost above the approved cap", async () => {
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
  s.availableModels = () => [];
  const active = options.rows;
  options.rows = [];
  await ai.refreshRoutes();
  options.rows = active;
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
});
