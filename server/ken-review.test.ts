import { describe, expect, it, vi } from "vitest";
import { DAY, opportunities, performance, rankAdvisers, type Adviser, type Books } from "./ken-economics.ts";
import { evidenceReview } from "./ken-challenge.ts";
import { ingest, processDue, recordClose, records, startSchedule, type ScheduleHost } from "./ken-schedule.ts";
import { councilSeat } from "./room-council.ts";

const first = Date.UTC(2025, 0, 1);
const people: Adviser[] = ["chair", "cash", "ops", "audit", "risk"].map(id => ({
  id, instance: "test", model: "model-" + id, specialty: id === "cash" ? "treasury" : id,
}));
const config = {
  goal: "Check liquidity", unit: "EUR", chair: "chair", staff: ["cash", "ops"], advisers: ["audit", "risk"],
  language: "en", everyDays: 30, first, warning: 60,
};
function statement(i = 0): Books {
  return {
    asOf: first + i * 30 * DAY, source: "Receipt " + i, unit: config.unit,
    opening: 90, receipts: 50, payments: 20, statement: 120, restricted: 20, due: 30, receivables: 1234, floor: 30,
    capacity: [8, 2], limit: 2, context: "Internal inventory",
    offers: [{ id: "A", revenue: 70, cost: 35, advance: 10, credit: 0, requires: [5, 1], eligible: true },
      { id: "B", revenue: 999, cost: 10, advance: 0, credit: 0, requires: [1, 1], eligible: false },
      { id: "C", revenue: 25, cost: 15, advance: 0, credit: 0, requires: [4, 2], eligible: true }],
    risks: [{ id: "M", signal: "Cold room", cost: 4, avoidedBps: 5000, exposure: [100,100,100],
      probabilityBps: [100, 300, 2000], source: "Service logs" }],
  };
}

function fixture() {
  const s = startSchedule("store", "job", config, people);
  const calls: { id: string; stage: string; prompt: string }[] = [];
  const host: ScheduleHost = {
    save: vi.fn(), dispatch: () => ({ people, check() {}, ask: async (who, stage, prompt) => {
      calls.push({ id: who.id, stage, prompt });
      return JSON.stringify({
        assign: { finance: "cash", operations: "ops", instructions: "Reconcile and check capacity." },
        finance: { available: 70, variance: 0, warning: "CASH_RECONCILED" },
        operations: { pick: 0, constraint: "OPS_PROPOSAL" },
        answer: { pick: 0, probabilities: [90, null, 50], reason: "Blind-" + who.id },
        critique: { pick: 0, reason: "Alternative checked" },
        decision: { pick: 1, basis: "Prioritize 70 cash", next: "Check orders", reverse: "After confirmation" },
      }[stage]);
    } }),
  };
  return { s, host, calls };
}

