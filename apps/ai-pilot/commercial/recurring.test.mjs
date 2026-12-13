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
test("commercial routine uses the consented period after restart and records one scheduled charge", async () => {
  const { s, calls, create, edit, enable, due } = await setup();
  await assert.rejects(edit({ ...enable, consent: "schedule-managed-ai" }));
  await assert.rejects(edit({ ...enable, runs: 3 }));
  await edit(enable);
  const stored = s.get("SELECT * FROM ai_schedules");
  assert.notEqual(stored.prompt, enable.prompt);
  assert.ok(!stored.issuerProof.includes("qa-proof"));
  assert.equal((await edit({ operation: "list" }, "b")).schedules.length, 0);
  due();
  const restarted = create();
  await Promise.all([restarted.tick(), restarted.tick()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.messages[1].content, enable.prompt);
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
