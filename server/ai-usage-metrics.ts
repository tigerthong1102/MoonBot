import { BUNDLED_MODEL_MANIFEST as catalog } from "./model-manifest/bundled.ts";
import type { UsageRow } from "./usage-ledger.ts";
import type { ParentPortLike } from "./parent-port.ts";

// Privacy boundary: use public identifiers shipped with the build, never downloaded or operator-defined names.
const models = new Map<string, string>();
for (const name of Object.keys(catalog.prices ?? {})) models.set(name, name);
for (const engine of Object.values(catalog.engines)) {
  for (const model of engine?.models ?? []) {
    for (const name of [model.id, ...(model.aliases ?? [])]) models.set(name.toLowerCase(), model.id);
  }
}
const drivers = new Set(["claudeAgent", "codex", "geminiAgent", "opencodeGo", "qwenAgent", "hermesAgent",
  "clineAgent", "customAcp", "piAgent", "openai-compat", "grokBuild", "grokAgent", "grok", "kimiAgent",
  "droidAgent", "antigravityAgent", "minimax", "mistral", "cerebras", "groq", "deepseekAgent", "copilotAgent"]);
const count = (n?: number) => n !== undefined && Number.isSafeInteger(n) && n >= 0 && n <= 1e9 ? n : undefined;

export function createAiUsageReporter(port?: ParentPortLike | null) {
  let enabled = false;
  port?.on("message", ({ data }) => {
    if (data && typeof data === "object" && "type" in data && data.type === "startupbot:ai-consent") {
      enabled = "enabled" in data && data.enabled === true;
    }
  });
  return (row: UsageRow, reported: boolean) => {
    if (enabled && port && row.trigger.kind !== "user" && row.trigger.email === undefined) reportAiTurn(port, row, reported);
  };
}

function reportAiTurn(port: ParentPortLike, row: UsageRow, reported: boolean) {
  try {
    const source = row.trigger.kind;
    if (!["owner", "routine", "bot", "helper"].includes(source)) return;
    const status = row.outcome?.status;
    const billing = row.billing === "metered" || row.billing === "subscription" ? row.billing : "unknown";
    const cost = row.costUsd;
    const price = typeof cost === "number" && cost >= 0 && cost <= 1e5 &&
      (row.costSource === "reported" || row.costSource === "estimated") ? row.costSource : "unknown";
    const tokens = reported && row.usageStatus !== "unavailable";
    const model = models.get(row.model.trim().toLowerCase());
    port.postMessage({ type: "startupbot:ai-turn", metrics: {
      ai_model: model && model.length <= 100 ? model : "other",
      ai_engine: drivers.has(row.driverKind) ? row.driverKind : "other",
      ai_trigger: source,
      ai_outcome: status && ["ok", "error", "interrupted", "ended"].includes(status) ? status : "unknown",
      ai_billing: billing,
      ai_price_source: price,
      ai_cost_microusd: price !== "unknown" && cost !== null ? Math.round(cost * 1e6) : undefined,
      ai_tokens: tokens ? row.usageStatus === "complete" ? "complete" : "partial" : "unavailable",
      ai_input: tokens ? count(row.input) : undefined,
      ai_cached: tokens ? count(row.cachedInput) : undefined,
      ai_output: tokens ? count(row.output) : undefined,
      ai_tools: count(row.tools),
      ai_tool_errors: count(row.toolErrors),
      ai_duration_ms: row.startedAt && row.endedAt ? count(Date.parse(row.endedAt) - Date.parse(row.startedAt)) : undefined,
    } });
  } catch {}
}
