import { Fault } from "../ledger.mjs";

// Adding a reviewed route must never change revision 1 or an existing workspace.
export const originalModels = Object.freeze(["openai/gpt-4.1-nano", "openai/gpt-4.1-mini"]);
const versions = new Map([
  [originalModels[0], "openai/gpt-4.1-nano-2025-04-14"],
  [originalModels[1], "openai/gpt-4.1-mini-2025-04-14"],
  ["openai/gpt-6-luna", "openai/gpt-6-luna-20260922"],
]);
export const models = Object.freeze([...versions.keys()]);

export function canonical(model) {
  if (!versions.has(model)) throw new Fault(409, "model_unavailable");
  return versions.get(model);
}

export function workspaceModels({ managedModels }) {
  if (managedModels === undefined) return null;
  if (
    !Array.isArray(managedModels) ||
    !managedModels.length ||
    new Set(managedModels).size !== managedModels.length ||
    !managedModels.every((model) => versions.has(model))
  )
    throw new Fault(409, "invalid_managed_models");
  return Object.freeze([...managedModels]);
}

export function matchesPolicy(data, guardrail, approved) {
  const providers = data?.config?.allowed_providers;
  const allowed = data?.config?.allowed_models;
  return (
    data?.id === guardrail &&
    data.policy_type === "model_availability" &&
    Array.isArray(providers) &&
    providers.length === 1 &&
    providers[0] === "openai" &&
    Array.isArray(allowed) &&
    allowed.length === approved.length &&
    approved.every((model) => allowed.includes(canonical(model)))
  );
}