describe("Ken operating review", () => {
  it("checks cash, authority, capacity, probability and inaction separately for each horizon", () => {
    const b = statement();
    const a = opportunities(b);
    expect(a.baseline).toEqual([1, 3, 20]);
    expect(a.costsOfInaction).toEqual([35, 35, 41]);
    expect(a.options[0]).toEqual({ jobs: ["A"], cover: "M", cash: 41, margin: 35, expected: [30.5, 29.5, 21] });
    expect(a.options.some(x => x.jobs.includes("B") || x.jobs.length > 1)).toBe(false);
    expect(opportunities({ ...b, floor: 69 }).options).toHaveLength(1);
    const record = { signal: "Cold room", days: 30 as const, trials: 90, affected: 65, asOf: first, source: "owner records" };
    const review = evidenceReview(b, a, { growth: "cash", risk: "low", lessons: [], precedents: [
      record, { ...record, asOf: first + 1 }, { ...record, signal: "other" }, { ...record, asOf: first - 366 * DAY },
    ] });
    expect(review.checks[0]).toMatchObject({ criticalPct: 8, cases: [{ overturns: true }] });
    expect(review.checks[1].cases).toHaveLength(0);
  });

  it("delegates once, sends reports internally, isolates first votes and permits evidence-based vetoes", async () => {
    const { s, host, calls } = fixture();
    s.config.twin = { growth: "private goal", risk: "limited", lessons: ["bad debt"] };
    for (let i = 0; i < 12; ++i) {
      const b = statement(i);
      ingest(s, b, b.asOf);
      const [r, duplicate] = await Promise.all([processDue(s, b.asOf, host), processDue(s, b.asOf, host)]);
      expect(duplicate).toBeUndefined();
      expect(r?.rejectedAll).toBe(true);
      expect(r?.change).toMatchObject({ from: 0, to: 1, cashDelta: 29 });
      expect(() => ingest(s, b, b.asOf)).toThrow();
    }
    expect(calls.filter(c => c.stage === "assign")).toHaveLength(1);
    expect(calls.filter(c => c.stage === "finance")).toHaveLength(12);
    expect(calls.filter(c => c.stage === "operations")).toHaveLength(12);
    expect(calls.filter(c => c.id === "ops" || c.id === "cash").every(c => !c.prompt.includes("private goal"))).toBe(true);
    for (const c of calls.filter(c => c.stage === "answer")) {
      expect(c.prompt).not.toContain("Blind-");
      expect(c.prompt).not.toContain("OPS_PROPOSAL");
    }
    const decision = calls.find(c => c.stage === "decision")!.prompt;
    for (const term of ["CASH_RECONCILED", "OPS_PROPOSAL", "Blind-audit", "Blind-risk", "private goal"]) expect(decision).toContain(term);
    expect(performance(records(s), people[3], 60)[2].score).toBeNull();
    const close = { ...statement(12), asOf: first + 365 * DAY };
    expect(() => recordClose(s, { ...close, statement: 121 }, close.asOf)).toThrow();
    recordClose(s, close, close.asOf);
    expect(() => recordClose(s, close, close.asOf)).toThrow();
    expect(performance(records(s), people[3], 60)).toMatchObject([
      { days: 30, samples: 12, score: 99 }, { days: 90, samples: 0, abstained: 12, score: null },
      { days: 365, samples: 1, score: 75 },
    ]);
    expect(performance(records(s), { ...people[3], model: "new" }, 60)[0].samples).toBe(0);
    expect(rankAdvisers([people[1], people[3]], records(s), 60, "treasury")[0].person.id).toBe("audit");
    expect(rankAdvisers([people[3], people[1]], [], 60, "treasury")[0].person.id).toBe("cash");
  });

  it("compares actual feasible portfolios before using a local precedent to reverse the decision", () => {
    const b = statement();
    b.floor = 45; // A alone fits exactly. Protecting the line means dropping it in favor of C.
    b.risks[0].local = { source: "Inspection", asOf: b.asOf, condition: "confirmed", days: 30, trials: 100, affected: 50 };
    const a = opportunities(b);
    const check = evidenceReview(b, a).checks[0]!;
    expect(check).toMatchObject({ displaced: 25, criticalPct: 58, cases: [{ net: -4, overturns: false, triggerThresholdPct: 116 }] });
    expect(a.options[check.protect!]).toMatchObject({ jobs: ["C"], cover: "M" });
    expect(a.options[check.alternative]).toMatchObject({ jobs: ["A"], cover: null });
    b.floor = 69;
    expect(evidenceReview(b, opportunities(b)).checks[0]).toMatchObject({
      protect: null, displaced: null, criticalPct: null, cases: [{ net: null, netRange: null, overturns: false }],
    });
  });

  it("prices the competing mitigation and ignores ambiguous matches without losing direct measurements", () => {
    const b = statement();
    const sample = { source: "Shift log", asOf: b.asOf, days: 30 as const, trials: 100, affected: 60 };
    b.risks.push({ ...b.risks[0], id: "D", probabilityBps: [4000, 4000, 4000] });
    b.risks[0].local = { ...sample, condition: "confirmed" };
    const a = opportunities(b);
    const check = evidenceReview(b, a, { growth: "grow", risk: "low", lessons: [],
      precedents: [{ ...sample, signal: "Cold room" }] }).checks[0]!;
    expect(check).toMatchObject({ displaced: 16, criticalPct: 40, cases: [{ origin: "ledger", net: 10, overturns: true }] });
    expect(a.options[check.alternative].cover).toBe("D");
  });

  it("prices a conditional loss separately from the missing trigger evidence", () => {
    const b = statement();
    b.risks[0].local = { source: "Inspection", asOf: b.asOf, condition: "uncertain", days: 30, trials: 40, affected: 20 };
    const evidence = evidenceReview(b, opportunities(b));
    expect(evidence.checks[0]).toMatchObject({ criticalPct: 8, cases: [{
      origin: "ledger", net: 21, triggerThresholdPct: 16, condition: "uncertain",
    }] });
    expect(evidence.checks[1].cases).toHaveLength(0);
    const { s } = fixture();
    b.risks[0].local.asOf++;
    expect(() => ingest(s, b, first)).toThrow();
  });

  it("retains blind votes and rotates one challenge only on closely aligned complete forecasts", async () => {
    const { s, host, calls } = fixture();
    const d = host.dispatch();
    for (let i = 0; i < 2; i++) {
      const b = statement(i);
      ingest(s, b, b.asOf);
      await processDue(s, b.asOf, { ...host, dispatch: () => ({ ...d, ask: async (who, stage, prompt) =>
        (await d.ask(who, stage, prompt)).replace("[90,null,50]", "[90,70,50]") }) });
    }
    expect(calls.filter(c => c.stage === "answer")).toHaveLength(4);
    expect(calls.filter(c => c.stage === "critique").map(c => c.id).sort()).toEqual(["audit", "risk"]);
    expect(s.results.every(r => r.advice.filter(v => v.critique).length === 1)).toBe(true);
  });

  it("accepts an empty warning on verified numbers without billing a second treasury report", async () => {
    const { s, host, calls } = fixture();
    ingest(s, statement(), first);
    const d = host.dispatch();
    const result = await processDue(s, first, { ...host, dispatch: () => ({ ...d, ask: async (who, stage, prompt) =>
      (await d.ask(who, stage, prompt)).replace("CASH_RECONCILED", "") }) });
    expect(result?.accounts).toEqual({ available: 70, variance: 0, warning: "" });
    expect(calls.filter(c => c.stage === "finance")).toHaveLength(1);
  });

  it("blocks unreconciled, stale or locked funds before calling any model", async () => {
    for (const patch of [{ statement: 121 }, { restricted: 121 }, { due: 71 }, {}]) {
      const { s, host, calls } = fixture();
      expect(() => ingest(s, { ...statement(), unit: "USD" }, first)).toThrow();
      ingest(s, { ...statement(), ...patch }, first);
      await processDue(s, first + (Object.keys(patch).length ? 0 : 2 * DAY), host);
      expect(calls).toHaveLength(0);
      expect(s.state).toBe("blocked");
    }
  });

  it("rejects duplicate advisers, aliases and incomplete approvals", () => {
    const start = (advisers: string[], roster = people) => startSchedule("g", "t", { ...config, advisers }, roster);
    expect(() => start(["audit", "cash"])).toThrow();
    expect(() => start(["audit", "missing"])).toThrow();
    expect(() => start(config.advisers, [...people.slice(0, 4), { ...people[4], model: "remote/MODEL-AUDIT" }])).toThrow();
    expect(councilSeat("openai-compat", "google/gemini-4-neon")).toBe("Gemini");
    expect(councilSeat("openai-compat", "deepseek/deepseek-v3")).toBe("DeepSeek");
    expect(councilSeat("openai-compat", "qwen/qwen3")).toBe("Qwen");
  });

  it("never promotes an invalid report or retries an unacknowledged provider error", async () => {
    for (const transport of [true, false]) {
      const { s, host } = fixture();
      ingest(s, statement(), first);
      const ask = vi.fn(async () => { if (transport) throw new Error("provider"); return "{}"; });
      await processDue(s, first, { ...host, dispatch: () => ({ people, check() {}, ask }) });
      expect(ask).toHaveBeenCalledTimes(transport ? 1 : 2);
      expect(s.results).toHaveLength(0);
      expect(s.state).toBe("blocked");
    }
  });
});

