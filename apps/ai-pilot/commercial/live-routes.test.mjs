import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inferenceFixture, routeFixture } from "./inference-fixture.mjs";
import { consumption } from "./consumption.mjs";
import { populateModels } from "./work-ui.js";
import { policyFor, liveCatalog } from "./live-routes.mjs";

const astra = "openai/gpt-6.3-astra";
const future = "vendor/new-text-2030";
function item(id) {
  return {
    id,
    canonical_slug: id + "-v2",
    context_length: 32000,
    architecture: { input_modalities: ["text"], output_modalities: ["text"] },
    supported_parameters: ["max_tokens"],
    pricing: { prompt: "0.000008", completion: "0.00004", input_cache_write: "0.00001" },
  };
}
async function setup(id = astra, provider = "OpenAI") {
  const f = inferenceFixture(undefined, undefined, true);
  const { s, ai, options } = f;
  options.rows = [item(id)];
  options.endpoint = routeFixture(id, provider);
  options.endpoint.endpoints[0].pricing = { ...options.rows[0].pricing };
  options.receiptProvider = provider;
  options.receiptModel = options.rows[0].canonical_slug;
  const refresh = async () => {
    const list = await ai.refreshRoutes();
    s.availableModels = () => list;
    return list;
  };
  await refresh();
  const mobile = consumption(s, ai, ["a", "b"]);
  return { ...f, refresh, mobile };
}

test("new workspaces follow the full live inventory and clear a lost selection without substitution", async (t) => {
  const { s, options, refresh, mobile } = await setup();
  options.rows = Array.from({ length: 512 }, (_, n) => item("vendor/text-" + n));
  options.rows.push(item(astra), item(astra + ":batch"), {
    ...item("vendor/image"),
    architecture: { output_modalities: ["image"] },
  });
  const ids = await refresh();
  assert.equal(ids.length, 513);
  assert.equal(s.modelInventory().length, 515);
  assert.deepEqual(mobile.usage("a").models, ids);
  const select = {
    value: "",
    replaceChildren() {
      this.rows = [];
    },
    append(row) {
      this.rows.push(row);
    },
  };
  const original = globalThis.document;
  t.after(() => {
    if (original) globalThis.document = original;
    else delete globalThis.document;
  });
  globalThis.document = { createElement: () => ({}) };
  const show = () =>
    populateModels(select, {
      models: mobile.usage("a").models,
      inventory: s.modelInventory(),
      rates: s.modelRates(ids),
    });
  show();
  assert.equal(select.value, "");
  assert.equal(select.rows.length, 516);
  assert.equal(select.rows.at(-1).disabled, true);
  assert.match(select.rows.at(-3).textContent, /8 ↓ 40/);
  select.value = astra;
  show();
  assert.equal(select.value, astra);
  s.run("INSERT INTO ai_controls VALUES(?,1)", "model:" + astra);
  show();
  assert.equal(select.value, "");
  assert.ok(select.rows.find((o) => o.value === astra).disabled);
});

test("a high-rate model reserves its own cost, settles once and leaves the other account untouched", async () => {
  const { s, calls, mobile, options, draft, ai } = await setup();
  const before = mobile.usage("b");
  assert.ok(
    ai.routineQuote({ model: astra, messages: [{ role: "user", content: "Write a recap" }] }) > 16536,
  );
  options.pending = true;
  assert.equal((await draft("a", astra)).pending, true);
  const [call] = calls;
  assert.equal(call.body.model, astra);
  assert.deepEqual(call.body.provider.only, ["openai"]);
  assert.equal(call.body.provider.allow_fallbacks, false);
  assert.deepEqual(call.body.provider.max_price, { prompt: 8, completion: 40, request: 0 });
  assert.ok(s.active("a").pending > 30720);
  const id = s.get("SELECT request FROM ai_evidence WHERE owner='a'").request;
  options.pending = false;
  options.rows = [];
  assert.equal(await ai.reconcile("a", id), 4);
  assert.equal(s.active("a").spent, 4);
  assert.equal(s.active("a").pending, 0);
  assert.deepEqual(mobile.usage("b"), before);
  assert.equal(calls.length, 1);
});

test("new provider works without a code list and mismatched settlement keeps its hold", async () => {
  const { s, options, calls, ai, draft } = await setup(future, "Vendor");
  options.streamModel = future + "-v2";
  const result = await ai.work(
    "a",
    {
      task: randomUUID(),
      period: s.active("a").id,
      kind: "chat",
      budget: 100000,
      operation: "step",
      step: 0,
      text: "Draft interview questions",
      model: future,
    },
    async () => {},
    () => {},
  );
  assert.equal(result.cost, 4);
  assert.deepEqual(calls[0].body.provider.only, ["vendor"]);
  options.receiptProvider = "Other";
  assert.equal((await draft("a", future)).pending, true);
  assert.ok(s.active("a").pending > 0);
  assert.equal(calls.length, 2);
});

