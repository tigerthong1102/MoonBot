// A read-only provider health/usage cache projection for paired owners/admins.
import type { LimitWindowUsage } from "../../shared/limit-reset.ts";
import { ownerOrAdmin } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

const MAX_PROVIDERS = 100;
const STALE_MS = 15 * 60_000;
const MAX_RESET_MS = 366 * 24 * 60 * 60_000;
// Fixed product names only. Never serialize configured labels/IDs, CLI paths, account names, addresses or arbitrary driver values.
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  claudeAgent: "Claude", claudeOperator: "Claude", codex: "Codex", grok: "Grok", grokBuild: "Grok", grokAgent: "Grok",
  antigravityAgent: "Antigravity", opencodeGo: "OpenCode", opencode: "OpenCode", geminiAgent: "Gemini", kimiAgent: "Kimi",
  droidAgent: "Droid", qwenAgent: "Qwen", hermesAgent: "Hermes", clineAgent: "Cline", copilotAgent: "Copilot",
  commandCodeAgent: "Command Code", minimaxCodeAgent: "MiniMax", qoderAgent: "Qoder", kiroAgent: "Kiro", devinAgent: "Devin",
  ompAgent: "OMP", mistralVibeAgent: "Mistral", customAcp: "ACP", pi: "Pi", "openai-compat": "OpenAI-compatible", ollama: "Ollama",
  minimax: "MiniMax", mistral: "Mistral", cerebras: "Cerebras", groq: "Groq", greenference: "Greenference", modelgo: "ModelGo",
  meta: "Meta", museCode: "Muse Code", deepseekAgent: "DeepSeek",
};
interface DiagnosticDeps {
  instances(): readonly { instanceId: string; driverKind: string; enabled: boolean }[];
  health(id: string): { state: "available" | "unavailable"; checkedAt: number } | null;
  usage(id: string): { checkedAt: number; stale: boolean; windows: readonly LimitWindowUsage[] } | null;
  now?(): number;
}
function timestamp(value: unknown, now: number): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= now ? value : null;
}
/** Tagged and bounded; no raw DTO from /api/instances or /api/limit-resets goes to this client. */
export function createProviderDiagnosticsRoutes(deps: DiagnosticDeps): RouteHandler {
  return async ({ auth, path, method, res, json }) => {
    if (path !== "/api/provider-diagnostics" || method !== "GET") return PASS;
    // Default admin scope gates this path before the route. An unpaired loopback browser or service shell is not a phone.
    if (!ownerOrAdmin(auth) || (auth.kind === "loopback" ? !auth.companionDevice : auth.via !== "bearer")) {
      return json(res, 403, { error: "forbidden" });
    }
    res.setHeader("cache-control", "no-store");
    const now = deps.now?.() ?? Date.now();
    const instances = deps.instances().filter((instance) => instance.enabled === true);
    const ordinals = new Map<string, number>();
    const providers = instances.slice(0, MAX_PROVIDERS).map((instance) => {
      const provider = Object.hasOwn(PROVIDER_NAMES, instance.driverKind) ? PROVIDER_NAMES[instance.driverKind]! : "Other";
      const ordinal = (ordinals.get(provider) ?? 0) + 1;
      ordinals.set(provider, ordinal);
      const health = deps.health(instance.instanceId);
      const healthAt = timestamp(health?.checkedAt, now);
      const healthState = healthAt === null || (health?.state !== "available" && health?.state !== "unavailable") ? "unknown"
        : now - healthAt > STALE_MS ? "stale" : health.state;
      const usage = deps.usage(instance.instanceId);
      const usageAt = timestamp(usage?.checkedAt, now);
      // Windows crossing a reset or retained through a failed read are stale, not a current allowance or reset promise.
      const stale = usageAt !== null && (usage?.stale !== false || now - usageAt > STALE_MS || (usage?.windows ?? []).some((line) =>
        typeof line.resetsAt === "number" && (!Number.isSafeInteger(line.resetsAt) || line.resetsAt <= now)));
      const windows = usageAt === null || stale ? [] : (usage?.windows ?? []).filter((line) =>
        ["5-hour", "weekly", "other"].includes(line.window) && Number.isFinite(line.usedPercent) && line.usedPercent >= 0 && line.usedPercent <= 100
      ).slice(0, 3).map((line) => ({
        window: line.window, usedPercent: line.usedPercent,
        resetsAt: typeof line.resetsAt === "number" && Number.isSafeInteger(line.resetsAt) && line.resetsAt > now && line.resetsAt <= now + MAX_RESET_MS
          ? line.resetsAt : null,
      }));
      return { provider, ordinal, healthState, healthAt, usageState: stale ? "stale" : windows.length ? "recorded" : "unknown", usageAt, windows };
    });
    return json(res, 200, { version: 1, cachedAt: now, truncated: instances.length > MAX_PROVIDERS, providers });
  };
}