it("keeps the best profitable cash-buffer alternative for operations, advisers and Ken", async () => {
  const { s, host, calls } = fixture();
  s.config.warning = 10;
  const b = statement();
  b.limit = 1;
  b.risks = [];
  b.offers = Array.from("ABCDEFG", (id, i) => ({
    id, revenue: i === 6 ? 60 : 130 - i, cost: i === 6 ? 10 : 30, credit: 0, advance: 0, requires: [1, 1], eligible: true,
  }));
  ingest(s, b, first);
  const review = await processDue(s, first, host);
  expect(review?.analysis.options[0]?.jobs).toEqual(["A"]);
  expect(review?.analysis.options.find(p => p.jobs[0] === "G")).toMatchObject({ cash: 60, margin: 50 });
  for (const call of calls) expect(call.prompt).toContain('"reviewIntervalDays":30');
  for (const stage of ["operations", "answer", "decision"]) {
    const packet = JSON.parse(calls.find(c => c.stage === stage)!.prompt.split("\n").at(-1)!).data;
    expect(packet.table).toContainEqual(expect.objectContaining({ jobs: ["G"], cashAboveFloor: 30, cashWarning: false }));
    expect(packet.table).toContainEqual(expect.objectContaining({ jobs: ["A"], cashAboveFloor: 10, cashWarning: true }));
  }
});

