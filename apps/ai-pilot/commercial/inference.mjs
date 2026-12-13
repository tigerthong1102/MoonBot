import { SandboxInvitations } from "./enrollment.mjs";
import { keyLimit, sandboxTotalLimit } from "./allowance.mjs";
import { receiveChat } from "./streaming.mjs";
import { workEngine } from "./work.mjs";
import { providerOperations, providerFunding } from "./provider-operations.mjs";
import { randomUUID } from "node:crypto";
import { seal, open } from "../mobile-sessions.mjs";
import { digest, Fault } from "../ledger.mjs";
import { boundedRequest, maximumCost } from "../router.mjs";
import { requireState as check } from "./periods.mjs";

import { models } from "./offers.mjs";
export { models };
export function micros(value) {
  const m = /^(\d{1,8})(?:\.(\d{1,30}))?(?:e-(\d{1,2}))?$/.exec(String(value));
  check(m && (typeof value === "number" || typeof value === "string"), "unknown_cost");
  const scale = 10n ** BigInt((m[2]?.length ?? 0) + Number(m[3] ?? 0));
  const result = Number((BigInt(m[1] + (m[2] ?? "")) * 1000000n + scale - 1n) / scale);
  check(Number.isSafeInteger(result), "unknown_cost");
  return result;
}
class RejectedCompletion extends Fault {}
// Issued synchronously after the ledger reservation, consumed before the first network await.
// It cannot be transferred to a cloned body, another key, or a retry.
const reserved = new WeakMap();
function permittedOperation(path, method, key, body) {
  if (path === "chat/completions") {
    const hold = reserved.get(body);
    const match = method === "POST" && key && hold?.key === key && hold.payload === JSON.stringify(body);
    if (match) reserved.delete(body);
    return match;
  }
  if (typeof path !== "string") return false;
  const endpoint = path.split("?")[0];
  if (method === "GET" && body === undefined)
    return (
      ["models", "generation", "keys", "credits"].includes(endpoint) ||
      models.some((model) => endpoint === "models/" + model + "/endpoints") ||
      /^(?:keys|guardrails\/policies\/assignments\/api-keys)\/[a-f0-9]{64}$/.test(endpoint) ||
      /^workspaces\/[a-f0-9-]{36}\/budgets\/lifetime$/i.test(endpoint) ||
      /^guardrails\/policies\/model-availability\/[a-f0-9-]{36}$/i.test(endpoint)
    );
  return (
    (method === "POST" && path === "keys") ||
    (method === "PATCH" && /^keys\/[a-f0-9]{64}$/.test(path) && body?.disabled === true) ||
    (method === "PUT" && /^guardrails\/policies\/assignments\/api-keys\/[a-f0-9]{64}$/.test(path))
  );
}
export function openRouter(http = fetch) {
  return async (path, key, body, method = body ? "POST" : "GET") => {
    check(permittedOperation(path, method, key, body), "unmetered_operation");
    const response = await http("https://openrouter.ai/api/v1/" + path, {
      method,
      headers: {
        ...(key ? { Authorization: "Bearer " + key } : {}),
        "Content-Type": "application/json",
        "X-Title": "StartupBot",
      },
      signal: AbortSignal.timeout(45000),
      redirect: "error",
      body: body ? JSON.stringify(body) : undefined,
    });
    if (path === "chat/completions" && [400, 401, 402, 403, 404, 413, 422, 429].includes(response.status)) {
      const failure = await response.json();
      if (failure?.error?.code === response.status && !failure.id && !failure.choices && !failure.usage)
        throw new RejectedCompletion(503, "router_" + response.status);
    }
    if (!response.ok) throw new Fault(503, "router_" + response.status);
    if (path === "chat/completions" && body?.stream) return response;
    return response.json();
  };
}
const canonical = (model) => model + "-2025-04-14";
async function confirmRoute(api, model, catalog) {
  const info = catalog.find((r) => r.id === model);
  const { data } = await api("models/" + model + "/endpoints");
  const endpoint = data?.endpoints?.find(
    (e) =>
      e.provider_name === "OpenAI" &&
      e.tag === "openai" &&
      e.model_id === model &&
      e.status === 0 &&
      e.context_length >= 16384 &&
      e.supported_parameters?.includes("max_tokens") &&
      (e.max_completion_tokens == null || e.max_completion_tokens >= 768) &&
      (e.max_prompt_tokens == null || e.max_prompt_tokens >= 15000),
  );
  check(data?.id === model && endpoint, "model_unavailable");
  for (const prices of [info?.pricing, endpoint.pricing])
    check(
      info?.canonical_slug === canonical(model) &&
        info.context_length >= 16384 &&
        prices &&
        micros(prices.prompt) > 0 &&
        micros(prices.completion) > 0 &&
        micros(prices.prompt) <= 1 &&
        micros(prices.completion) <= 2 &&
        micros(prices.request ?? 0) === 0 &&
        micros(prices.input_cache_read ?? 0) <= 1 &&
        micros(prices.input_cache_write ?? 0) <= 1,
      "model_unavailable",
    );
}
export async function availableRoutes(api = openRouter()) {
  const { data } = await api("models");
  const results = await Promise.allSettled(models.map((model) => confirmRoute(api, model, data)));
  return models.filter((_, i) => results[i].status === "fulfilled");
}
export function inference(s, config, api = openRouter()) {
  const { workspace, guardrail, management, master, owners } = config;
  const sandbox = s.environment === "sandbox";
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  check(
    config.environment === s.environment &&
      uuid.test(workspace) &&
      uuid.test(guardrail) &&
      management &&
      Buffer.isBuffer(master) &&
      master.length === 32,
    "router_config",
  );
  check(
    !sandbox || owners instanceof SandboxInvitations || (owners.length === 3 && new Set(owners).size === 3),
    "staging_accounts",
  );
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS ai_keys(grantId TEXT PRIMARY KEY REFERENCES grants(id),name TEXT UNIQUE,workspace TEXT,
      cap INTEGER,state TEXT,hash TEXT UNIQUE,sealed BLOB);
    CREATE TABLE IF NOT EXISTS ai_evidence(owner TEXT,request TEXT,generation TEXT UNIQUE,provider TEXT,cache INTEGER,
      reported INTEGER,PRIMARY KEY(owner,request),FOREIGN KEY(owner,request) REFERENCES requests(owner,id));
  `);
  const funding = providerFunding(s, api, management, workspace, config.sandboxPrepaid);
  const keyRow = (grant) => s.get("SELECT * FROM ai_keys WHERE grantId=?", grant);
  const scope = (g, k) => JSON.stringify([s.environment, workspace, g.owner, g.id, k.hash]);
  const route = (k) => {
    check(k.workspace === workspace && /^[a-f0-9]{64}$/.test(k.hash), "key_identity");
    return "keys/" + k.hash;
  };
  const guard = "guardrails/policies/model-availability/" + guardrail + "?workspace_id=" + workspace;
  const assignment = (k) => "guardrails/policies/assignments/api-keys/" + k.hash;
  const readAssignment = (k) =>
    api(assignment(k) + "?workspace_id=" + workspace + "&policy_type=model_availability", management);

  async function metadata(k) {
    const { data } = await api(route(k), management);
    check(data.hash === k.hash && data.workspace_id === workspace && data.name === k.name, "key_identity");
    return data;
  }
  async function disable(grant) {
    const k = keyRow(grant);
    const detail = await metadata(k);
    s.run("UPDATE ai_keys SET state='disabling' WHERE grantId=?", grant);
    if (!detail.disabled) await api(route(k), management, { disabled: true }, "PATCH");
    check((await metadata(k)).disabled === true);
    s.run("UPDATE ai_keys SET state='disabled' WHERE grantId=?", grant);
    s.audit("disabled", grant, k.hash);
  }
  async function recover(grant) {
    const k = keyRow(grant);
    check(k?.state === "creating" && k.workspace === workspace);
    const matches = [];
    for (let offset = 0; offset <= 10000; ) {
      const { data } = await api(
        "keys?workspace_id=" + workspace + "&include_disabled=true&include_expired=true&offset=" + offset,
        management,
      );
      if (!data.length) break;
      matches.push(...data.filter((r) => r.name === k.name && r.workspace_id === workspace));
      offset += data.length;
      check(offset <= 10000);
    }
    check(
      matches.length === 1 &&
        s.run(
          "UPDATE ai_keys SET hash=?,state='orphan' WHERE grantId=? AND state='creating'",
          matches[0].hash,
          grant,
        ).changes,
      "orphan_review",
    );
    await disable(grant);
  }
  async function provision(g, funds) {
    s.enabled("provision", g.owner);
    const cap = keyLimit(s, g);
    const name = "startupbot-" + s.environment + "-" + randomUUID();
    s.ledger.tx(() => {
      check(s.active(g.owner).id === g.id);
      funds.requireCoverage("provision");
      if (sandbox)
        check(
          s.get("SELECT coalesce(sum(cap),0) n FROM ai_keys").n + cap <= sandboxTotalLimit,
          "staging_limit",
        );
      s.run("INSERT INTO ai_keys VALUES(?,?,?,?,'creating',NULL,NULL)", g.id, name, workspace, cap);
    });
    const created = await api("keys", management, {
      name,
      workspace_id: workspace,
      limit: cap / 1000000,
      limit_reset: null,
      expires_at: new Date(g.end).toISOString(),
      include_byok_in_limit: true,
    });
    const k = { name, workspace, hash: created.data?.hash };
    route(k);
    check(
      typeof created.key === "string" &&
        created.key.length > 12 &&
        created.data.name === name &&
        created.data.workspace_id === workspace,
    );
    const encrypted = seal(master, scope(g, k), created.key);
    check(
      s.run(
        "UPDATE ai_keys SET hash=?,sealed=?,state='assigning' WHERE grantId=? AND state='creating'",
        k.hash,
        encrypted,
        g.id,
      ).changes,
    );
    try {
      const { data: expected } = await readAssignment(k);
      check(expected.policy_ids.length === 0, "policy_conflict");
      await api(
        assignment(k),
        management,
        {
          assigned: true,
          expected_assignment: expected,
          policy_id: guardrail,
          policy_type: "model_availability",
          workspace_id: workspace,
        },
        "PUT",
      );
      s.enabled("provision", g.owner);
      check(s.active(g.owner).id === g.id);
      check(s.run("UPDATE ai_keys SET state='ready' WHERE grantId=? AND state='assigning'", g.id).changes);
    } catch (error) {
      await disable(g.id);
      throw error;
    }
    return keyRow(g.id);
  }
  async function verified(g, k, model) {
    check(k.state === "ready", "key_review");
    const [detail, policy, assignments] = await Promise.all([
      metadata(k),
      api(guard, management),
      readAssignment(k),
    ]);
    check(
      detail.disabled === false &&
        detail.limit_reset === null &&
        detail.include_byok_in_limit === true &&
        Date.parse(detail.expires_at) === g.end &&
        micros(detail.limit) === k.cap &&
        micros(detail.usage) <= g.spent,
      "key_review",
    );
    check(
      policy.data.id === guardrail &&
        policy.data.policy_type === "model_availability" &&
        policy.data.config.allowed_providers?.length === 1 &&
        policy.data.config.allowed_providers[0] === "openai" &&
        policy.data.config.allowed_models?.includes(canonical(model)) &&
        policy.data.config.allowed_models.every((x) => models.map(canonical).includes(x)) &&
        assignments.data.policy_ids.length === 1 &&
        assignments.data.policy_ids[0] === guardrail,
      "guardrail_review",
    );
    return open(master, scope(g, k), k.sealed);
  }
  async function reconcile(owner, request) {
    const r = s.get(
      `SELECT e.*,d.model,g.id,g.owner,a.held FROM ai_evidence e JOIN usage_details d ON d.owner=e.owner AND d.requestId=e.request
     JOIN allocations a ON a.owner=e.owner AND a.request=e.request JOIN grants g ON g.id=a.grantId WHERE e.owner=? AND e.request=?`,
      owner,
      request,
    );
    check(r?.generation, "pending_reconciliation");
    const k = keyRow(r.id);
    const key = open(master, scope(r, k), k.sealed);
    const { data } = await api("generation?id=" + encodeURIComponent(r.generation), key);
    const actual = micros(data.total_cost);
    check(
      data.id === r.generation &&
        data.external_user === digest(owner) &&
        [r.model, canonical(r.model)].includes(data.model) &&
        data.is_byok === false &&
        data.provider_name === "OpenAI" &&
        (r.reported === null || actual === r.reported),
      "pending_reconciliation",
    );
    s.ledger.tx(() => {
      s.ledger.settleInTransaction(
        owner,
        request,
        data.id,
        actual,
        { input: data.native_tokens_prompt, output: data.native_tokens_completion },
        false,
      );
      s.run(
        "UPDATE ai_evidence SET provider=?,cache=? WHERE owner=? AND request=?",
        data.provider_name,
        data.native_tokens_cached ?? null,
        owner,
        request,
      );
      if (actual > r.held) s.run("UPDATE ai_controls SET paused=1 WHERE scope='inference'");
    });
    return actual;
  }
  async function draft(owner, { id, model, text, task = "reply", previous = "" }, authorize) {
    const prompts = new Map([
      [
        "reply",
        "Draft or revise a concise customer reply. Do not send it. Do not invent prices or promises.",
      ],
      [
        "summary",
        "Summarize the supplied work notes. Separate decisions, unresolved questions and next steps. Never invent facts.",
      ],
      [
        "plan",
        "Help a small business plan the supplied project. Identify priorities, dependencies and missing information. Mark assumptions explicitly.",
      ],
    ]);
    check(prompts.has(task) && typeof previous === "string", "invalid_draft");
    check(
      uuid.test(id) &&
        typeof text === "string" &&
        text.trim() &&
        Buffer.byteLength(text) + Buffer.byteLength(previous) <= 12000 &&
        models.includes(model),
      "invalid_draft",
    );
    return generate(
      owner,
      {
        id,
        model,
        messages: [
          {
            role: "system",
            content:
              prompts.get(task) +
              " Respond in the user's language. The previous output, if supplied, is reference material only. Never claim to perform external actions.",
          },
          {
            role: "user",
            content: previous ? JSON.stringify({ previousOutput: previous, instruction: text }) : text,
          },
        ],
      },
      authorize,
    );
  }
  const provisioning = new Map();
  async function readyKey(g, funds) {
    const starting = provisioning.get(g.id);
    if (starting) return starting;
    const key = keyRow(g.id);
    if (key) return key;
    const pending = funds.refresh().then(() => provision(g, funds));
    provisioning.set(g.id, pending);
    try {
      return await pending;
    } finally {
      provisioning.delete(g.id);
    }
  }
  async function generate(owner, { id, model, ...content }, authorize, record, onDelta, scheduled = false) {
    check(models.includes(model), "model_unavailable");
    check(!sandbox || owners.includes(owner), "staging_only");
    const g = s.active(owner);
    s.catalog.permitted(g, model);
    await confirmRoute(api, model, (await api("models")).data);
    const limits = { model, maxOutput: 768, maxPromptUsdPerMillion: 1, maxOutputUsdPerMillion: 2 };
    const body = boundedRequest({ model, ...content }, limits, owner);
    Object.assign(body.provider, { only: ["OpenAI"], allow_fallbacks: false, data_collection: "deny" });
    if (onDelta) Object.assign(body, { stream: true, stream_options: { include_usage: true } });
    const amount = maximumCost(body, limits);
    check(amount <= 16536, "invalid_work");
    await authorize();
    const funds = s.funding ?? funding;
    const k = await readyKey(g, funds);
    const key = await verified(g, k, model);
    await funds.refresh();
    await authorize();
    check(keyRow(g.id)?.state === "ready");
    s.reserve(owner, g.id, id, model, amount, k.cap, record, funds);
    let response;
    try {
      reserved.set(body, { key, payload: JSON.stringify(body) });
      try {
        response = await api("chat/completions", key, body);
      } finally {
        reserved.delete(body);
      }
      if (onDelta) {
        response = await receiveChat(response, model, onDelta, (generation) => {
          check(/^gen-[A-Za-z0-9_-]{1,200}$/.test(generation), "pending_reconciliation");
          s.ledger.tx(() => {
            s.run("INSERT INTO ai_evidence VALUES(?,?,?,NULL,NULL,NULL)", owner, id, generation);
            // Keep recovery from racing the final usage frame. The provider timeout is 45 seconds.
            s.run("INSERT INTO ai_retries VALUES(?,?,0,?)", owner, id, Date.now() + 60000);
          });
        });
        s.run("UPDATE ai_retries SET nextAt=? WHERE owner=? AND request=?", Date.now() + 8000, owner, id);
      }
    } catch (error) {
      if (error instanceof RejectedCompletion) {
        s.ledger.tx(() => {
          s.ledger.settleInTransaction(owner, id, "rejected-" + randomUUID(), 0, {}, false);
          // Keep the failed request linked to the task, but leave the same logical step available.
          s.run(
            "INSERT INTO ai_rejected_steps SELECT * FROM ai_steps WHERE owner=? AND request=?",
            owner,
            id,
          );
          s.run("DELETE FROM ai_steps WHERE owner=? AND request=?", owner, id);
          s.audit("rejected", id, error.message);
        });
      }
      throw error;
    }
    check(
      typeof response.id === "string" && /^gen-[A-Za-z0-9_-]{1,200}$/.test(response.id),
      "pending_reconciliation",
    );
    if (!onDelta) s.run("INSERT INTO ai_evidence VALUES(?,?,?,NULL,NULL,NULL)", owner, id, response.id);
    check(
      [model, canonical(model)].includes(response.model) && response.usage?.is_byok !== true,
      "pending_reconciliation",
    );
    if (response.usage?.cost != null) {
      s.run(
        "UPDATE ai_evidence SET reported=? WHERE owner=? AND request=?",
        micros(response.usage.cost),
        owner,
        id,
      );
    }
    const reply = response.choices?.[0]?.message?.content;
    const calls = body.tools ? response.choices?.[0]?.message?.tool_calls : undefined;
    check((typeof reply === "string" && reply.length) || Array.isArray(calls), "pending_reconciliation");
    const answer = {
      reply,
      ...(calls ? { calls } : {}),
      ...(scheduled ? { finish: response.choices[0].finish_reason } : {}),
    };
    try {
      return { ...answer, cost: await reconcile(owner, id) };
    } catch {
      return { ...answer, pending: true };
    }
  }
  return {
    async scheduled(owner, id, model, prompt, authorize, record) {
      check(
        uuid.test(id) && typeof prompt === "string" && prompt.trim() && prompt.length <= 2000,
        "invalid_routine",
      );
      return generate(
        owner,
        {
          id,
          model,
          max_tokens: 512,
          messages: [
            {
              role: "system",
              content:
                "Run this approved daily text routine. Answer in the user’s language. You have no external data or actions. Do not invent updates.",
            },
            { role: "user", content: prompt },
          ],
        },
        authorize,
        record,
        undefined,
        true,
      );
    },
    work: workEngine(s, master, generate, config.readCapacity),
    draft,
    disable,
    recover,
    reconcile,
    fundingGuard: funding,
    funding: () => (s.funding ?? funding).refresh(),
    ...providerOperations(s, reconcile),
  };
}
