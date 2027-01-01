// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/state/store", () => ({
  api: vi.fn(),
  useStore: () => ({ state: { bots: [], instances: [] } }),
}));

import type { InsightEntry, InsightTotals, UsageInsights } from "../../../shared/usage-insights";
import { api } from "@/state/store";
import { Breakdown, Overview, Shares, UsageInsightsPanel } from "./UsageInsights";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

const totals = (over: Partial<InsightTotals> = {}): InsightTotals => ({
  input: 1_000,
  cachedInput: 0,
  output: 500,
  reasoning: 0,
  turns: 4,
  costUsd: 0,
  unpriced: 0,
  errors: 0,
  tools: 0,
  durationMs: 0,
  timedTurns: 0,
  activeDays: 1,
  days: 30,
  ...over,
});

const modelEntry = (over: Partial<InsightEntry> = {}): InsightEntry => ({
  key: "model:claudeAgent/claude-sonnet-5-5",
  label: "claude-sonnet-5-5",
  input: 1_000,
  cachedInput: 0,
  output: 500,
  reasoning: 0,
  turns: 4,
  costUsd: 0,
  errors: 0,
  durationMs: 0,
  timedTurns: 0,
  ...over,
});

const personEntry = (over: Partial<InsightEntry> = {}): InsightEntry => ({
  key: "user:alice",
  label: "Alice",
  input: 1_000,
  cachedInput: 0,
  output: 500,
  reasoning: 0,
  turns: 4,
  costUsd: 0,
  errors: 0,
  durationMs: 0,
  timedTurns: 0,
  ...over,
});

const baseInsights = (
  models: InsightEntry[],
  totalOver: Partial<InsightTotals>,
  previousOver: Partial<InsightTotals> = {},
  people: InsightEntry[] = [],
): UsageInsights => ({
  from: "2026-11-01",
  to: "2026-11-30",
  timeZone: "UTC",
  totals: totals(totalOver),
  previous: totals({ costUsd: null, turns: 0, ...previousOver }),
  unit: "day",
  buckets: [{
    start: "2026-11-01",
    input: 1_000,
    cachedInput: 0,
    output: 500,
    reasoning: 0,
    turns: 4,
    costUsd: totalOver.costUsd ?? 0,
    billedCostUsd: totalOver.billedCostUsd ?? (totalOver.costUsd ?? 0),
    planCostUsd: totalOver.planCostUsd ?? 0,
    unpriced: 0,
    errors: 0,
    durationMs: 0,
    timedTurns: 0,
    models: { [models[0]!.key]: 1_500 },
    modelCosts: { [models[0]!.key]: totalOver.costUsd ?? 0 },
  }],
  hours: Array.from({ length: 7 }, () => Array<number>(24).fill(0)),
  models,
  bots: [],
  engines: [],
  people,
  routines: [],
  departments: [],
});

const labelOf = (_kind: "bot" | "user" | "routine" | "department", entry: Pick<InsightEntry, "key" | "label">) => entry.label;

it("hides earlier insights until the selected period loads and drops stale totals when refresh fails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const data = baseInsights([modelEntry()], { input: 10, output: 4 });
  let finish!: (value: UsageInsights) => void;
  const read = vi.mocked(api).mockReset().mockResolvedValueOnce(data)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockRejectedValueOnce(new Error("Unavailable"));
  const show = (from: string, version = 0) => act(async () => {
    root.render(createElement(UsageInsightsPanel, { range: { from, to: data.to }, version, metric: "tokens", groupLabel: labelOf, card: "" }));
  });
  const hero = () => host.querySelector('[data-testid="insight-hero"]');
  try {
    await show(data.from);
    expect(hero()?.textContent).toContain("14");
    await show(data.to);
    expect(hero()).toBeNull();
    expect(read.mock.calls[1]?.[0]).toContain("tz=");
    await act(async () => finish({ ...data, from: data.to, totals: { ...data.totals, input: 20 } }));
    expect(hero()?.textContent).toContain("24");
    await show(data.to, 1);
    expect(hero()).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Unavailable");
  } finally {
    vi.unstubAllGlobals();
  }
});

const renderOverview = (data: UsageInsights, metric: "cost" | "tokens" = "cost") => flushSync(() => {
  root.render(createElement(Overview, { data, metric }));
});

