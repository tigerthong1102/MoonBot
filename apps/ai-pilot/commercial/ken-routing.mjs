// Candidates come from one account's current offers. The selected ID and full price
// still go through normal confirmation, reservation, and provider validation.
export function kenCapabilities(row) {
  const params = new Set(Array.isArray(row.supported_parameters) ? row.supported_parameters : []);
  const maximum = row.top_provider?.max_completion_tokens;
  return {
    maxOutput: Number.isSafeInteger(maximum) && maximum > 0 ? maximum : 768,
    reasoning: params.has("reasoning") || params.has("reasoning_effort"),
    concise: params.has("verbosity"),
    structured: params.has("structured_outputs"),
    tools: params.has("tools") && params.has("tool_choice"),
    created: Number.isSafeInteger(row.created) && row.created > 0 ? row.created : 0,
  };
}

export function kenOutput(capabilities) {
  return capabilities?.reasoning ? Math.max(768, Math.min(3072, capabilities.maxOutput ?? 768)) : 768;
}

export function kenRecommendation(candidates, { budget, selected, decision = true, history = [], now = Date.now() }) {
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
  const strength = ({id, reasoning, maxOutput}) => {
    if (!decision || !reasoning) return 0;
    const name = id.split("/").at(-1).toLowerCase().replace(/[_-]/g, " ");
    const light = /\b(?:tiny|mini|nano|lite|flash|haiku|small|fast)\b/.test(name);
    return (maxOutput >= 2048 ? 3 : 0) + (light ? 0 : /\b(?:opus|pro|ultra|flagship|astra|large)\b/.test(name) ? 3 : 2);
  };
  const score = ({ id, reasoning, concise, structured, tools, created }) =>
    (prior.get(id) === 1 ? 4 : 0) + (concise ? 2 : 0) +
    (decision && reasoning ? 4 : 0) + (structured ? 2 : 0) + (tools ? 1 : 0) +
    (now - generation(created) * 1000 <= 180 * 86400000 ? 1 : 0);
  const choices = offers.filter(({id, maxOutput}) => maxOutput >= 768 && prior.get(id) !== -1 && !id.startsWith("openrouter/") && !id.startsWith("~") &&
    !id.endsWith(":batch") && !id.endsWith(":free"));
  choices.sort((a, b) => strength(b) + score(b) - strength(a) - score(a) ||
    (decision ? generation(b.created) - generation(a.created) : 0) || a.limit - b.limit || a.id.localeCompare(b.id));
  return choices[0]?.id;
}
