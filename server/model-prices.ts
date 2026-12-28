// Modified for StartupBot.
import type { ModelPrice, PriceList, PricedTurn } from "./prices.ts";
import { antigravityRateModel } from "./drivers/antigravity-models.ts";
import { codexTierOf } from "./drivers/codex-tier.ts";
import { deepseekRateModel } from "./drivers/deepseek-rate-model.ts";
import { currentPrices } from "./model-manifest/manifest.ts";
import { capTokens } from "./cap-tokens.ts";
import { billableAmount, UsdTotal } from "./prices.ts";
import type { RuntimeEvent } from "./contracts.ts";

export interface ListPrice extends ModelPrice {
  asOf: string;
  source: string;
  changes?: ReadonlyArray<ModelPrice & { from: string }>;
}

export function listPrices(): Readonly<Record<string, ListPrice>> {
  return currentPrices().prices;
}

export function listPriceFor(model: string, at: Date = new Date()): ModelPrice | null {
  const { prices, aliases } = currentPrices();
  const key = model.trim().toLowerCase();
  const entry = prices[aliases.get(key) ?? key];
  if (!entry) return null;
  const day = at.toISOString().slice(0, 10);
  const change = entry.changes?.filter((candidate) => candidate.from <= day).at(-1);
  const current = change ?? entry;
  return {
    inputPerMillion: current.inputPerMillion,
    outputPerMillion: current.outputPerMillion,
    ...(current.cachedInputPerMillion !== undefined ? { cachedInputPerMillion: current.cachedInputPerMillion } : {}),
  };
}

export type CostSource = "reported" | "estimated";

export function estimatePriceFor(turn: Pick<PricedTurn, "driverKind" | "model">, operatorPrices: PriceList | null, at: Date = new Date()): ModelPrice | null {
  // A Codex Fast row (`gpt-5.5+priority`) costs what its base model costs; the usage row keeps the full id.
  const model = turn.driverKind === "codex" ? codexTierOf(turn.model)?.model ?? turn.model
    : turn.driverKind === "antigravityAgent" ? antigravityRateModel(turn.model)
    : turn.driverKind === "deepseekAgent" ? deepseekRateModel(turn.model) : turn.model;
  return operatorPrices?.[`${turn.driverKind}/${turn.model}`] ?? operatorPrices?.[turn.model] ??
    operatorPrices?.[`${turn.driverKind}/${model}`] ?? operatorPrices?.[model] ??
    listPriceFor(model, at) ?? operatorPrices?.default ?? null;
}

export type TurnPricing = Pick<Extract<RuntimeEvent, { type: "turn.completed" }>, "partialCost" | "usageIncomplete">;
type MeteredTurn = PricedTurn & { costUsd: number | null | undefined; tokensPartial?: boolean; capCostUsd?: number } & TurnPricing;

function chargeFor(turn: MeteredTurn, operatorPrices: PriceList | null, at?: Date) {
  if (typeof turn.costUsd === "number" && Number.isFinite(turn.costUsd) && turn.costUsd >= 0) {
    return { amount: turn.costUsd, source: "reported" } as const;
  }
  if (turn.usageIncomplete && !turn.partialCost) return { amount: null, source: "estimated" } as const;
  const unit = estimatePriceFor(turn, operatorPrices, at);
  if (turn.partialCost) {
    const { reported, unpriced } = turn.partialCost;
    if (!unpriced || !unit) return { amount: null, source: "estimated" } as const;
    const estimate = billableAmount({ driverKind: turn.driverKind, model: turn.model, ...unpriced }, { [turn.model]: unit });
    const amount = estimate === null ? null : new UsdTotal()
      .add(UsdTotal.fromReceipt(reported.cost, reported.costUsdExact)).add(estimate);
    return { amount, source: "estimated" } as const;
  }
  return { amount: unit ? billableAmount(turn, { [turn.model]: unit }) : null, source: "estimated" } as const;
}

export function ledgerCost(
  turn: MeteredTurn,
  operatorPrices: PriceList | null,
  at: Date = new Date(),
): { costUsd: number | null; costSource?: CostSource; costUsdExact?: string; capCostUsd?: number; capCostUsdExact?: string } {
  const { amount, source } = chargeFor(turn, operatorPrices, at);
  // Reported charges can cover every call even when a round omitted its tokens.
  // Otherwise only the known per-call subtotal belongs against the cap.
  const partialEstimate = source === "estimated" && turn.tokensPartial && !turn.partialCost;
  if (amount === null || partialEstimate) {
    const cap = turn.capCostUsd;
    if (cap !== undefined && Number.isFinite(cap) && cap >= 0) return { costUsd: null, capCostUsd: cap };
    if (amount === null) return { costUsd: null };
    if (typeof amount === "number") return { costUsd: null, capCostUsd: amount };
    const { cost, costUsdExact } = amount.receipt();
    return { costUsd: null, capCostUsd: cost, ...(costUsdExact ? { capCostUsdExact: costUsdExact } : {}) };
  }
  if (typeof amount === "number") return { costUsd: amount, costSource: source };
  const { cost, ...precision } = amount.receipt();
  return { costUsd: cost, ...precision, costSource: source };
}

export function measuredSpend(model: string, driverKind: string, usage: { input?: number; output?: number; costUsd?: number; cachedInput?: number } | null, prices: PriceList | null) {
  if (usage?.input === undefined || usage.output === undefined) return { tokens: null, usd: usage?.costUsd ?? null };
  const turn = { model, driverKind, input: usage.input, output: usage.output, cachedInput: usage.cachedInput, costUsd: usage.costUsd };
  return { tokens: capTokens(turn), usd: chargeFor(turn, prices).amount };
}