const renderShares = (data: UsageInsights, metric: "cost" | "tokens" = "cost") => flushSync(() => {
  root.render(createElement(Shares, { data, metric, groupLabel: labelOf }));
});

const renderBreakdown = (data: UsageInsights, metric: "cost" | "tokens" = "cost") => flushSync(() => {
  root.render(createElement(Breakdown, { data, metric, groupLabel: labelOf }));
});

describe("Incomplete token reports", () => {
  it("shows the measured lower bound of a single incomplete tool loop", () => {
    const row = { input: 10, output: 2, cachedInput: 0, turns: 1, unmeasuredTurns: 1 };
    renderOverview(baseInsights([modelEntry(row)], row), "tokens");
    expect(host.querySelector('[data-testid="insight-hero"]')?.textContent).toContain("≥ 12");
    expect(host.textContent).not.toContain("%");
  });

  it("distinguishes a missing provider from measured providers in the same bucket and keeps zero readings", () => {
    const first = modelEntry({ input: 10, output: 4 });
    const second = modelEntry({ key: "model:codex/gpt-5.5", label: "gpt-5.5", input: 0, output: 0, turns: 2, unmeasuredTurns: 1 });
    const data = baseInsights([first, second], { input: 10, output: 4, turns: 6, unmeasuredTurns: 1 });
    const bucket = data.buckets[0]!;
    bucket.models = { [first.key]: 14 };
    bucket.unmeasuredTurns = 1;
    bucket.unmeasuredModels = { [second.key]: true };
    data.buckets.push({ ...bucket, start: "2026-11-02", turns: 1, unmeasuredTurns: 0, unmeasuredModels: undefined, models: { [second.key]: 0 } });
    renderOverview(data, "tokens");
    expect([...host.querySelectorAll("tbody td")].map(cell => cell.textContent)).toEqual(["14", "—", "0", "0"]);
  });

  it("distinguishes a measured zero from missing usage and suppresses shares across providers and models", () => {
    const zero = { turns: 1, input: 0, output: 0, unmeasuredTurns: 0 };
    const partial = { turns: 2, input: 10, output: 4, unmeasuredTurns: 1 };
    const data = baseInsights([
      modelEntry(partial),
      modelEntry({ ...zero, key: "model:codex/gpt-5.5", label: "gpt-5.5", unmeasuredTurns: 1 }),
    ], { ...partial, turns: 3, unmeasuredTurns: 2 }, {}, [personEntry({ ...partial, turns: 3, unmeasuredTurns: 2 })]);
    renderOverview(data, "tokens");
    expect(host.querySelector('[data-testid="insight-hero"]')?.textContent).toContain("≥ 14");
    expect(host.querySelector('[aria-label="Providers"]')?.textContent).toMatch(/Anthropic.*≥ 14.*OpenAI.*—/);
    expect(host.textContent).not.toContain("%");
    renderBreakdown(data, "tokens");
    expect(host.textContent).toMatch(/≥ 14.*gpt-5.5.*—$/);
    expect(host.textContent).not.toContain("%");
    renderShares(data, "tokens");
    expect(host.textContent).not.toContain("%");
    expect(host.querySelector('[role="img"]')).toBeNull();
    renderOverview(baseInsights([modelEntry({ ...zero, unmeasuredTurns: 1 })], { ...zero, unmeasuredTurns: 1 }), "tokens");
    expect(host.querySelector('[data-testid="insight-hero"] span:nth-child(2)')?.textContent).toBe("—");
    renderOverview(baseInsights([modelEntry(zero)], zero), "tokens");
    expect(host.querySelector('[data-testid="insight-hero"] span:nth-child(2)')?.textContent).toBe("0");
  });

  it("keeps spend shares but omits token changes when either period lacks usage", () => {
    const row = { input: 10, output: 4, turns: 2, unmeasuredTurns: 1, costUsd: 2 };
    const data = baseInsights([modelEntry(row)], row);
    renderOverview(data, "cost");
    expect(host.textContent).toContain("100% of spend");
    expect(host.textContent).toContain("≥ 14 tokens");
    renderOverview(baseInsights([modelEntry()], {}, row), "tokens");
    expect(host.querySelector('[data-testid="insight-hero"]')?.textContent).not.toContain("%");
  });
});

