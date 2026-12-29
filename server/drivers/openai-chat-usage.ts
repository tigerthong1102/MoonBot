import type { ProviderBody } from "./openai-chat-refusals.ts";
import { UsdTotal } from "../prices.ts";

// A partially reported cost must not stand in for the entire turn.
export function turnCharges() {
  let total: UsdTotal | null | undefined;
  return {
    record(cost?: number) {
      const value = reportedCount(cost);
      if (value === undefined) total = null;
      else if (total !== null) (total ??= new UsdTotal()).add(value);
    },
    receipt: () => total?.receipt() ?? { cost: null },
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
