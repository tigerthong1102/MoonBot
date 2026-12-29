export class RunBudgetReached extends Error {}

export const positive = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

export function capTokens(row: { input: number; output: number; cachedInput?: number }): number {
  const input = positive(row.input);
  return Math.max(0, input - Math.min(positive(row.cachedInput), input)) + positive(row.output);
}
