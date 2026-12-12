import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { customerEconomics, startupBotEconomics } from "../../apps/ai-pilot/opc-economics.mjs";

const task = {
  status: "accepted", customerApiCalls: [], managedOverages: 0, infrastructure: 0, tools: 0,
  reviewMinutes: 0, correctionMinutes: 0,
};
const cohort = {
  startupBotAllocation: 30, aiSubscriptionAllocation: 20, hourlyRate: 600,
  manualMinutesPerOutcome: 10,
  tasks: [
    { ...task, customerApiCalls: [10, 5, 5], reviewMinutes: 2 },
    { ...task, managedOverages: 5, infrastructure: 2, tools: 3, correctionMinutes: 4 },
    { ...task, status: "failed", customerApiCalls: [20, 10], reviewMinutes: 1 },
    { ...task, status: "abandoned", customerApiCalls: [10], reviewMinutes: 2 },
  ],
};

it("spreads all attempts, review and corrections over accepted outcomes only", () => {
  expect(customerEconomics(cohort)).toEqual({
    accepted: 2, rejected: 0, failed: 1, abandoned: 1, reviewMinutes: 5, correctionMinutes: 4, correctedTasks: 1,
    knownSubtotal: 210, unknown: [], total: 210, perAccepted: 105, manualCost: 100,
    estimatedMinutesSaved: 11, estimatedSavingsPerOutcome: -5,
  });
});

it("retains partial evidence without pricing unknown calls, labor or flat subscriptions at zero", () => {
  expect(customerEconomics({
    ...cohort, aiSubscriptionAllocation: null, hourlyRate: null,
    tasks: [{ ...task, customerApiCalls: [20, null], reviewMinutes: 1 }],
  })).toMatchObject({
    knownSubtotal: 50, unknown: ["aiSubscriptionAllocation", "customerApiCalls", "labor"],
    total: null, perAccepted: null, manualCost: null, estimatedSavingsPerOutcome: null,
  });
});

it("avoids invented manual baselines and division by zero", () => {
  expect(customerEconomics({ ...cohort, tasks: cohort.tasks.slice(2), manualMinutesPerOutcome: null }))
    .toMatchObject({ accepted: 0, total: 120, perAccepted: null, manualCost: null, estimatedMinutesSaved: null });
  expect(customerEconomics({ ...cohort, hourlyRate: 1, tasks: [task, { ...task, reviewMinutes: 1 }] }))
    .toMatchObject({ total: 51, perAccepted: 26 });
});

const base = {
  subscription: 1100, taxes: 100, refunds: 0, chargebacks: 0, ineligibleNet: 0, netTopUps: 0,
  managedInference: 0, managedCloud: 0, infrastructure: 80, processing: 30, variableSupport: 100, overhead: 150,
};

it("deducts taxes, refunds, disputes and exclusions before allocation and never includes top-ups", () => {
  const adjusted = { ...base, refunds: 100, chargebacks: 200, ineligibleNet: 100, netTopUps: 300 };
  expect(startupBotEconomics(adjusted)).toEqual({
    policy: { version: 1, basisPoints: 1000 }, netSubscription: 700, eligible: 600, referral: 60,
    revenue: 1000, gross: 920, grossMargin: 0.92, contribution: 730, contributionMargin: 0.73, afterOverhead: 580,
  });
  expect(startupBotEconomics(adjusted, { version: 2, basisPoints: 750 }).referral).toBe(45);
  expect(startupBotEconomics({ ...base, ineligibleNet: 1000 }).referral).toBe(0);
  expect(startupBotEconomics({ ...base, chargebacks: 1000 })).toMatchObject({
    referral: 0, grossMargin: null, contributionMargin: null, afterOverhead: -360,
  });
});

it("uses integer allocation even near the safe integer limit", () => {
  const result = startupBotEconomics({ ...base, subscription: Number.MAX_SAFE_INTEGER, taxes: 0 });
  expect(result.referral).toBe(900719925474099);
});

it("rejects incomplete, inconsistent or unsafe evidence", () => {
  for (const bad of [-1, 0.5, NaN, undefined, Infinity, Number.MAX_SAFE_INTEGER]) {
    expect(() => customerEconomics({ ...cohort, startupBotAllocation: bad })).toThrow();
    expect(() => startupBotEconomics({ ...base, infrastructure: bad })).toThrow();
  }
  expect(() => customerEconomics({ ...cohort, tasks: [{ ...task, status: "draft" }] })).toThrow();
  expect(() => startupBotEconomics({ ...base, refunds: 999, chargebacks: 2 })).toThrow();
  expect(() => startupBotEconomics(base, { version: 1, basisPoints: 900 })).toThrow();
  expect(() => startupBotEconomics(base, { version: 2, basisPoints: 10001 })).toThrow();
});

const scenarios = [
  ["Normal", 120, 80],
  ["High", 350, 200],
  ["Full allowance", 500, 300],
  ["Expensive model", 850, 80],
  ["Support incident", 120, 80, { variableSupport: 620 }],
  ["Dispute", 120, 80, { chargebacks: 1000, processing: 150 }],
  ["Provider increase", 750, 300],
  ["Infrastructure failure", 120, 400, { infrastructure: 350, variableSupport: 450 }],
  ["Partial refund", 120, 80, { refunds: 500 }],
];

it("reproduces all 27 synthetic contribution comparisons in the audit", () => {
  const audit = readFileSync(new URL("../../docs/audits/opc-economics.md", import.meta.url), "utf8");
  for (const [name, ai, cloud, changes] of scenarios) {
    const results = [[0, 0], [ai, 0], [ai, cloud]].map(([managedInference, managedCloud]) => {
      const row = startupBotEconomics({ ...base, ...changes, managedInference, managedCloud });
      return [row.gross, row.contribution, row.afterOverhead].join(" / ");
    });
    expect(audit).toContain("| " + [name, ai, cloud, ...results].join(" | ") + " |");
  }
});

it("charges rejected work separately without counting it as accepted",()=>{
  expect(customerEconomics({...cohort,tasks:[task,{...task,status:"rejected",tools:20}]}))
    .toMatchObject({accepted:1,rejected:1,perAccepted:70});
});
