import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { startMobileFixture } from "../../../scripts/testing/mobile-chat-fixture.mjs";
import { bindIssuer, consumption } from "./consumption.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";

test("companion team reviews and the browser show the same task cost, including a stopped review", async (t) => {
  const f = await startMobileFixture();
  const { s, ai, calls } = inferenceFixture();
  t.after(async () => {
    await f.close();
    s.db.close();
  });
  bindIssuer(s, f.settings.accountOrigin);
  f.settings.commercial = consumption(s, ai, ["a"]);
  const cookie = await f.login("a");
  const web = async () => (await (await f.call("/account-usage", cookie, { account: "a" })).json()).commercial;
  const { period, models, used } = await web();
  const email = "a@example.test";
  await f.call("/code", null, { email });
  const { token } = await (await f.call("/login", null, { email, otp: "12345678", client: "companion" })).json();
  const scope = { account: "a", task: randomUUID(), kind: "team", budget: 50000, period };
  const submit = async (input, status = 200) => {
    const response = await fetch(f.url + "/api/commercial-work", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ ...scope, ...input }),
    });
    assert.equal(response.status, status);
    return response.json();
  };
  const first = { operation: "step", model: models[0], step: 0, text: "Review our new product launch" };
  const roles = ["chief", "salesDesk", "finance", "growth", "operations", "coordinator"];
  let continuation;
  for (const [step, role] of roles.entries()) {
    const input = step ? { operation: "step", model: models[0], step, continuation } : first;
    const turn = await submit(input);
    assert.equal(turn.task, scope.task);
    assert.equal(turn.account, scope.account);
    assert.equal(turn.commercial.period, period);
    assert.equal(turn.role, role);
    assert.equal(turn.steps, step + 1);
    assert.equal(turn.done, step === 5);
    assert.ok(turn.reply.length);
    assert.equal(turn.pending, 0);
    assert.equal(turn.cost, 4 * (step + 1));
    assert.equal(turn.commercial.used, used + turn.cost);
    assert.equal((await web()).used, turn.commercial.used);
    continuation = turn.continuation;
    if (turn.done) assert.equal(continuation, undefined);
    else assert.ok(continuation.length);
    const snapshot = await submit({ operation: "status" });
    assert.equal(snapshot.cost, turn.cost);
    assert.equal(snapshot.steps, turn.steps);
    assert.equal(snapshot.stopped, false);
    assert.equal(calls.length, step + 1);
  }
  const task = randomUUID();
  const review = await submit({ ...first, task });
  const stopped = await submit({ task, operation: "stop" });
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.cost, review.cost);
  await submit({ task, operation: "step", model: models[0], step: 1, continuation: review.continuation }, 409);
  assert.equal(calls.length, 7);
  assert.equal((await web()).used, used + 28);
  assert.equal(s.active("a").pending, 0);
});