describe("Price coverage", () => {
  it("keeps a provider on the chart when its only recorded cost or token count is zero", () => {
    const row = { turns: 1, input: 0, output: 0, costUsd: 0 };
    const model = modelEntry(row);
    const data = baseInsights([model], row);
    data.buckets[0]!.models = { [model.key]: 0 };
    renderOverview(data);
    expect(host.querySelector("tbody td")?.textContent).toBe("$0");
    renderOverview(data, "tokens");
    expect(host.querySelector("tbody td")?.textContent).toBe("0");
  });

  it("leaves an unknown price blank in the overview, provider, chart and people breakdown", () => {
    const unpriced = { turns: 1, costUsd: null, unpriced: 1 };
    const model = modelEntry(unpriced);
    const data = baseInsights([model], unpriced, { costUsd: 1 }, [personEntry(unpriced)]);
    Object.assign(data.buckets[0]!, { turns: 1, unpriced: 1, modelCosts: {}, unpricedModels: { [model.key]: true } });
    renderOverview(data);
    expect(host.querySelector('[data-testid="insight-hero"] span:nth-child(2)')?.textContent).toBe("—");
    expect(host.textContent).toContain("Turns with no price");
    expect(host.querySelector('[aria-label="Providers"]')?.textContent).toContain("—");
    expect(host.querySelector("tbody td")?.textContent).toBe("—");
    expect(host.textContent).not.toMatch(/%|\$0/);
    renderShares(data);
    expect(host.textContent).not.toContain("$0");
    renderBreakdown(data);
    expect(host.textContent).not.toMatch(/%|\$0/);
  });

  it("keeps a person's exact spend and token counts when another person's data is partial", () => {
    const total = { turns: 3, costUsd: 7.25, unpriced: 1, input: 29, output: 0, unmeasuredTurns: 1 };
    const data = baseInsights([modelEntry(total)], total, {}, [
      personEntry({ turns: 1, costUsd: 5, input: 20, output: 0 }),
      personEntry({ key: "user:bob", label: "Bob", turns: 2, costUsd: 2.25, unpriced: 1, input: 9, output: 0, unmeasuredTurns: 1 }),
    ]);
    const people = () => host.querySelector('[data-testid="insight-mix"]')!.nextElementSibling!;
    const rows = () => Array.from(people().querySelectorAll("li"), row => row.textContent);
    renderShares(data, "cost");
    expect(rows()).toEqual(["Alice$5.00", "Bob≥ $2.25"]);
    expect(people().textContent).toContain("≥ $7.25");
    expect(people().textContent).not.toContain("%");
    expect(people().querySelector('[role="img"]')).toBeNull();
    renderShares(data, "tokens");
    expect(rows()).toEqual(["Alice20", "Bob≥ 9"]);
    expect(people().textContent).toContain("≥ 29");
    expect(people().textContent).not.toContain("%");
  });

  it("marks Other as a lower bound only when a grouped person has an unpriced turn", () => {
    const total = { turns: 10, costUsd: 45, unpriced: 1 };
    const people = Array.from({ length: 9 }, (_, i) =>
      personEntry({ key: "user:" + i, label: "Person " + i, turns: 1, costUsd: 9 - i }));
    const other = () => host.querySelector('[data-testid="insight-mix"]')!.nextElementSibling!.querySelector("li:last-child")?.textContent;
    const data = baseInsights([modelEntry(total)], total, {}, people);
    Object.assign(people[0]!, { turns: 2, unpriced: 1 });
    renderShares(data);
    expect(other()).toBe("Other$3.00");
    Object.assign(people[0]!, { turns: 1, unpriced: 0 });
    Object.assign(people[8]!, { turns: 2, unpriced: 1 });
    renderShares(data);
    expect(other()).toBe("Other≥ $3.00");
  });

  it("displays measured partial spend without overstating it or comparing incomplete periods", () => {
    const row = { turns: 2, unpriced: 1, costUsd: 0.1234569 };
    const data = baseInsights([modelEntry(row)], row, { costUsd: 1 }, [personEntry(row)]);
    renderOverview(data);
    expect(host.querySelector('[data-testid="insight-hero"]')?.textContent).toContain("≥ $0.123456");
    expect(host.querySelector('[aria-label="Providers"]')?.textContent).toContain("≥ $0.123456");
    expect(host.textContent).not.toContain("%");
    renderBreakdown(data);
    expect(host.textContent).not.toContain("%");
    renderShares(data);
    expect(host.querySelector('[data-testid="insight-mix"]')?.nextElementSibling?.textContent).not.toContain("%");
    renderOverview(baseInsights([modelEntry()], { costUsd: 0 }, row));
    const hero = host.querySelector('[data-testid="insight-hero"]')!;
    expect(hero.textContent).toContain("$0");
    expect(hero.textContent).not.toContain("%");
    renderOverview(baseInsights([modelEntry()], { costUsd: 0 }, { costUsd: 1 }));
    expect(host.querySelector('[data-testid="insight-hero"]')?.textContent).toContain("100%");
  });
});

