import assert from "node:assert/strict";

import { canonical } from "./model-routes.mjs";
import { randomUUID, randomBytes } from "node:crypto";
import { Ledger, digest } from "../ledger.mjs";
import { periods } from "./periods.mjs";
import { inference, models, openRouter } from "./inference.mjs";
export function inferenceFixture(store, master = randomBytes(32), live = false, roster, readCapacity) {
  const s = store ?? periods(new Ledger(":memory:"), "sandbox", { followWorkspace: live });
  const config = {
    environment: "sandbox",
    readCapacity,
    workspace: randomUUID(),
    guardrail: randomUUID(),
    ...(live ? {} : { managedModels: models }),
    management: "fixture",
    master,
    owners: roster ?? (store ? ["buyer", "other", "third"] : ["a", "b", "c"]),
  };
  s.run("UPDATE ai_controls SET paused=0");
  const keys = [],
    calls = [];
  const options = { credits: { total_credits: 1, total_usage: 0 } };
  if (!store)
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
    if (path === "workspaces/" + config.workspace + "/budgets/lifetime")
      return {
        data: { workspace_id: config.workspace, reset_interval: null, limit_usd: options.limit ?? 1 },
      };
    if (path === "credits" && options.credits) return { data: options.credits };
    if (path.endsWith("/endpoints")) {
      const id = path.split("/").slice(1, -1).join("/");
      return { data: options.endpointFor?.(id) ?? options.endpoint ?? routeFixture(id, options.provider) };
    }
    if (path === "models")
      return {
        data: options.rows ?? models.map((id) => ({
          id,
          canonical_slug: canonical(id),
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
          config: { allowed_models: options.policyModels ?? (live ? [] : models.map(canonical)), allowed_providers: options.providers ?? (live ? [] : ["openai"]) },
        },
      };
    if (path === "chat/completions") {
      const id = "gen-" + randomUUID();
      calls.push({ id, key, body });
      if (options.dispatch) return options.dispatch(path, key, body);
      if (options.reject)
        return openRouter(async () => Response.json({ error: { code: 429 } }, { status: 429 }))(path, key, body);
      if (options.interrupt) throw new Error("timeout");
      if (body.stream) {
        const packet = (fields) => "data: " + JSON.stringify({ id, model: options.streamModel ?? body.model, ...fields }) + "\n\n";
        return new Response(
          packet({ choices: [{ delta: { content: "Hello" } }] }) +
            (options.truncated
              ? ""
              : packet({
                  choices: [{ delta: { content: "!" }, finish_reason: "stop" }],
                  usage: { cost: 0.0000033 },
                }) + "data: [DONE]\n\n"),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      }
      return {
        id,
        model: body.model,
        usage: { cost: options.noCost ? undefined : 0.0000033, is_byok: false },
        choices: [
          {
            finish_reason: options.truncated ? "length" : "stop",
            message: body.tools
              ? {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: { name: options.tool ?? "summarize_column", arguments: "{}" },
                    },
                  ],
                }
              : { content: options.reply ?? "Draft" },
          },
        ],
      };
    }
    if (path.startsWith("generation?")) {
      const call = calls.find((c) => path.endsWith(c.id));
      assert.equal(call.key, key);
      return {
        data: {
          id: call.id,
          external_user: call.body.user,
          model: options.receiptModel ?? call.body.model,
          is_byok: false,
          provider_name: options.receiptProvider ?? "OpenAI",
          total_cost: options.pending ? null : (options.receiptCost ?? 0.0000033),
        },
      };
    }
    throw new Error(path);
  };
  const ai = inference(s, config, api);
  const draft = (owner, model = models[0], authorize = async () => {}) =>
    ai.draft(owner, { id: randomUUID(), model, text: "Reply" }, authorize);
  return { ai, s, keys, calls, draft, options, config, api };
}

export function routeFixture(id, provider = "OpenAI") {
  return {
    id,
    endpoints: [
      {
        model_id: id,
        provider_name: provider,
        tag: provider.toLowerCase(),
        status: 0,
        context_length: 32000,
        supported_parameters: ["max_tokens"],
        pricing: { prompt: "0.0000001", completion: "0.0000004" },
      },
    ],
  };
}
