import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID, randomBytes } from "node:crypto";
import { Ledger, digest } from "../ledger.mjs";
import { periods } from "./periods.mjs";
import { inference, models, micros, openRouter } from "./inference.mjs";
function fixture() {
  const s = periods(new Ledger(":memory:"), "sandbox");
  const config = {
    environment: "sandbox",
    workspace: randomUUID(),
    guardrail: randomUUID(),
    management: "fixture",
    master: randomBytes(32),
    owners: ["a", "b", "c"],
  };
  s.run("UPDATE ai_controls SET paused=0");
  const keys = [],
    calls = [];
  const options = {};
  for (const owner of config.owners) {
    s.ledger.issue(owner);
    s.order(owner, "plus");
    s.run("UPDATE ai_customers SET customer=? WHERE owner=?", owner, owner);
    s.run("UPDATE orders SET session=? WHERE owner=?", owner, owner);
    const start = Date.now() - 60000;
    s.grant(s.contract(owner), {
      payment: owner,
      subscription: owner,
      start,
      end: start + 30 * 86400000,
      plan: "plus",
      tax: 0,
      fee: null,
      invoice: null,
    });
    s.run("UPDATE ai_contracts SET state='active'");
  }
  const api = async (path, key, body, method) => {
    if (path === "models")
      return {
        data: models.map((id) => ({
          id,
          canonical_slug: id + "-2025-04-14",
          context_length: 32000,
          pricing: { prompt: "0.0000001", completion: "0.0000004" },
        })),
      };
    if (path === "keys") {
      const data = { ...body, hash: digest(body.name), usage: 0, disabled: false };
      keys.push(data);
      if (options.lost) throw new Error("lost");
      return { data, key: "fixture-secret-" + data.hash };
    }
    if (path.startsWith("keys?")) return { data: path.endsWith("offset=0") ? keys : [] };
    if (path.startsWith("keys/")) {
      const data = keys.find((k) => path.endsWith(k.hash));
      if (method === "PATCH") Object.assign(data, body);
      return { data };
    }
    if (path.startsWith("guardrails/policies/assignments/api-keys/")) {
      const k = keys.find((k) => path.includes(k.hash));
      if (body) {
        assert.equal(method, "PUT");
        assert.deepEqual(body.expected_assignment.policy_ids, []);
        k.policy = body.policy_id;
      }
      return {
        data: { policy_ids: k.policy ? [k.policy] : [], workspace_default_policy_ids: [], opted_out: false },
      };
    }
    if (path.startsWith("guardrails/policies/model-availability/"))
      return {
        data: {
          id: config.guardrail,
          policy_type: "model_availability",
          config: { allowed_models: models.map((m) => m + "-2025-04-14"), allowed_providers: ["openai"] },
        },
      };
    if (path === "chat/completions") {
      const id = "gen-" + randomUUID();
      calls.push({ id, key, body });
      if (options.reject)
        return openRouter(async () => Response.json({ error: { code: 429 } }, { status: 429 }))(path, key, body);
      if (options.interrupt) throw new Error("timeout");
      return {
        id,
        model: body.model,
        usage: { cost: options.noCost ? undefined : 0.0000033, is_byok: false },
        choices: [{ message: { content: "Draft" } }],
      };
    }
    if (path.startsWith("generation?")) {
      const call = calls.find((c) => path.endsWith(c.id));
      assert.equal(call.key, key);
      return {
        data: {
          id: call.id,
          external_user: call.body.user,
          model: call.body.model,
          is_byok: false,
          provider_name: "OpenAI",
          total_cost: options.pending ? null : 0.0000033,
        },
      };
    }
    throw new Error(path);
  };
  const ai = inference(s, config, api);
  const draft = (owner, model = models[0], authorize = async () => {}) =>
    ai.draft(owner, { id: randomUUID(), model, text: "Reply" }, authorize);
  return { ai, s, keys, calls, draft, options };
}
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