describe("Spending Overview plan vs billed separation", () => {
  it("headlines $0.00 billed and labels subscription usage as estimated plan value", () => {
    const data = baseInsights(
      [modelEntry({ costUsd: 2.78, billedCostUsd: 0, planCostUsd: 2.78 })],
      { costUsd: 2.78, billedCostUsd: 0, planCostUsd: 2.78 },
    );
    renderOverview(data, "cost");
    const hero = host.querySelector('[data-testid="insight-hero"]')!;
    expect(hero.querySelectorAll("span")[1]?.textContent).toBe("$0");
    expect(hero.textContent).toContain("$2.78 estimated value on your plans");
    const list = host.querySelector('[aria-label="Providers"]')!;
    expect(list.textContent).toContain("Anthropic");
    expect(list.textContent).toContain("On plan");
    expect(list.textContent).toContain("On plan · not billed");
    expect(list.textContent).toContain("$2.78");
    expect(list.textContent).not.toContain("100% of spend");
    expect(host.textContent).toContain("Includes estimated plan value");
    const note = [...host.querySelectorAll("span")].find((el) => el.textContent === "Includes estimated plan value");
    expect(note?.className).toContain("text-[12px]");
    expect(note?.className).not.toContain("text-[11px]");
  });

  it("computes spend shares out of billed spend when metered and plan usage coexist", () => {
    const data = baseInsights(
      [
        modelEntry({ key: "model:codex/gpt-5.5", label: "gpt-5.5", costUsd: 1, billedCostUsd: 1, planCostUsd: 0 }),
        modelEntry({ key: "model:claudeAgent/claude-sonnet-5-5", costUsd: 5, billedCostUsd: 2, planCostUsd: 3 }),
      ],
      { costUsd: 6, billedCostUsd: 3, planCostUsd: 3 },
    );
    renderOverview(data, "cost");
    const hero = host.querySelector('[data-testid="insight-hero"]')!;
    expect(hero.textContent).toContain("$3.00");
    expect(hero.textContent).toContain("$3.00 estimated value on your plans");
    const items = [...host.querySelectorAll('[aria-label="Providers"] li')].map((li) => li.textContent ?? "");
    expect(items[0]).toContain("Anthropic");
    expect(items[0]).toContain("$2.00");
    expect(items[0]).toContain("67% of spend");
    expect(items[0]).toContain("$3.00 on plan");
    expect(items[1]).toContain("OpenAI");
    expect(items[1]).toContain("$1.00");
    expect(items[1]).toContain("33% of spend");
    expect(host.textContent).toContain("Includes estimated plan value");
  });

  it("keeps pure billed and token views free of plan annotations", () => {
    const pureBilled = baseInsights(
      [modelEntry({ costUsd: 2.5, billedCostUsd: 2.5, planCostUsd: 0 })],
      { costUsd: 2.5, billedCostUsd: 2.5, planCostUsd: 0 },
    );
    renderOverview(pureBilled, "cost");
    expect(host.textContent).toContain("$2.50");
    expect(host.textContent).not.toContain("estimated value on your plans");
    expect(host.textContent).not.toContain("On plan");
    expect(host.textContent).not.toContain("Includes estimated plan value");

    const withPlan = baseInsights(
      [modelEntry({ costUsd: 2.78, billedCostUsd: 0, planCostUsd: 2.78, input: 1_200, output: 300 })],
      { costUsd: 2.78, billedCostUsd: 0, planCostUsd: 2.78, input: 1_200, output: 300 },
    );
    renderOverview(withPlan, "tokens");
    expect(host.textContent).not.toContain("estimated value on your plans");
    expect(host.textContent).not.toContain("Includes estimated plan value");
    expect(host.textContent).toContain("100% of tokens");
  });

  it("excludes plan-only usage from Shares spend by person while preserving billed shares and plan note", () => {
    const purePlan = baseInsights(
      [modelEntry({ costUsd: 2.78, billedCostUsd: 0, planCostUsd: 2.78 })],
      { costUsd: 2.78, billedCostUsd: 0, planCostUsd: 2.78 },
      {},
      [personEntry({ costUsd: 2.78, billedCostUsd: 0, planCostUsd: 2.78 })],
    );
    renderShares(purePlan, "cost");
    expect(host.textContent).toContain("$2.78 estimated value on your plans");
    expect(host.textContent).not.toContain("100%");

    const mixed = baseInsights(
      [modelEntry({ costUsd: 6, billedCostUsd: 3, planCostUsd: 3 })],
      { costUsd: 6, billedCostUsd: 3, planCostUsd: 3 },
      {},
      [
        personEntry({ key: "user:alice", label: "Alice", costUsd: 5, billedCostUsd: 2, planCostUsd: 3 }),
        personEntry({ key: "user:bob", label: "Bob", costUsd: 1, billedCostUsd: 1, planCostUsd: 0 }),
      ],
    );
    renderShares(mixed, "cost");
    expect(host.textContent).toContain("$3.00 estimated value on your plans");
    expect(host.textContent).toContain("Alice");
    expect(host.textContent).toContain("$2.00");
    expect(host.textContent).toContain("67%");
    expect(host.textContent).toContain("Bob");
    expect(host.textContent).toContain("$1.00");
    expect(host.textContent).toContain("33%");

    renderShares(purePlan, "tokens");
    expect(host.textContent).not.toContain("estimated value on your plans");
  });

  it("separates billed spend from plan estimates in Breakdown across model rows and time buckets", () => {
    const purePlan = baseInsights(
      [modelEntry({ costUsd: 2.78, billedCostUsd: 0, planCostUsd: 2.78 })],
      { costUsd: 2.78, billedCostUsd: 0, planCostUsd: 2.78 },
    );
    renderBreakdown(purePlan, "cost");
    expect(host.textContent).toContain("$0");
    expect(host.textContent).toContain("$2.78 on plan");
    expect(host.textContent).not.toContain("100%");

    const mixed = baseInsights(
      [
        modelEntry({ key: "model:codex/gpt-5.5", label: "gpt-5.5", costUsd: 1, billedCostUsd: 1, planCostUsd: 0 }),
        modelEntry({ key: "model:claudeAgent/claude-sonnet-5-5", costUsd: 5, billedCostUsd: 2, planCostUsd: 3 }),
      ],
      { costUsd: 6, billedCostUsd: 3, planCostUsd: 3 },
    );
    renderBreakdown(mixed, "cost");
    const rows = [...host.querySelectorAll('[data-testid="insight-breakdown"] [role="row"]')].slice(1).map((row) => row.textContent ?? "");
    expect(rows[0]).toContain("claude-sonnet-5-5");
    expect(rows[0]).toContain("$2.00");
    expect(rows[0]).toContain("$3.00 on plan");
    expect(rows[0]).toContain("67%");
    expect(rows[1]).toContain("gpt-5.5");
    expect(rows[1]).toContain("$1.00");
    expect(rows[1]).toContain("33%");

    const pureBilled = baseInsights(
      [modelEntry({ costUsd: 2.5, billedCostUsd: 2.5, planCostUsd: 0 })],
      { costUsd: 2.5, billedCostUsd: 2.5, planCostUsd: 0 },
    );
    renderBreakdown(pureBilled, "cost");
    expect(host.textContent).toContain("$2.50");
    expect(host.textContent).not.toContain("on plan");

    renderBreakdown(purePlan, "cost");
    const select = host.querySelector("select")!;
    flushSync(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
      setter?.call(select, "time");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.textContent).toContain("$0");
    expect(host.textContent).toContain("$2.78 on plan");

    renderBreakdown(purePlan, "tokens");
    expect(host.textContent).toContain("$2.78");
    expect(host.textContent).not.toContain("on plan");

    const tokensSelect = host.querySelector("select")!;
    flushSync(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
      setter?.call(tokensSelect, "time");
      tokensSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.textContent).toContain("$2.78");
    expect(host.textContent).not.toContain("on plan");
  });
});
