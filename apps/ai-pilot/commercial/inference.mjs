import { SandboxInvitations } from "./enrollment.mjs";
import { rememberExcess } from "./cost-risk.mjs";
import { periodKeys } from "./period-keys.mjs";
import { keyLimit, sandboxKeyLimit, sandboxTotalLimit } from "./allowance.mjs";
import { receiveChat } from "./streaming.mjs";
import { workEngine } from "./work.mjs";
import { liveFunding } from "./live-funding.mjs";
import { providerOperations, providerFunding } from "./provider-operations.mjs";
import { randomUUID } from "node:crypto";
import { seal, open } from "../mobile-sessions.mjs";
import { digest, Fault } from "../ledger.mjs";
import { boundedRequest, maximumCost } from "../router.mjs";
import { requireState as check } from "./periods.mjs";

import { requireTerms } from "./managed-terms.mjs";
import { canonical, matchesPolicy, models, workspaceModels } from "./model-routes.mjs";
import { liveCatalog, liveRoute, policyFor, routeId } from "./live-routes.mjs";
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
      (endpoint.startsWith("models/") &&
        endpoint.endsWith("/endpoints") &&
        routeId(endpoint.slice(7, -10))) ||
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
  return Math.min(
    info.context_length - 768,
    endpoint.context_length - 768,
    endpoint.max_prompt_tokens ?? Number.MAX_SAFE_INTEGER,
  );
}
export async function availableRoutes(api = openRouter(), config = {}) {
  const candidates = workspaceModels(config);
  const { data } = await api("models");
  if (!candidates) return [...liveCatalog(data, { version: () => true }).keys()];
  const results = await Promise.allSettled(candidates.map((model) => confirmRoute(api, model, data)));
  return candidates.filter((_, i) => results[i].status === "fulfilled");
}
export async function workspaceRoutes(api, config, key, remember, verifyCandidate) {
  const approved = workspaceModels(config);
  const { data } = await api(
    "guardrails/policies/model-availability/" + config.guardrail + "?workspace_id=" + config.workspace,
    key,
  );
  if (!approved) {
    const policy = policyFor(data, config.guardrail, config.environment);
    const { data: rows } = await api("models");
    const catalog = liveCatalog(rows, policy);
    if (verifyCandidate) {
      const candidates = verifyCandidate([...catalog.keys()]);
      let verified = false;
      for (let start = 0; start < candidates.length && !verified; ) {
        const end = start + (start ? 4 : 1);
        const probes = await Promise.all(
          candidates.slice(start, end).map(async (id) => {
            try {
              await liveRoute(api, catalog.get(id), policy);
              return true;
            } catch (error) {
              if (!(error instanceof Fault) || !["model_unavailable", "router_404"].includes(error.message))
                throw error;
              return false;
            }
          }),
        );
        verified = probes.some(Boolean);
        start = end;
      }
      check(verified, "model_unavailable");
    }
    remember?.(catalog, [...new Set(rows.map((r) => r?.id).filter(routeId))]);
    return [...catalog.keys()];
  }
  check(matchesPolicy(data, config.guardrail, approved), "policy_review");
  return availableRoutes(api, config);
}

export async function routeSnapshot(api, config, key, candidates) {
  let rates = new Map(), inventory = [];
  const routes = await workspaceRoutes(api, config, key, (catalog, ids) => {
    rates = catalog;
    inventory = ids;
  }, candidates);
  return { routes, rates, inventory };
}

