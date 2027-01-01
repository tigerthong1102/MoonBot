import { describe, expect, it } from "vitest";
import { daysBetween, insightReadRange, summarizeInsights, usageReportRange, validTimeZone } from "./usage-insights.ts";
import type { UsageRow } from "./usage-ledger.ts";

const row = (at: string, extra: Partial<UsageRow> = {}): UsageRow => ({
  at, botId: "b1", botName: "Writer", threadId: "t", instanceId: "claude", driverKind: "claudeAgent", model: "claude-sonnet-5-5",
  input: 1_000, output: 200, cachedInput: 400, costUsd: 0.5, trigger: { kind: "owner" }, ...extra,
});

describe("usageReportRange", () => {
  const report = (day: string, tz?: string) => usageReportRange(new URLSearchParams({ from: day, to: day, ...(tz && { tz }) }));

  it("matches local insights across the UTC boundary and preserves the paired UTC default", () => {
    const day = "2026-12-29";
    const zone = "Asia/Ho_Chi_Minh";
    const result = report(day, zone)!;
    expect(result.from.toISOString()).toBe("2026-12-28T17:00:00.000Z");
    expect(result.to.toISOString()).toBe("2026-12-29T16:59:59.999Z");
    expect(result.localDay?.("2026-12-28T18:00:00.000Z")).toBe(day);
    expect(report(day)?.from.toISOString()).toBe("2026-12-29T00:00:00.000Z");
    expect(report(day, "bad/zone")).toBeNull();
    expect(report("2026-12-42", zone)).toBeNull();
  });

  it.each([["2026-03-08", 23], ["2026-11-01", 25]] as const)("covers the whole local day on %s", (day, hours) => {
    const result = report(day, "America/New_York")!;
    expect(result.to.getTime() - result.from.getTime() + 1).toBe(hours * 3600000);
  });
});