test("a removed model, changed price, wrong provider or exhausted account never sends a fallback", async () => {
  const { s, options, calls, keys, draft, refresh, ai } = await setup();
  const blocked = () => assert.rejects(draft("a", astra), /model_unavailable/);
  options.providers = ["elsewhere"];
  await blocked();
  options.providers = [];
  options.policyModels = ["vendor/other"];
  await blocked();
  options.policyModels = [];
  options.rows[0].pricing.completion = "0.000041";
  await blocked();
  options.rows[0] = item(astra);
  options.rows[0].canonical_slug = astra + "-changed";
  await blocked();
  options.rows = [];
  await blocked();
  assert.equal(keys.length, 0);
  options.rows = [item(astra)];
  await refresh();
  await assert.rejects(
    ai.work(
      "a",
      {
        task: randomUUID(),
        period: s.active("a").id,
        kind: "chat",
        budget: 1000,
        operation: "step",
        step: 0,
        text: "Draft short reply",
        model: astra,
      },
      async () => {},
    ),
    /task_budget/,
  );
  s.run("UPDATE grants SET spent=199999 WHERE owner='a'");
  await assert.rejects(draft("a", astra), /allowance_exhausted/);
  assert.equal(calls.length, 0);
  assert.equal(s.active("a").pending, 0);
});

test("discovery requires a valid policy, exact paths, complete prices and distinct text IDs", () => {
  const p = {
    id: "policy",
    policy_type: "model_availability",
    config: { allowed_models: [], allowed_providers: [] },
  };
  assert.throws(() => policyFor({ ...p, config: {} }, p.id), /policy_review/);
  const rows = [
    item("vendor/../other"),
    item("vendor/x?y"),
    item(future),
    item(future),
    { ...item("vendor/invalid"), pricing: { prompt: "-1", completion: "0" } },
    { ...item("vendor/free:free"), pricing: { prompt: "0", completion: "0" } },
    item(astra),
  ];
  assert.deepEqual([...liveCatalog(rows, policyFor(p, p.id)).keys()], ["vendor/free:free", astra]);
});

test("checkout considers an eligible sixth model without probing the entire catalog at once", async () => {
  const { workspaceRoutes } = await import("./inference.mjs");
  const rows = Array.from({ length: 6 }, (_, i) => item("vendor/route-" + i));
  const checked = [];
  const api = async (path) => {
    if (path === "models") return { data: rows };
    if (path.startsWith("guardrails/"))
      return {
        data: {
          id: "workspace",
          policy_type: "model_availability",
          config: { allowed_models: [], allowed_providers: ["vendor"] },
        },
      };
    const id = path.slice(7, -10);
    checked.push(id);
    return { data: routeFixture(id, id === rows[5].id ? "Vendor" : "Other") };
  };
  const ids = rows.map((r) => r.id);
  assert.deepEqual(
    await workspaceRoutes(api, { guardrail: "workspace" }, "fixture", undefined, (all) => all),
    ids,
  );
  assert.deepEqual(checked, ids);
});

test("a long request uses a fitting endpoint for the same model and never provisions for an oversized request", async () => {
  const { ai, options, calls, keys } = await setup();
  const input = { model: astra, text: "a".repeat(2000) };
  const first = options.endpoint.endpoints[0];
  first.max_prompt_tokens = 768;
  const other = {
    ...first,
    provider_name: "Vendor",
    tag: "vendor",
    max_prompt_tokens: 15000,
    max_completion_tokens: 512,
  };
  options.endpoint.endpoints.push(other);
  await assert.rejects(
    ai.draft("a", { ...input, id: randomUUID() }, async () => {}),
    /invalid_work/,
  );
  assert.equal(keys.length, 0);
  other.max_completion_tokens = 768;
  options.receiptProvider = "Vendor";
  assert.equal((await ai.draft("a", { ...input, id: randomUUID() }, async () => {})).cost, 4);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, astra);
  assert.deepEqual(calls[0].body.provider.only, ["vendor"]);
});