export function inference(s, config, api = openRouter()) {
  const { workspace, guardrail, management, master, owners } = config;
  const approved = workspaceModels(config);
  let prices = new Map(),
    inventory = [];
  function installRoutes(snapshot, publish) {
    prices = snapshot.rates;
    inventory = snapshot.inventory;
    publish?.(snapshot.routes);
    return snapshot.routes;
  }
  s.kenCapabilities = (id) => prices.get(id)?.capabilities;
  s.modelInventory = () => inventory;
  s.modelRates = (ids, { reservation = false } = {}) =>
    ids.flatMap((id) => {
      const rate = prices.get(id);
      if (!rate) return [];
      return reservation
        ? [{ id, prompt: rate.input, completion: rate.output }]
        : [{ id, prompt: rate.prompt, completion: rate.completion }];
    });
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
  if (config.sandboxKeyLimits !== undefined) {
    const limits = config.sandboxKeyLimits;
    const catalog = s.catalog.read().plans;
    check(sandbox && limits && Object.keys(limits).length === catalog.length &&
      catalog.every(({ id: plan }) => Number.isSafeInteger(limits[plan]) &&
        limits[plan] > 0 && limits[plan] <= sandboxKeyLimit), "staging_limit");
    s.sandboxKeyLimits = Object.freeze({ ...limits });
  }
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS ai_keys(grantId TEXT PRIMARY KEY REFERENCES grants(id),name TEXT UNIQUE,workspace TEXT,
      cap INTEGER,state TEXT,hash TEXT UNIQUE,sealed BLOB);
    CREATE TABLE IF NOT EXISTS ai_route_receipts(owner TEXT,request TEXT,pin TEXT NOT NULL,provider TEXT NOT NULL,
      PRIMARY KEY(owner,request),FOREIGN KEY(owner,request) REFERENCES requests(owner,id));
    CREATE TABLE IF NOT EXISTS ai_evidence(owner TEXT,request TEXT,generation TEXT UNIQUE,provider TEXT,cache INTEGER,
      reported INTEGER,PRIMARY KEY(owner,request),FOREIGN KEY(owner,request) REFERENCES requests(owner,id));
  `);
  const funding = sandbox
    ? providerFunding(s, api, management, workspace, config.sandboxPrepaid)
    : liveFunding(s, api, management, workspace, config.liveFunding);
  if (!sandbox) {
    check(!s.funding, "funding_already_bound");
    s.funding = funding;
  }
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
      s.requireAllowance(g.owner, g.id, 1, cap);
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
      const [detail, assignmentState] = await Promise.all([metadata(k), readAssignment(k)]);
      confirmKey(g, cap, detail, assignmentState);
      s.enabled("provision", g.owner);
      check(s.active(g.owner).id === g.id, "no_active_period");
      check(s.run("UPDATE ai_keys SET state='ready' WHERE grantId=? AND state='assigning'", g.id).changes);
    } catch (error) {
      await disable(g.id);
      throw error;
    }
    return keyRow(g.id);
  }
  function confirmKey(g, cap, detail, assignments) {
    check(
      detail.disabled === false &&
        detail.limit_reset === null &&
        detail.include_byok_in_limit === true &&
        Date.parse(detail.expires_at) === g.end &&
        micros(detail.limit) === cap &&
        micros(detail.usage) <= g.spent,
      "key_review",
    );
    check(
      assignments.data.policy_ids.length === 1 && assignments.data.policy_ids[0] === guardrail,
      "guardrail_review",
    );
  }
  async function verified(g, k, model, selected) {
    check(k.state === "ready", "key_review");
    const [detail, policy, assignments] = await Promise.all([
      metadata(k),
      api(guard, management),
      readAssignment(k),
    ]);
    confirmKey(g, k.cap, detail, assignments);
    if (approved)
      check(approved.includes(model) && matchesPolicy(policy.data, guardrail, approved), "guardrail_review");
    else {
      const active = policyFor(policy.data, guardrail, s.environment);
      check(active.version(selected.pin) && active.provider(selected.tag), "guardrail_review");
    }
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
    const evidence = s.get(
      "SELECT pin,provider FROM ai_route_receipts WHERE owner=? AND request=?",
      owner,
      request,
    );
    check(
      data.id === r.generation &&
        data.external_user === digest(owner) &&
        [r.model, evidence?.pin ?? canonical(r.model)].includes(data.model) &&
        data.is_byok === false &&
        data.provider_name === (evidence?.provider ?? "OpenAI"),
      "pending_reconciliation",
    );
    if (actual > r.held) s.ledger.tx(() => rememberExcess(s, owner, request, actual));
    check(r.reported === null || actual === r.reported, "pending_reconciliation");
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
        routeId(model),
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
  function recordStreamAndDeferRecovery(owner, id, generation) {
    check(/^gen-[A-Za-z0-9_-]{1,200}$/.test(generation), "pending_reconciliation");
    s.ledger.tx(() => {
      s.run("INSERT INTO ai_evidence VALUES(?,?,?,NULL,NULL,NULL)", owner, id, generation);
      s.run("INSERT INTO ai_retries VALUES(?,?,0,?)", owner, id, Date.now() + 60000);
    });
  }
  const provisioning = new Map();
  async function readyKey(g, funds) {
    const starting = provisioning.get(g.id);
    if (starting) return starting;
    const key = keyRow(g.id);
    if (key) return key;
    const pending = funds.refresh().then(async () => {
      const newer = funds.pending?.();
      if (newer) await newer;
      return provision(g, funds);
    });
    provisioning.set(g.id, pending);
    try {
      return await pending;
    } finally {
      provisioning.delete(g.id);
    }
  }
  async function generate(owner, { id, model, ...content }, authorize, record, onDelta, scheduled = false) {
    // Shared provider boundary for the browser, linked devices and scheduled jobs.
    requireTerms(s, owner);
    check(routeId(model) && (!approved || approved.includes(model)), "model_unavailable");
    check(!sandbox || owners.includes(owner), "staging_only");
    const g = s.active(owner);
    s.catalog.permitted(g, model);
    if (!scheduled && !approved && s.availableModels)
      check(s.availableModels().includes(model) && prices.has(model), "model_unavailable");
    const [{ data: rows }, { data: policy }] = await Promise.all([api("models"), api(guard, management)]);
    function requestFor(candidate) {
      const limits = {
        model,
        maxOutput: record?.kenOutput ? Math.min(record.kenOutput, candidate.maxCompletion ?? 768) : 768,
        maxPromptUsdPerMillion: candidate.prompt,
        maxOutputUsdPerMillion: candidate.completion,
      };
      const body = boundedRequest({ model, ...content }, limits, owner);
      if (record?.kenHandoff && candidate.handoffEffort)
        body.reasoning = { effort: candidate.handoffEffort };
      Object.assign(body.provider, {
        only: [candidate.tag],
        allow_fallbacks: false,
        data_collection: "deny",
      });
      if (onDelta) Object.assign(body, { stream: true, stream_options: { include_usage: true } });
      const input = Buffer.byteLength(JSON.stringify(body)) + 32 * body.messages.length + 256;
      return { body, limits, input };
    }
    let selected;
    if (approved) {
      check(matchesPolicy(policy, guardrail, approved), "guardrail_review");
      const capacity = await confirmRoute(api, model, rows);
      selected = {
        maxInput: record || scheduled ? Math.min(capacity, 15000) : capacity,
        pin: canonical(model),
        provider: "OpenAI",
        tag: "OpenAI",
        prompt: 1,
        completion: 2,
        input: 1,
        output: 2,
      };
    } else {
      const allowed = policyFor(policy, guardrail, s.environment);
      const item = liveCatalog(rows, allowed).get(model);
      const previous = prices.get(model);
      check(item && (!previous || item.pin === previous.pin), "model_unavailable");
      if (previous && !scheduled)
        check(
          item.prompt <= previous.prompt &&
            item.completion <= previous.completion &&
            item.input <= previous.input &&
            item.output <= previous.output,
          "model_unavailable",
        );
      selected = await liveRoute(api, item, allowed, requestFor);
    }
    const { body, limits, input } = requestFor(selected);
    // Free endpoints still need an atomic reservation to enforce concurrency and rate limits.
    const amount = Math.max(
      1,
      maximumCost(body, {
        ...limits,
        maxPromptUsdPerMillion: selected.input,
        maxOutputUsdPerMillion: selected.output,
      }),
    );
    check(
      input <= (selected.maxInput ?? 15000) && Number.isSafeInteger(amount) && amount > 0,
      "invalid_work",
    );
    check(!scheduled || typeof record === "function", "routine_budget");
    if (approved && !scheduled && typeof record === "function") check(amount <= 16536, "invalid_work");
    await authorize();
    s.requireAllowance(owner, g.id, amount, g.credits);
    const funds = s.funding ?? funding;
    const k = await readyKey(g, funds);
    const key = await verified(g, k, model, selected);
    await funds.refresh();
    const newer = funds.pending?.();
    if (newer) await newer;
    await authorize();
    check(keyRow(g.id)?.state === "ready");
    const reservation = typeof record === "function" ? record : record?.reserve;
    s.reserve(
      owner,
      g.id,
      id,
      model,
      amount,
      k.cap,
      (held) => {
        s.run("INSERT INTO ai_route_receipts VALUES(?,?,?,?)", owner, id, selected.pin, selected.provider);
        reservation?.(held);
      },
      funds,
    );
    let response;
    try {
      reserved.set(body, { key, payload: JSON.stringify(body) });
      try {
        response = await api("chat/completions", key, body);
      } finally {
        reserved.delete(body);
      }
      if (onDelta) {
        response = await receiveChat(
          response,
          model,
          onDelta,
          (generation) => recordStreamAndDeferRecovery(owner, id, generation),
          selected.pin,
        );
        s.run("UPDATE ai_retries SET nextAt=? WHERE owner=? AND request=?", Date.now() + 8000, owner, id);
      }
    } catch (error) {
      if (error instanceof RejectedCompletion) {
        s.ledger.tx(() => {
          s.ledger.settleInTransaction(owner, id, "rejected-" + randomUUID(), 0, {}, false);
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
      [model, selected.pin].includes(response.model) && response.usage?.is_byok !== true,
      "pending_reconciliation",
    );
    if (response.usage?.cost != null) {
      const reported = micros(response.usage.cost);
      s.ledger.tx(() => {
        s.run("UPDATE ai_evidence SET reported=? WHERE owner=? AND request=?", reported, owner, id);
        if (reported > amount) rememberExcess(s, owner, id, reported);
      });
    }
    const { message, finish_reason: finish } = response.choices?.[0] ?? {};
    const reply = record?.stage && typeof message?.content !== "string" ? "" : message?.content;
    const calls = body.tools ? message?.tool_calls : undefined;
    check(record?.stage || (typeof reply === "string" && reply.length) || Array.isArray(calls), "pending_reconciliation");
    const answer = { reply, ...(calls ? { calls } : {}), ...(scheduled ? { finish } : {}) };
    let cost;
    try {
      record?.stage?.(id, reply, finish === "stop" && !message?.refusal);
    } finally {
      // A failed delivery write must never prevent reconciliation.
      cost = await reconcile(owner, id).catch(() => undefined);
    }
    return cost === undefined ? { ...answer, pending: true } : { ...answer, cost };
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
    supportsDraftRevisions: true,
    draft,
    disable,
    recover,
    reconcile,
    routineQuote({ model, messages }) {
      if (approved) return 16536;
      const rate = prices.get(model);
      check(rate, "model_unavailable");
      const bytes = Math.min(15000, Buffer.byteLength(JSON.stringify(messages)) + 1536);
      return Math.max(1, Math.ceil(bytes * rate.input + 512 * rate.output));
    },
    installRoutes,
    async refreshRoutes(publish) {
      return installRoutes(await routeSnapshot(api, config, management), publish);
    },
    fundingGuard: funding,
    funding: () => (s.funding ?? funding).refresh(),
    ...periodKeys(s, config, readyKey, metadata, micros),
    ...providerOperations(s, reconcile),
  };
}