describe("summarizeInsights", () => {
  it("uses the ledger date when a turn starts before local midnight", () => {
    const rows = [row("2026-12-28T17:01:00Z", { startedAt: "2026-12-28T16:59:00Z" })];
    const report = (day: string) => summarizeInsights(rows, { from: day, to: day }, "Asia/Ho_Chi_Minh");
    expect(report("2026-12-28").totals.turns).toBe(0);
    const today = report("2026-12-29");
    expect(today.totals.turns).toBe(1);
    expect(today.previous.turns).toBe(0);
    expect(today.buckets[0]!.turns).toBe(1);
  });

  it("keeps the measured part of a multi-request turn without implying a complete total", () => {
    const rows = [row("2026-11-03T14:10:00Z", { input: 10, cachedInput: 0, output: 2, tokensReported: true, tokensPartial: true })];
    const result = summarizeInsights(rows, { from: "2026-11-03", to: "2026-11-03" }, "UTC");
    const key = result.models[0]!.key;
    expect(result.buckets[14]!.models[key]).toBe(12);
    expect(result.buckets[14]!.unmeasuredModels?.[key]).toBe(true);
    for (const group of [result.totals, result.bots[0], result.models[0], result.buckets[14]]) {
      expect(group).toMatchObject({ turns: 1, unmeasuredTurns: 1, input: 10, output: 2 });
    }
  });

  it("tracks missing counts independently of prices, explicit zeroes, dates and grouping", () => {
    const zero = { input: 0, output: 0, cachedInput: 0 };
    const at = "2026-11-03T14:10:00Z";
    const insights = summarizeInsights([
      row(at, { input: 10, output: 4, cachedInput: 3 }),
      row(at, { ...zero, tokensReported: false }),
      row("2026-11-03T15:10:00Z", { ...zero, botId: "zero", tokensReported: true }),
      row("2026-11-02T15:10:00Z", zero),
    ], { from: "2026-11-03", to: "2026-11-03" }, "UTC");
    expect(insights.totals).toMatchObject({ input: 7, cachedInput: 3, output: 4, costUsd: 1.5, turns: 3, unmeasuredTurns: 1 });
    expect(insights.previous).toMatchObject({ turns: 1, unmeasuredTurns: 1 });
    expect(insights.buckets[14]).toMatchObject({ turns: 2, unmeasuredTurns: 1 });
    const key = insights.models[0]!.key;
    expect(insights.buckets[14]!.unmeasuredModels).toEqual({ [key]: true });
    expect(insights.buckets[14]!.models[key]).toBe(11);
    expect(insights.buckets[15]!.models[key]).toBe(0);
    expect(insights.buckets[15]!.unmeasuredTurns ?? 0).toBe(0);
    expect(insights.bots[0]).toMatchObject({ turns: 2, unmeasuredTurns: 1 });
    expect(insights.bots[1]!.unmeasuredTurns ?? 0).toBe(0);
    expect(insights.models[0]).toMatchObject({ turns: 3, unmeasuredTurns: 1 });
  });

  it("buckets by the viewer's local day, zero-fills the period and compares it with the days before", () => {
    const rows = [
      row("2026-11-02T20:00:00Z"), // Nov 3 in Kolkata
      row("2026-11-03T03:00:00Z", { model: "gpt-5.5-codex", driverKind: "codex", costUsd: 0.25, outcome: { status: "error" } }),
      row("2026-10-31T10:00:00Z", { costUsd: 1 }),
      row("2026-10-20T10:00:00Z", { costUsd: 9 }),
    ];
    const insights = summarizeInsights(rows, { from: "2026-11-01", to: "2026-11-03" }, "Asia/Kolkata");
    expect(insights.unit).toBe("day");
    expect(insights.buckets.map((bucket) => [bucket.start, bucket.turns])).toEqual([["2026-11-01", 0], ["2026-11-02", 0], ["2026-11-03", 2]]);
    expect(insights.buckets[2]!.models).toEqual({ "model:claudeAgent/claude-sonnet-5-5": 800, "model:codex/gpt-5.5-codex": 800 });
    expect(insights.totals).toMatchObject({ turns: 2, costUsd: 0.75, input: 1_200, cachedInput: 800, output: 400, errors: 1, activeDays: 1, days: 3 });
    expect(insights.previous).toMatchObject({ turns: 1, costUsd: 1 });
    expect(insights.models.map((entry) => entry.key)).toEqual(["model:claudeAgent/claude-sonnet-5-5", "model:codex/gpt-5.5-codex"]);
    expect(insights.hours[2]![1]! + insights.hours[2]![8]!).toBe(2);
    expect(insights.routines.map((entry) => entry.key)).toEqual(["manual"]);
    expect(insights.departments.map((entry) => entry.key)).toEqual(["department:"]);
  });

  it("uses hours for a single day and never counts a turn with no price as free", () => {
    const insights = summarizeInsights([row("2026-11-03T14:10:00Z", { costUsd: null })], { from: "2026-11-03", to: "2026-11-03" }, "UTC");
    expect(insights.unit).toBe("hour");
    expect(insights.buckets).toHaveLength(24);
    expect(insights.buckets[14]).toMatchObject({ start: "2026-11-03T14", turns: 1 });
    expect(insights.totals).toMatchObject({ costUsd: null, unpriced: 1 });
    expect(insights.models[0]).toMatchObject({ costUsd: null, unpriced: 1 });
    expect(insights.buckets[14]!.modelCosts).toEqual({});
    expect(insights.buckets[14]!.unpricedModels).toEqual({ [insights.models[0]!.key]: true });
  });

  it("keeps a measured zero separate from an unpriced turn of the same model", () => {
    const day = "2026-11-03";
    const insights = summarizeInsights([
      row(day + "T14:10:00Z", { costUsd: 0 }),
      row(day + "T14:11:00Z", { costUsd: null }),
    ], { from: day, to: day }, "UTC");
    const model = insights.models[0]!;
    expect(model).toMatchObject({ costUsd: 0, unpriced: 1, turns: 2 });
    expect(insights.buckets[14]!.modelCosts).toEqual({ [model.key]: 0 });
    expect(insights.buckets[14]!.unpricedModels).toEqual({ [model.key]: true });
  });

  it("separates billed spend from subscription-covered plan value without floating-point residue", () => {
    const purePlan = summarizeInsights([
      row("2026-11-03T10:00:00Z", { costUsd: 0.1, billing: "subscription" }),
      row("2026-11-03T11:00:00Z", { costUsd: 0.2, billing: "subscription" }),
    ], { from: "2026-11-03", to: "2026-11-03" }, "UTC");
    expect(purePlan.totals).toMatchObject({ billedCostUsd: 0, planCostUsd: expect.closeTo(0.3, 12) });
    expect(purePlan.models[0]).toMatchObject({ billedCostUsd: 0, planCostUsd: expect.closeTo(0.3, 12) });
    expect(purePlan.buckets[10]).toMatchObject({ costUsd: 0.1, billedCostUsd: 0, planCostUsd: 0.1 });
    expect(purePlan.buckets[11]).toMatchObject({ costUsd: 0.2, billedCostUsd: 0, planCostUsd: 0.2 });

    const asked: string[] = [];
    const mixed = summarizeInsights([
      row("2026-11-03T10:00:00Z", { instanceId: "claude", costUsd: 2, billing: "subscription" }),
      row("2026-11-03T11:00:00Z", { instanceId: "claude", costUsd: 1, billing: "metered" }),
      row("2026-11-03T12:00:00Z", { instanceId: "openai", driverKind: "codex", model: "gpt-5.5", costUsd: 0.5 }),
      row("2026-11-02T12:00:00Z", { instanceId: "claude", costUsd: 0.75 }),
    ], { from: "2026-11-03", to: "2026-11-03" }, "UTC", (id) => {
      asked.push(id);
      return id === "claude";
    });
    expect(asked).toEqual(["openai", "claude"]);
    expect(mixed.totals).toMatchObject({ billedCostUsd: 1.5, planCostUsd: 2 });
    expect(mixed.previous).toMatchObject({ billedCostUsd: 0, planCostUsd: 0.75 });
    expect(mixed.buckets[10]).toMatchObject({ costUsd: 2, billedCostUsd: 0, planCostUsd: 2 });
    expect(mixed.buckets[11]).toMatchObject({ costUsd: 1, billedCostUsd: 1, planCostUsd: 0 });
    expect(mixed.buckets[12]).toMatchObject({ costUsd: 0.5, billedCostUsd: 0.5, planCostUsd: 0 });
    expect(mixed.models.find((entry) => entry.key === "model:claudeAgent/claude-sonnet-5-5")).toMatchObject({
      billedCostUsd: 1,
      planCostUsd: 2,
    });
    expect(mixed.models.find((entry) => entry.key === "model:codex/gpt-5.5")).toMatchObject({
      billedCostUsd: 0.5,
      planCostUsd: 0,
    });
  });
});

describe("insight helpers", () => {
  it("accepts only zones the runtime knows", () => {
    expect(validTimeZone("Europe/Berlin")).toBe("Europe/Berlin");
    expect(validTimeZone("Mars/Olympus")).toBeNull();
    expect(validTimeZone(null)).toBeNull();
  });

  it("reads one extra day either side and the whole period before", () => {
    expect(daysBetween("2026-02-27", "2026-03-01")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01"]);
    const range = insightReadRange("2026-11-10", "2026-11-12");
    expect(range.from.toISOString()).toBe("2026-11-06T00:00:00.000Z");
    expect(range.to.toISOString()).toBe("2026-11-13T23:59:59.999Z");
  });
});
