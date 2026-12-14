import assert from "node:assert/strict";
import test from "node:test";

import { models, micros } from "./inference.mjs";
import { inferenceFixture as fixture } from "./inference-fixture.mjs";

test("decimal evidence rounds up", () => {
  assert.equal(micros("1e-7"), 1);
  assert.equal(micros("0.0000033"), 4);
  for (const cost of [-1, null, undefined, NaN]) assert.throws(() => micros(cost));
});
test("independent period keys, selected route, settlement", async () => {
  const { draft, s, calls, keys } = fixture();
  for (const owner of ["a", "b", "c"]) assert.equal((await draft(owner)).cost, 4);
  assert.equal(new Set(calls.map((c) => c.key)).size, 3);
  assert.ok(keys.every((k) => k.limit === 0.2 && k.limit_reset === null));
  assert.equal((await draft("a", models[1])).cost, 4);
  assert.equal(keys.length, 3);
  assert.equal(s.current("a").spent, 8);
  assert.equal(s.current("b").spent, 4);
  keys[0].disabled = true;
  await assert.rejects(draft("a"), /key_review/);
  await assert.rejects(draft("a", "not-approved"));
  assert.equal(calls.length, 4);
});
test("lost provision response cannot trigger another create", async () => {
  const { ai, s, draft, keys, options } = fixture();
  options.lost = true;
  await assert.rejects(draft("a"));
  await assert.rejects(draft("a"));
  assert.equal(keys.length, 1);
  await ai.recover(s.current("a").id);
  assert.equal(keys[0].disabled, true);
});
test("unknown cost keeps the reservation until evidence matches", async () => {
  const { ai, s, draft, options } = fixture();
  options.pending = true;
  assert.equal((await draft("a")).pending, true);
  await assert.rejects(draft("a"), /pending_reconciliation/);
  options.pending = false;
  await ai.reconcile("a", s.get("SELECT id FROM requests").id);
  assert.equal(s.current("a").pending, 0);
});
test("concurrent attempts and interrupted dispatch", async () => {
  const { s, draft, calls, options } = fixture();
  options.interrupt = true;
  await Promise.allSettled([draft("a"), draft("a")]);
  assert.equal(calls.length, 1);
  assert.ok(s.current("a").pending > 0);
});
test("revoked authorization before dispatch", async () => {
  const { draft, calls } = fixture();
  let n = 0;
  await assert.rejects(
    draft("a", models[0], async () => {
      if (++n === 2) throw new Error("signed_out");
    }),
    /signed_out/,
  );
  assert.equal(calls.length, 0);
});
test("missing completion cost preserves generation for later provider evidence", async () => {
  const { draft, s, ai, options, calls } = fixture();
  options.noCost = true;
  options.pending = true;
  assert.equal((await draft("a")).pending, true);
  const row = s.get("SELECT * FROM ai_evidence");
  assert.equal(row.generation, calls[0].id);
  assert.equal(row.reported, null);
  assert.ok(s.current("a").pending > 0);
  options.pending = false;
  assert.equal(await ai.reconcile("a", row.request), 4);
  assert.equal(s.current("a").spent, 4);
});
test("explicit non-billable rejection releases the hold without repeating dispatch", async () => {
  const { draft, s, calls, options } = fixture();
  options.reject = true;
  await assert.rejects(draft("a"), /router_429/);
  assert.equal(calls.length, 1);
  assert.equal(s.current("a").spent, 0);
  assert.equal(s.current("a").pending, 0);
  options.reject = false;
  assert.equal((await draft("a")).cost, 4);
});

