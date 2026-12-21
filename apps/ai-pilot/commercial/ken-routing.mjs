const dimensions = [
  "intelligence", "finance_and_accounting", "strategy_and_ops", "economics", "engineering",
  "multilingual", "coding", "coding_agent", "agentic", "decision", "legal", "healthcare_and_medical",
];

function catalogScores(row) {
  const source = row.benchmarks?.artificial_analysis;
  const scores = {};
  for (const field of dimensions) {
    const value = source?.[field + "_index"];
    if (Number.isFinite(value) && value > 0 && value <= 100) scores[field] = value;
  }
  return scores;
}

function handoffEffort(reasoning) {
  const supported = reasoning?.supported_efforts;
  const normal = reasoning?.default_effort;
  if (normal === "medium" && reasoning.default_enabled !== false && Array.isArray(supported) && supported.includes("low")) return "low";
}

export function kenCapabilities(row) {
  const params = new Set(Array.isArray(row.supported_parameters) ? row.supported_parameters : []);
  const maximum = row.top_provider?.max_completion_tokens;
  const outputs = row.architecture?.output_modalities;
  return {
    scores: catalogScores(row),
    handoffEffort: params.has("reasoning") ? handoffEffort(row.reasoning) : undefined,
    textOnly: outputs == null || (Array.isArray(outputs) && outputs.length === 1 && outputs[0] === "text"),
    maxOutput: Number.isSafeInteger(maximum) && maximum > 0 ? maximum : 768,
    reasoning: params.has("reasoning") || params.has("reasoning_effort"),
    context: Number.isSafeInteger(row.context_length) && row.context_length > 0 ? row.context_length : 0,
    concise: params.has("verbosity"),
    structured: params.has("structured_outputs"),
    tools: params.has("tools") && params.has("tool_choice"),
    created: Number.isSafeInteger(row.created) && row.created > 0 ? row.created : 0,
  };
}

export function kenOutput(capabilities) {
  return capabilities?.reasoning ? Math.max(768, Math.min(3072, capabilities.maxOutput ?? 768)) : 768;
}

export function automaticCandidate({ id, maxOutput, textOnly }) {
  return maxOutput >= 768 && textOnly !== false && !id.startsWith("openrouter/") && !id.startsWith("~") &&
    !/(?:[:/-](?:batch|free|contributor))$/i.test(id);
}

function measuredPeers(choices, dimension) {
  const scored = choices.filter(row => Number.isFinite(row.scores?.[dimension]));
  if (!scored.length) return;
  const best = Math.max(...scored.map(row => row.scores[dimension]));
  return scored.filter(row => row.scores[dimension] >= best - 1);
}

export function kenRecommendation(candidates, { budget, selected, decision = true, history = [], now = Date.now(), dimension = "intelligence" }) {
  if (!Number.isSafeInteger(budget) || budget <= 0) return;
  const offers = candidates.filter(({ limit }) => Number.isSafeInteger(limit) && limit > 0 && limit <= budget);
  if (selected) return offers.find(item => item.id === selected)?.id;
  const prior = new Map();
  for (const task of history) {
    if (!task.ken || !task.model || prior.has(task.model)) continue;
    if (task.incomplete || task.status === "rejected") prior.set(task.model, -1);
    else if (task.status === "accepted") prior.set(task.model, 1);
  }
  const generation = created => Number.isSafeInteger(created) && created > 0 && created * 1000 <= now ? created : 0;
  const strength = ({id, reasoning, maxOutput, structured, concise}) => {
    if (!decision) return Number(structured === true) + Number(concise === true);
    if (!reasoning) return 0;
    const name = id.split("/").at(-1).toLowerCase().replace(/[_-]/g, " ");
    const light = /\b(?:tiny|mini|nano|lite|flash|haiku|small|fast)\b/.test(name);
    const high = /\b(?:opus|pro|ultra|flagship|astra|fable|large)\b/.test(name);
    return 1 + (maxOutput >= 2048 ? 4 : 0) + (light ? 0 : high ? 3 : 2);
  };
  const choices = offers.filter(row => automaticCandidate(row) && prior.get(row.id) !== -1);
  if (!choices.length) return;
  let comparable = measuredPeers(choices,dimension) ?? measuredPeers(choices,"intelligence");
  if (!comparable) {
    const score = row => strength(row) * 2 + Number(prior.get(row.id) === 1);
    const best = Math.max(...choices.map(score));
    const peers = choices.filter(row => score(row) === best);
    const newest = Math.max(...peers.map(row => generation(row.created)));
    comparable = peers.filter(row => !decision || newest - generation(row.created) <= 7 * 86400);
  }
  const cost = row => row.estimate ?? row.limit;
  comparable.sort((a, b) => cost(a) - cost(b) || generation(b.created) - generation(a.created) ||
    a.limit - b.limit || a.id.localeCompare(b.id));
  return comparable[0].id;
}
