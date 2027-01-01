import type { TaskUsage } from "./wire.ts";

type Coverage = NonNullable<TaskUsage["tokenCoverage"]>;
type Counts = Pick<TaskUsage, "input" | "output" | "tokenCoverage" | "lastTurn">;

/** Legacy all-zero records also represented turns without a provider reading. */
export function tokenCoverage(usage: Counts): Coverage {
  if (usage.tokenCoverage) return usage.tokenCoverage;
  if (!usage.input && !usage.output) return "missing";
  return usage.lastTurn && tokenCoverage(usage.lastTurn) !== "complete" ? "partial" : "complete";
}

export function combinedCoverage(previous: TaskUsage, next: Counts): Coverage {
  const current = tokenCoverage(next);
  return !previous.turns || tokenCoverage(previous) === current ? current : "partial";
}

export type SettledUsage = {
  input?: number;
  output?: number;
  cachedInput?: number;
  costUsd: number | null;
  partial?: boolean;
  context?: { tokens?: number; window?: number };
};

const reported = (n: number | undefined): n is number => n !== undefined && Number.isSafeInteger(n) && n >= 0;
const clean = (n: number | undefined) => reported(n) ? n : 0;
const contextCount = (n: number | undefined) => typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;

export function addSettledUsage(previous: TaskUsage | undefined, turn: SettledUsage): TaskUsage {
  const prev: TaskUsage = { input: 0, output: 0, costUsd: null, turns: 0, ...previous };
  const cost = typeof turn.costUsd === "number" && Number.isFinite(turn.costUsd) ? turn.costUsd : null;
  const prevCost = typeof prev.costUsd === "number" ? prev.costUsd : null;
  const input = clean(turn.input);
  const output = clean(turn.output);
  const cached = Math.min(clean(turn.cachedInput), input);
  const hasInput = reported(turn.input);
  const hasOutput = reported(turn.output);
  const reading: Coverage = !hasInput && !hasOutput ? "missing" : turn.partial || !hasInput || !hasOutput ? "partial" : "complete";
  const coverage = combinedCoverage(prev, { input, output, tokenCoverage: reading });
  // Complete nonzero readings already encode coverage in the original registry format.
  const explicit = coverage !== "complete" || (input === 0 && output === 0);
  const lastTurn: NonNullable<TaskUsage["lastTurn"]> = {
    input, output,
    ...(reported(turn.cachedInput) ? { cachedInput: cached } : {}),
    costUsd: cost,
    ...(explicit ? { tokenCoverage: reading } : {}),
  };
  const contextTokens = contextCount(turn.context?.tokens);
  const contextWindow = contextCount(turn.context?.window);
  return {
    input: clean(prev.input) + input,
    output: clean(prev.output) + output,
    ...(reported(prev.cachedInput) || reported(turn.cachedInput)
      ? { cachedInput: Math.min(clean(prev.cachedInput), clean(prev.input)) + cached } : {}),
    costUsd: cost === null ? prevCost : (prevCost ?? 0) + cost,
    turns: prev.turns + 1,
    ...(explicit ? { tokenCoverage: coverage } : {}),
    lastTurn,
    ...(contextTokens > 0
      ? { context: { tokens: contextTokens, ...(contextWindow > 0 ? { window: contextWindow } : {}) } }
      : prev.context ? { context: prev.context } : {}),
  };
}