it("gives only the continuing chair the last rationale and measured thresholds for the same mandate", async () => {
  const { s, host, calls } = fixture();
  const b = statement();
  b.risks[0].local = { source: "Sample one", asOf: first, condition: "confirmed", trials: 100, affected: 80, days: 30 };
  ingest(s, b, first);
  const firstResult = (await processDue(s, first, host))!;
  firstResult.decision.reverse = "Private chair checkpoint";
  const next = statement(1);
  next.risks[0].cost = 12;
  ingest(s, next, next.asOf);
  calls.length = 0;
  await processDue(s, next.asOf, host);
  const ruling = calls.find(c => c.stage === "decision")!;
  const packet = JSON.parse(ruling.prompt.split("\n").at(-1)!).data;
  expect(packet.previousReview).toMatchObject({
    reverse: "Private chair checkpoint", basis: firstResult.decision.basis, next: firstResult.decision.next,
    comparisons: [{ id: "M", days: 30, criticalPct: 8, cost: 4, displaced: 0, affected: 80, trials: 100 }],
  });
  expect(calls.filter(c => c.stage !== "decision").every(c => !c.prompt.includes("previousReview") &&
    !c.prompt.includes("Private chair checkpoint"))).toBe(true);
  calls.length = 0;
  s.reassign = true;
  ingest(s, statement(2), statement(2).asOf);
  await processDue(s, statement(2).asOf, host);
  expect(calls.some(c => c.stage === "decision")).toBe(true);
  expect(calls.some(c => c.prompt.includes("previousReview"))).toBe(false);
});

it("prices losing all orders separately from also skipping protection, including competing covers and cash limits", () => {
  const b = statement();
  const risk = b.risks[0];
  risk.local = { source: "Operator", asOf: first, condition: "confirmed", days: 30, trials: 100, affected: 90 };
  const scenario = () => evidenceReview(b, opportunities(b)).checks[0]!.cases[0];
  expect(scenario()).toMatchObject({ noAction: -90, withoutOrders: { cover: "M", expected: -49 } });
  b.risks.push({ ...risk, id: "D", local: undefined, cost: 3, avoidedBps: 10000, probabilityBps: [6000, 6000, 6000] });
  expect(scenario()).toMatchObject({ noAction: -150, withoutOrders: { cover: "D", expected: -93 } });
  b.floor = 68;
  expect(scenario()).toMatchObject({ noAction: -150, withoutOrders: { cover: null, expected: -150 } });
});

it("preserves the original forecast when combining distinct confirmed signals in the same period", async () => {
  const b = statement();
  const r = b.risks[0]!;
  r.local = { source: "Inspector", asOf: first, condition: "confirmed", days: 30, trials: 100, affected: 90 };
  const other = { ...r, id: "T", signal: "Transit", cost: 3, avoidedBps: 10000,
    local: { ...r.local, affected: 10, source: "Carrier" } };
  b.risks.push(other);
  const a = opportunities(b);
  const original = structuredClone(a);
  const joint = evidenceReview(b, a).combined;
  expect(a).toEqual(original);
  const pick = a.options.findIndex(p => p.cover === "M" && p.jobs.includes("A"));
  expect(joint).toHaveLength(1);
  expect(joint[0]).toMatchObject({ days: 30, ids: ["M", "T"], noAction: -100, withoutOrders: { cover: "M", expected: -59 } });
  expect(joint[0]!.byPick[pick]).toBe(-24);
  expect(a.options[pick]!.expected[0]).toBe(29.5);
  const { s, host, calls } = fixture();
  ingest(s, b, first);
  await processDue(s, first, host);
  for (const c of calls.filter(c => ["finance", "operations", "decision"].includes(c.stage))) {
    expect(c.prompt).toContain('"warningAt":90,"aboveWarningBy":-20');
    expect(c.prompt.includes('"combined":')).toBe(c.stage !== "finance");
  }
  const check = () => evidenceReview(b, opportunities(b)).combined;
  other.local.condition = "uncertain";
  expect(check()).toEqual([]);
  other.local.condition = "confirmed";
  other.local.days = 90;
  expect(check()).toEqual([]);
  other.local.days = 30;
  other.signal = r.signal;
  expect(check()).toEqual([]);
});
