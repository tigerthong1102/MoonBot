import type { ProviderBody } from "./openai-chat-refusals.ts";
import type { RuntimeEvent } from "../contracts.ts";
import { UsdTotal } from "../prices.ts";

// A partially reported cost must not stand in for the entire turn.
export function turnCharges() {
  let reported: UsdTotal | undefined;
  let incomplete = false;
  let unpriced: { input: number; output: number; cachedInput: number } | null | undefined;
  return {
    record(usage: Usage | null | undefined) {
      const input = reportedCount(usage?.input), output = reportedCount(usage?.output);
      if (input === undefined || output === undefined) incomplete = true;
      const cost = reportedCount(usage?.costUsd);
      if (cost !== undefined) {
        (reported ??= new UsdTotal()).add(cost);
        return;
      }
      if (input === undefined || output === undefined || unpriced === null) {
        unpriced = null;
        return;
      }
      unpriced ??= { input: 0, output: 0, cachedInput: 0 };
      unpriced.input += input;
      unpriced.output += output;
      unpriced.cachedInput += Math.min(input, reportedCount(usage?.cachedInput) ?? 0);
    },
    receipt(): Pick<Extract<RuntimeEvent, { type: "turn.completed" }>, "cost" | "costUsdExact" | "partialCost" | "usageIncomplete"> {
      const coverage = incomplete ? { usageIncomplete: true as const } : {};
      if (!reported) return { ...coverage, cost: null };
      if (unpriced === undefined) return { ...coverage, ...reported.receipt() };
      return { ...coverage, cost: null, partialCost: { reported: reported.receipt(), unpriced } };
    },
  };
}

export interface Usage {
  costUsd?: number;
  cachedInput?: number;
  input?: number;
  output?: number;
}

export interface CompletionJson extends ProviderBody {
  model?: string;
  choices?: Array<{
    index?: number;
    message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown; reasoning_details?: unknown; tool_calls?: unknown; function_call?: unknown };
    delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown; reasoning_details?: unknown; tool_calls?: unknown; function_call?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; cost?: number };
  /** Groq reports streaming usage in its final x_groq envelope. */
  x_groq?: { usage?: CompletionJson["usage"] };
}

export const reportedCount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

export const usageFrom = (usage: CompletionJson["usage"]): Usage | null =>
  usage
    ? { input: reportedCount(usage.prompt_tokens), output: reportedCount(usage.completion_tokens),
        ...(typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0 ? { costUsd: usage.cost } : {}),
        ...(reportedCount(usage.prompt_tokens_details?.cached_tokens) !== undefined ? { cachedInput: usage.prompt_tokens_details?.cached_tokens } : {}),
      }
    : null;

export const completionUsage = (json: CompletionJson) => json.usage ?? json.x_groq?.usage;