test("Ken reserves the effective cache and reasoning ceilings without changing displayed token prices", async (t) => {
  const { kenPlanning } = await import("./ken.mjs");
  const { s, options, refresh, mobile, ai } = await setup();
  t.after(() => s.db.close());
  const pricing = { prompt: "0.00000001", completion: "0.0000001",
    input_cache_write: "0.00000002", internal_reasoning: "0.000001" };
  options.rows[0].pricing = pricing;
  options.endpoint.endpoints[0].pricing = { ...pricing };
  await refresh();
  const ken = kenPlanning(s, ai, mobile.usage);
  const quote = ken.offer("a", "demo", 1);
  assert.equal(quote.modelLimits[astra], Math.ceil(15000 * 0.02 + 768 * 1.1));
  assert.deepEqual(s.modelRates([astra]), [{ id: astra, prompt: 0.01, completion: 0.1 }]);
});

test("Ken reserves the displayed ceiling for reasoning and honors a smaller live endpoint", async (t) => {
  const { kenPlanning } = await import("./ken.mjs");
  const { s, options, refresh, mobile, ai, calls } = await setup();
  t.after(() => s.db.close());
  const row = options.rows[0];
  row.supported_parameters.push("reasoning");
  row.top_provider = {max_completion_tokens: 8000};
  row.pricing = options.endpoint.endpoints[0].pricing = {prompt:"0.0000001",completion:"0.0000005"};
  await refresh();
  const ken = kenPlanning(s, ai, mobile.usage);
  const source = () => ({profile:{locale:"vi",goal:"Chọn hướng thử nghiệm."}});
  for (const [revision,max] of [[1,8000],[2,1800]]) {
    options.endpoint.endpoints[0].max_completion_tokens = max;
    const quote = ken.offer("a","demo",revision);
    assert.equal(quote.recommended.decision,astra);
    assert.equal(quote.modelLimits[astra],3036);
    const body = {account:"a", id:"demo", confirm:"demo", model:astra, revision, limit:3036, period:quote.period};
    await ken.plan("a",body,async()=>{},source,()=>{});
    assert.equal(calls.at(-1).body.max_tokens,Math.min(max,3072));
  }
});

test("a recent reasoning planner fits the approved ceiling including cache writes", async t => {
  const { kenPlanning } = await import("./ken.mjs");
  const {s,options,refresh,mobile,ai,calls} = await setup();
  t.after(() => s.db.close());
  const row = options.rows[0];
  row.supported_parameters.push("reasoning");
  row.top_provider = {max_completion_tokens:128000};
  row.pricing = options.endpoint.endpoints[0].pricing =
    {prompt:"0.000008",input_cache_write:"0.000010",completion:"0.000040"};
  options.endpoint.endpoints[0].max_completion_tokens = 8192;
  await refresh();
  const ken = kenPlanning(s, ai, mobile.usage);
  const quote = ken.offer("a","demo",1);
  assert.equal(quote.modelLimits[astra],200000);
  assert.equal(quote.recommended?.decision,astra);
  assert.equal(calls.length,0);
  const body = {account:"a",id:"demo",confirm:"demo",model:astra,revision:1,limit:200000,period:quote.period};
  const source = () => ({profile:{locale:"vi",goal:"Đánh giá phương án."}});
  await ken.plan("a",body,async()=>{},source,()=>{});
  assert.equal(calls[0].body.model,astra);
  assert.equal(calls[0].body.max_tokens,3072);
});

test("live catalog requires explicit version and provider lists, including after a refresh", async () => {
  const { workspaceRoutes } = await import("./inference.mjs");
  const config = { environment: "live", guardrail: "selected", workspace: "shop" };
  const pins = [item(astra).canonical_slug];
  const providers = ["openai"];
  const policy = { allowed_models: pins, allowed_providers: providers };
  let reads = 0;
  const api = async (path) => {
    if (path.startsWith("guardrails/"))
      return { data: { id: config.guardrail, policy_type: "model_availability", config: policy } };
    assert.equal(path, "models");
    reads++;
    return { data: [item(astra), item(future)] };
  };
  const list = () => workspaceRoutes(api, config, "fixture");
  assert.deepEqual(await list(), [astra]);
  for (const [allowed_models, allowed_providers] of [[pins, []], [[], providers], [[], []]]) {
    Object.assign(policy, { allowed_models, allowed_providers });
    await assert.rejects(list(), /policy_review/);
  }
  assert.equal(reads, 1);
  assert.deepEqual(await workspaceRoutes(api, { ...config, environment: "sandbox" }, "fixture"), [astra, future]);
});

test("provider withdrawn during endpoint selection blocks the dispatch", async (t) => {
  const { options, calls, draft, s } = await setup();
  t.after(() => s.db.close());
  options.providers = ["openai"];
  options.endpointFor = () => {
    options.providers = ["other"];
    return options.endpoint;
  };
  await assert.rejects(draft("a", astra), /guardrail_review/);
  assert.equal(calls.length, 0);
});