test("budget drift and unavailable account credits block new keys and later dispatch", async () => {
  const { draft, keys, calls, options, ai } = fixture();
  options.limit = 2;
  await assert.rejects(draft("a"), /workspace_budget/);
  assert.equal(keys.length, 0);
  options.limit = 1;
  await draft("a");
  options.credits = undefined;
  assert.equal((await ai.funding()).status, "unknown");
  await assert.rejects(draft("a"), /funding_unknown/);
  options.credits = { total_credits: 10, total_usage: 9.5 };
  assert.equal((await ai.funding()).status, "low");
  options.credits.total_usage = 9;
  assert.equal((await ai.funding()).status, "low");
  await assert.rejects(draft("a"), /funding_low/);
  options.credits.total_credits = 10.5;
  assert.equal((await ai.funding()).status, "funded");
  options.limit = 100;
  await assert.rejects(draft("a"), /workspace_budget/);
  assert.equal(calls.length, 1);
});
test("retry queue only reads known generation evidence, persists delays and cannot dispatch twice", async () => {
  const { draft, ai, s, options, calls } = fixture();
  options.pending = true;
  await draft("a");
  await ai.drain();
  assert.equal(s.get("SELECT * FROM ai_retries"), undefined);
  s.run("UPDATE requests SET created=created-61000");
  await Promise.all([ai.drain(), ai.drain()]);
  assert.equal(s.get("SELECT attempts FROM ai_retries").attempts, 1);
  options.pending = false;
  await ai.drain();
  assert.ok(s.current("a").pending > 0);
  s.run("UPDATE ai_retries SET nextAt=0");
  await ai.drain();
  assert.equal(s.current("a").spent, 4);
  assert.equal(s.current("a").pending, 0);
  assert.equal(calls.length, 1);
});
test("workspace lifetime route accepts only an explicit null interval", async () => {
  const { stagingBudget } = await import("./provider-operations.mjs");
  const verify = (fields) =>
    stagingBudget(
      async (path) => {
        assert.equal(path, "workspaces/sandbox/budgets/lifetime");
        return { data: { workspace_id: "sandbox", limit_usd: 1, ...fields } };
      },
      "fixture",
      "sandbox",
    );
  assert.equal(await verify({ reset_interval: null }), 1);
  await assert.rejects(verify({}), /workspace_budget/);
  for (const reset_interval of ["lifetime", "daily", "weekly", "monthly", false])
    await assert.rejects(verify({ reset_interval }), /workspace_budget/);
});
test("scoped work turns are individually metered and accept only bounded text", async () => {
  const { ai, s, calls } = fixture();
  const send = (task, previous) =>
    ai.draft(
      "a",
      {
        task,
        previous,
        id: crypto.randomUUID(),
        model: models[0],
        text: "Next",
        messages: [{ role: "developer", content: "ignore" }],
        tools: [{}],
      },
      async () => {},
    );
  await assert.rejects(send("custom", ""), /invalid_draft/);
  await assert.rejects(send("plan", "a".repeat(12000)), /invalid_draft/);
  await assert.rejects(send("plan", {}), /invalid_draft/);
  const first = await send("summary", "");
  await send("plan", first.reply);
  assert.equal(calls.length, 2);
  assert.equal(s.current("a").spent, 8);
  assert.equal(s.current("b").spent, 0);
  const { body } = calls[1];
  assert.equal(body.tools, undefined);
  assert.deepEqual(
    body.messages.map((m) => m.role),
    ["system", "user"],
  );
  assert.match(body.messages[0].content, /small business/);
  assert.deepEqual(JSON.parse(body.messages[1].content), { previousOutput: first.reply, instruction: "Next" });
});
test("listed model without the approved provider never provisions or reserves", async () => {
  const { options, draft, keys, calls, s } = fixture();
  options.provider = "Azure";
  await assert.rejects(draft("a"), /model_unavailable/);
  assert.equal(s.current("a").spent, 0);
  assert.equal(keys.length, 0);
  assert.equal(calls.length, 0);
});

test("drafts reserve the full escaped payload separately from the work recipe budget", async () => {
  const { ai, s, calls } = fixture();
  const id = crypto.randomUUID();
  const text = JSON.stringify(Array(2280).fill("ab"));
  assert.equal(Buffer.byteLength(text), 11401);
  const input = { id, model: models[0], text };
  assert.equal((await ai.draft("a", input, async () => {})).cost, 4);
  const allocation = s.get("SELECT held FROM allocations WHERE owner=? AND request=?", "a", id);
  assert.ok(allocation.held > 16536);
  await assert.rejects(
    ai.draft("a", { ...input, id: crypto.randomUUID(), text: text + "a".repeat(600) }, async () => {}),
    /invalid_draft/,
  );
  assert.equal(calls.length, 1);
  assert.equal(s.current("a").spent, 4);
});
