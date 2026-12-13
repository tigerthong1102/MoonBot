import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { availableRoutes } from "./inference.mjs";
import { inferenceFixture, routeFixture } from "./inference-fixture.mjs";
import { fixture } from "./paddle-fixture.mjs";
import { workspaceModels, originalModels } from "./model-routes.mjs";

const luna = "openai/gpt-6-luna";
const pin = "openai/gpt-6-luna-20260922";
const allow = async () => {};

test("unknown, empty and duplicate model lists fail closed", () => {
  assert.equal(workspaceModels({}), null);
  for (const managedModels of [null, [], [luna, luna], luna, [pin], ["unknown"]])
    assert.throws(() => workspaceModels({ managedModels }), /invalid_managed_models/);
});

test("route discovery checks Luna version and both price lists without fallback", async () => {
  const endpoint = routeFixture(luna);
  const item = { id: luna, canonical_slug: pin, context_length: 32000, pricing: { prompt: "1e-7", completion: "5e-7" } };
  const api = async (path) => {
    if (path === "models") return { data: [item] };
    assert.equal(path, "models/" + luna + "/endpoints");
    return { data: endpoint };
  };
  const check = () => availableRoutes(api, { managedModels: [luna] });
  assert.deepEqual(await check(), [luna]);
  item.canonical_slug = luna + "-other";
  assert.deepEqual(await check(), []);
  item.canonical_slug = pin;
  item.pricing.completion = "0.00000201";
  assert.deepEqual(await check(), []);
  item.pricing.completion = "5e-7";
  endpoint.endpoints[0].pricing.prompt = "0.0000011";
  assert.deepEqual(await check(), []);
});

async function subscribed() {
  const { s, b, t } = fixture();
  const { plans } = s.catalog.read();
  plans[0].models = [luna];
  s.catalog.publish("founder", 1, plans);
  await b.checkout("buyer", "buyer@example.org", "plus", allow, 2);
  await b.reconcile(t.id);
  return inferenceFixture(s);
}

test("only explicitly enrolled plans can select Luna, with versioned stream and settlement", async () => {
  const old = inferenceFixture();
  await assert.rejects(old.draft("a", luna), /model_unavailable/);
  assert.equal(old.keys.length, 0);
  const { ai, s, options, calls, draft } = await subscribed();
  await assert.rejects(draft("buyer", originalModels[0]), /model_unavailable/);
  options.streamModel = pin;
  options.receiptModel = pin;
  const input = {
    task: randomUUID(), period: s.active("buyer").id, kind: "chat", budget: 50000,
    operation: "step", step: 0, text: "List the missing inputs", model: luna,
  };
  const parts = [];
  const result = await ai.work("buyer", input, allow, (part) => parts.push(part));
  assert.deepEqual(parts, ["Hello", "!"]);
  assert.equal(result.cost, 4);
  assert.equal(s.current("buyer").spent, 4);
  assert.equal(s.current("buyer").pending, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, luna);
  assert.equal(calls[0].body.provider.allow_fallbacks, false);
});

test("a different generation version retains the hold without a second dispatch", async () => {
  const { s, options, calls, draft } = await subscribed();
  options.receiptModel = luna + "-other";
  assert.equal((await draft("buyer", luna)).pending, true);
  assert.ok(s.current("buyer").pending > 0);
  await assert.rejects(draft("buyer", luna), /pending_reconciliation/);
  assert.equal(calls.length, 1);
});

test("a policy mismatch blocks first provisioning and later dispatch without another charge", async () => {
  const { draft, options, keys, calls, s } = await subscribed();
  options.policyModels = [pin];
  await assert.rejects(draft("buyer", luna), /guardrail_review/);
  assert.equal(keys.length, 0);
  delete options.policyModels;
  assert.equal((await draft("buyer", luna)).cost, 4);
  options.policyModels = [pin, pin, pin];
  await assert.rejects(draft("buyer", luna), /guardrail_review/);
  assert.equal(calls.length, 1);
  assert.equal(s.current("buyer").spent, 4);
  assert.equal(s.current("buyer").pending, 0);
});

test("a legacy draft reserves all escaped bytes without borrowing a task ceiling", async () => {
  const {ai, s} = inferenceFixture();
  const id = randomUUID();
  const text = JSON.stringify(Array(2280).fill("ab"));
  await ai.draft("a", {id, model:originalModels[0], text}, allow);
  assert.ok(s.get("SELECT held FROM allocations WHERE owner='a' AND request=?",id).held > 16536);
});
