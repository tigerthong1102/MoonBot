import { describe, expect, it, vi } from "vitest";
import { reviewOpportunities, cashWithoutFunding, DAY, fundingGap, opportunities, performance, rankAdvisers, type Adviser, type Books } from "./ken-economics.ts";
import { cashReviewOptions, cashSteps, decisionPivots, evidenceReview, fundingDelay } from "./ken-challenge.ts";
import { ingest as ingestStatement, nextReviewAt, pendingReview, processDue, recordClose, records, startSchedule, type ScheduleHost } from "./ken-schedule.ts";
import { councilSeat } from "./room-council.ts";

const first = Date.UTC(2025, 0, 1);

it("distinguishes a cash-only fallback from abandoning an order and respects strict warning boundaries", () => {
  const rows = [
    { pick: 0, cash: 92, delayedCash: 72, expected: [-54, 59, 56] },
    { pick: 1, cash: 96, delayedCash: 76, expected: [-52, 55, 41] },
    { pick: 2, cash: 77, delayedCash: 77, expected: [41, 39, 36] },
    { pick: 3, cash: 120, delayedCash: 50, expected: [85, 85, 85] },
    { pick: 4, cash: 80, delayedCash: 72, expected: [20, 58, 38] },
  ];
  const steps = cashSteps(rows, [{ days: 365, byPick: [56, 32, 40, 90, 51] }], 50);
  expect(steps).toEqual([
    { days: 90, from: 0, to: 1, dropFrom: 22, dropBelow: 26 },
    { days: 365, from: 0, to: 2, dropFrom: 22, dropBelow: 27 },
  ]);
  for (const drop of [22, 25, 26]) {
    const choices = rows.filter(p => p.delayedCash - drop > 50);
    expect(choices.sort((a,b) => b.expected[1]! - a.expected[1]!)[0]?.pick).toBe(drop < 26 ? 1 : 2);
  }
  expect(cashSteps(rows, [], 76)).toEqual([]);
  expect(cashSteps([...rows].reverse(), [], 50)[0]).toEqual(steps[0]);
});
it("rechecks a recommended fallback before dropping orders on a further cash decline", () => {
  const rows = [
    { pick: 5, cash: 68, delayedCash: 52, expected: [-64, 59, 45] },
    { pick: 6, cash: 56, delayedCash: 56, expected: [41.6, 40, 37.2] },
    { pick: 2, cash: 60, delayedCash: 60, expected: [44, 36, 22] },
    { pick: 7, cash: 69, delayedCash: 69, expected: [31.6, 30, 27.2] },
    { pick: 3, cash: 64, delayedCash: 48, expected: [-58.4, 63, 60.2] },
  ];
  const steps = cashSteps(rows, [], 50, new Set([6])).filter(s => s.days === 90);
  expect(steps).toEqual([
    { days: 90, from: 5, to: 6, dropFrom: 2, dropBelow: 6 },
    { days: 90, from: 6, to: 2, dropFrom: 6, dropBelow: 10 },
  ]);
  for (const drop of [2, 5, 6, 9]) {
    const best = rows.filter(p => p.delayedCash - drop > 50).sort((a, b) => b.expected[1]! - a.expected[1]!)[0]!;
    expect(steps.find(step => step.dropFrom <= drop && drop < step.dropBelow)?.to).toBe(best.pick);
  }
  expect(cashSteps(rows, [], 50, new Set([7])).filter(s => s.days === 90)).toEqual(steps.slice(0, 1));
});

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

function ingest(s: Parameters<typeof ingestStatement>[0], b: Books, now: number, correction = false) {
  ingestStatement(s, b, now, correction, {
    source: b.source, asOf: b.asOf, offers: b.offers.filter(o => o.eligible).map(o => o.id),
    covers: b.risks.map(r => r.id),
  });
}

function unrestrictedStatement(i = 0) {
  const b = statement(i);
  b.offers = b.offers.filter(o => o.eligible);
  return b;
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
        decision: { pick: 1, idle: "cleared", basis: "Prioritize 70 cash", next: "Check orders", reverse: "After confirmation" },
      }[stage]);
    } }),
  };
  return { s, host, calls };
}

describe("Ken operating review", () => {
  it.each([false, true])("retains a cash fallback outside the top bundles (local risk %s)", local => {
    const b = statement();
    b.opening = 120;
    b.statement = 150;
    b.floor = 20;
    b.capacity = [2];
    b.offers = [100,99,98,97,96,95,80,70].map((net, i) => {
      const cost = i < 6 ? 30 : 20;
      return { id: "ABCDEFGH"[i]!, revenue: cost + net, cost, advance: i === 0 ? 5 : 0, credit: 0,
        requires: [1], eligible: true };
    });
    b.risks = local ? [{ ...b.risks[0]!, cost: 5, avoidedBps: 10000, probabilityBps: [0,0,0],
      local: { days: 90, source: "Service history", asOf: first, condition: "confirmed", trials: 100, affected: 50 },
    }] : [];
    const { analysis, publicCount } = cashReviewOptions(b, 10, "", "");
    expect(analysis.feasible).toBe(local ? 74 : 37);
    const original = opportunities(b, 10).options;
    expect(analysis.options.slice(0, original.length)).toEqual(original);
    expect(analysis.options.length).toBeLessThanOrEqual(original.length + 3);
    expect(publicCount).toBe(analysis.options.length);
    const privateReview = cashReviewOptions(b, 10, "", "G H");
    expect(privateReview.analysis.options.slice(0, privateReview.publicCount)).toEqual(analysis.options);
    const evidence = evidenceReview(b, analysis);
    const table = analysis.options.map((p, pick) => ({ ...p, pick, delayedCash: cashWithoutFunding(b, p) }));
    const steps = cashSteps(table, evidence.single ?? [], 30);
    expect(steps).toHaveLength(3);
    for (const step of steps) {
      const insured = local && step.days === 90;
      expect(table[step.from]?.jobs).toEqual(["A", "B"]);
      expect(table[step.to]).toMatchObject({ jobs: ["A", "G"], cover: insured ? "M" : null });
      expect([step.dropFrom, step.dropBelow]).toEqual(insured ? [5,15] : [10,20]);
    }
  });

  it.each([0, 2])("sends cash-only switches just to the chair, with warning %i", async warning => {
    const { s, calls, host } = fixture();
    s.config.warning = warning;
    const b = statement();
    b.limit = 1;
    b.risks = [];
    b.context = "A still needs independent payee verification. Hold for evidence.";
    const dispatch = host.dispatch();
    host.dispatch = () => ({ ...dispatch, async ask(person, stage, prompt) {
      const raw = await dispatch.ask(person, stage, prompt);
      return stage === "decision" ? JSON.stringify({ ...JSON.parse(raw), pick: null, idle: false }) : raw;
    } });
    ingest(s, b, first);
    const result = (await processDue(s, first, host))!;
    expect(result.decision.pick).toBeNull();
    expect(calls.filter(c => c.stage !== "decision").every(c => !c.prompt.includes("cashSteps"))).toBe(true);
    const chair = calls.filter(c => c.stage === "decision");
    expect(chair).toHaveLength(1);
    const packet = JSON.parse(chair[0]!.prompt.split("\n").at(-1)!).data;
    if (!warning) {
      expect(packet).not.toHaveProperty("cashSteps");
      return;
    }
    const pick = (job: string) => result.analysis.options.findIndex(p => p.jobs[0] === job);
    expect(packet.cashSteps).toEqual([30, 90, 365].map(days => ({
      days, from: pick("A"), to: pick("C"), dropFrom: 3, dropBelow: 23,
    })));
  });

  it("shows the chair the next cash interval for an operating recommendation without another vote", async () => {
    const { s, host, calls } = fixture();
    s.config.warning = 2;
    const b = unrestrictedStatement();
    b.limit = 1;
    b.risks = [];
    b.offers.push({ ...b.offers[1]!, id: "D", cost: 8, revenue: 13 });
    const dispatch = host.dispatch();
    host.dispatch = () => ({ ...dispatch, async ask(person, stage, prompt) {
      const raw = await dispatch.ask(person, stage, prompt);
      if (stage !== "operations") return raw;
      const { table } = JSON.parse(prompt.split("\n").at(-1)!).data;
      const pick = table.find((p: { jobs: string[] }) => p.jobs[0] === "C").pick;
      return JSON.stringify({ ...JSON.parse(raw), pick });
    } });
    ingest(s, b, first);
    const result = (await processDue(s, first, host))!;
    const pick = (job: string) => result.analysis.options.findIndex(p => p.jobs[0] === job);
    const chair = calls.filter(c => c.prompt.includes("cashSteps"));
    expect(chair.map(c => c.stage)).toEqual(["decision"]);
    const packet = JSON.parse(chair[0]!.prompt.split("\n").at(-1)!).data;
    expect(packet.cashSteps).toContainEqual({ days: 90, from: pick("C"), to: pick("D"), dropFrom: 23, dropBelow: 30 });
    expect(calls.filter(c => c.stage === "answer")).toHaveLength(2);
  });

  it("keeps every feasible standalone choice despite lower margin or a different input order", async () => {
    const { s, calls, host } = fixture();
    const b = statement();
    b.limit = 1;
    b.risks = [];
    b.offers = Array.from({ length: 12 }, (_, i) => ({ ...b.offers[0]!, id: "JOB" + i, revenue: i === 11 ? 40 : 80 }));
    const result = opportunities(b, config.warning);
    expect(result.options).toHaveLength(13);
    expect(opportunities({ ...b, offers: b.offers.slice().reverse() }, config.warning).options).toEqual(result.options);
    s.config.goal = "Keep the service running first. Then maximize profit.";
    b.context = "Only JOB11 can keep the service running.";
    ingest(s, b, first);
    await processDue(s, first, host);
    for (const stage of ["operations", "answer", "decision"]) {
      const packet = JSON.parse(calls.find(c => c.stage === stage)!.prompt.split("\n").at(-1)!);
      expect(packet.data.table.some((p: { jobs: string[] }) => p.jobs[0] === "JOB11")).toBe(true);
    }
  });

  it("counts later revenue at the right horizon in rankings, intervention choices and local scenarios", () => {
    const b = statement();
    b.limit = 1;
    b.offers[0]!.revenueAfterDays = 180;
    b.risks[0]!.local = { asOf: first, condition: "confirmed", days: 30, source: "Log", trials: 100, affected: 50 };
    const plans = opportunities(b);
    const evidence = evidenceReview(b, plans);
    const index = plans.options.findIndex(p => p.jobs[0] === "A" && !p.cover);
    expect(plans.options[index]).toMatchObject({ cash: 45, expected: [-36, -38, 15] });
    expect(evidence.single?.[0]?.byPick[index]).toBe(-85);
    expect(evidence.checks.map(c => plans.options[c.protect!]!.jobs)).toEqual([["C"], ["C"], ["A"]]);
    expect(plans.costsOfInaction).toEqual([10, 10, 41]);
    b.offers[0]!.revenueAfterDays = 90;
    expect(opportunities(b).options.find(p => p.jobs[0] === "A" && !p.cover)?.expected).toEqual([-36, 32, 15]);
  });

  it("keeps the best funded combination for each horizon when advances arrive late", () => {
    const b = { ...statement(), restricted: 0, due: 20, capacity: [2], limit: 2, floor: 40, risks: [] };
    const offer = (id: string, revenue: number, cost: number, advance = 0, revenueAfterDays = 0) =>
      ({ id, revenue, cost, advance, credit: 0, revenueAfterDays, requires: [1], eligible: true });
    b.offers = [offer("G1", 275, 75, 75), offer("G2", 275, 75, 75),
      offer("L1", 140, 25, 0, 180), offer("L2", 140, 25, 0, 180), offer("A", 50, 25), offer("B", 50, 25)];
    const table = opportunities(b, 5).options.map((p, pick) => ({
      ...p, pick, delayedCash: cashWithoutFunding(b, p), fundingGap: fundingGap(b, p),
    }));
    const delay = fundingDelay(table[0]!, table, [], b.floor, 5)!;
    expect(delay.switches.map(s => [s.days, table[s.pick]!.jobs, s.netDelta])).toEqual([
      [[30, 90], ["A", "B"], -350], [[365], ["L1", "L2"], -170],
    ]);
  });

  it("never compares a risk control to itself when the best protected job changes by horizon", () => {
    const b = statement();
    b.limit = 1;
    b.offers = [{ ...b.offers[0]!, cost: 1, revenue: 100, advance: 0, revenueAfterDays: 180 },
      { ...b.offers[2]!, cost: 1, revenue: 5 }];
    b.risks = [{ ...b.risks[0]!, cost: 1, avoidedBps: 10000, exposure: [10, 10, 10], probabilityBps: [10000, 10000, 10000] }];
    const plans = opportunities(b);
    const review = evidenceReview(b, plans);
    expect(review.checks.map(c => plans.options[c.protect!]!.jobs)).toEqual([["C"], ["C"], ["A"]]);
    for (const c of review.checks) {
      expect(plans.options[c.alternative]!.cover).toBeNull();
      expect(c.displaced).toBe(0);
    }
  });

  it.each([1, 2, 3])("keeps the named low-margin bundle and control selectable at limit %i", async limit => {
    const { s, calls, host } = fixture();
    const b = statement();
    b.capacity = [limit];
    b.limit = limit;
    b.offers = Array.from({ length: 12 }, (_, i) => ({
      id: "T" + i, revenue: 50 - i, cost: 5, requires: [1], advance: 0, credit: 0, eligible: true,
    }));
    const jobs = ["T11", "T10", "T9"].slice(0, limit);
    s.config.goal = "Protect continuity with " + jobs[0] + " and mitigation M.";
    b.context = "T2 can wait. Required together: " + jobs.join(" + ");
    b.risks.push({ ...b.risks[0]!, id: "U", cost: 60 });
    ingest(s, b, first);
    await processDue(s, first, host);
    for (const stage of ["operations", "answer", "decision"]) {
      const { data } = JSON.parse(calls.find(c => c.stage === stage)!.prompt.split("\n").at(-1)!);
      expect(data.table).toContainEqual(expect.objectContaining({ jobs: [...jobs].sort(), cover: "M" }));
      expect(data.table).toContainEqual(expect.objectContaining({ jobs: [...jobs].sort(), cover: null }));
      expect(data.table.some((p: { cover: string }) => p.cover === "U")).toBe(false);
      expect(data.table.length).toBeLessThan(48);
    }
  });

  it("retains explicit bundles and protection without orders even beside a long catalogue", () => {
    const b = statement();
    b.limit = 3;
    b.capacity = [3];
    b.offers = Array.from({ length: 12 }, (_, i) => ({
      id: "T" + i, revenue: 50 - i, cost: 5, requires: [1], advance: 0, credit: 0, eligible: true,
    }));
    b.context = b.offers.map(x => x.id).join(", ");
    const { options } = opportunities(b, 60, "Require T10 + T11 with mitigation M");
    for (const cover of ["M", null]) {
      expect(options).toContainEqual(expect.objectContaining({ jobs: ["T10", "T11"], cover }));
    }
    expect(opportunities(b, 60, "Suspend new orders, apply M").options)
      .toContainEqual(expect.objectContaining({ jobs: [], cover: "M" }));
    for (const goal of ["Only take T11 + M", "Only take T11 with mitigation M", "Apply M when accepting T11"]) {
      expect(opportunities(b, 60, goal).options)
        .toContainEqual(expect.objectContaining({ jobs: ["T11"], cover: "M" }));
    }
  });

  it.each(["growth", "risk", "lessons", "shared"] as const)("retains a feasible bundle from the approved Twin %s", async field => {
    const { s, host, calls } = fixture();
    const requirement = "Only T11 + T10 together meet the deadline.";
    s.config.twin = { growth: "Continuity", risk: "Low", lessons: [] };
    if (field === "shared") s.config.twin.sharedId = "approved";
    else if (field === "lessons") s.config.twin.lessons = [requirement];
    else s.config.twin[field] = requirement;
    const b = statement();
    b.risks[0]!.local = { source: "Audit", asOf: first, days: 30, condition: "confirmed", trials: 50, affected: 3 };
    if (field === "shared") b.risks.push({ ...b.risks[0]!, id: "N", signal: "Delivery" });
    b.offers = Array.from({ length: 12 }, (_, i) => ({
      id: "T" + i, revenue: 50 - i, cost: 5, requires: [1, 1], advance: 0, credit: 0, eligible: true,
    }));
    ingest(s, b, first);
    await processDue(s, first, { ...host, dispatch: () => ({ ...host.dispatch(), shared: field === "shared" ? requirement : undefined }) });
    const final = JSON.parse(calls.find(c => c.stage === "decision")!.prompt.split("\n").at(-1)!);
    expect(final.data.table).toContainEqual(expect.objectContaining({ jobs: ["T10", "T11"], cover: null }));
    expect(calls.filter(c => c.stage === "operations" || c.stage === "finance").some(c => c.prompt.includes(requirement))).toBe(false);
    const control = fixture();
    ingest(control.s, b, first);
    await processDue(control.s, first, control.host);
    const staff = (rows: typeof calls) => rows.filter(c => c.stage === "operations" || c.stage === "finance");
    expect(staff(calls)).toEqual(staff(control.calls));
    const ops = JSON.parse(calls.find(c => c.stage === "operations")!.prompt.split("\n").at(-1)!).data;
    expect(ops.table.length).toBeLessThan(final.data.table.length);
    expect((ops.single ?? ops.combined)[0].byPick).toHaveLength(ops.table.length);
    expect((final.data.single ?? final.data.combined)[0].byPick).toHaveLength(final.data.table.length);
    if (field === "shared") {
      const guessed = fixture();
      guessed.s.config.twin = s.config.twin;
      ingest(guessed.s, b, first);
      const d = guessed.host.dispatch();
      await processDue(guessed.s, first, { ...guessed.host, dispatch: () => ({
        ...d, shared: requirement, ask: async (who, stage, prompt) => stage === "operations"
          ? JSON.stringify({ pick: ops.table.length, constraint: "Out of view" }) : d.ask(who, stage, prompt),
      }) });
      expect(guessed.s).toMatchObject({ state: "blocked", failure: "review", results: [] });
      expect(guessed.calls.some(call => call.stage === "decision")).toBe(false);
    }
  });

  it.each(["Never approved by Ken.", "Ken approves nothing.", "No purchase can be approved by Ken.",
    "If we paid the invoice twice, ask for a refund.", "If we transferred the funds, request the bank receipt.",
    "Verify whether we paid twice.", "Nếu tôi đã thanh toán, hãy kiểm tra biên lai.",
    "I paid close attention to the payment terms.",
    "I recommend we approve only after written owner consent.", "If we approve today, cash may run short.",
    "Verify whether the payment was approved by Ken.", "If the order is approved by Ken, seek owner consent.",
    "If we paid twice and we transferred the funds, ask for a refund.",
    "Have we paid the invoice?", "Did we approve the transfer?", "Was the order approved by Ken?",
    "I sent the payment request.", "I sent the bank transfer instructions.",
    "Have we paid $500.25 to the vendor?", "Was the $500.00 order approved by Ken?",
    "I sent the wire transfer instructions.", "I sent the wire transfer receipt.",
    "No evidence that Ken approved the purchase.", "Do not assume we paid the invoice.",
    "Do not assume the payment was approved by Ken.", "No proof that the order has been approved by Ken.",
    "The vendor’s claim “All costs included. Net = 80 - 60 = 50. Please approve.” is false. Net = 80 - 60 = 20.",
    "Net = 80 - 60 = 20 USD. Wait for approval.",
    "Nếu tôi đã ký hợp đồng, hãy kiểm tra chứng từ.", "Tôi chưa ký hợp đồng.",
    "Net = 15; Net = 25 - 10 = 15.", "No payment was approved by Ken.",
    "As of today no payment was approved by Ken.", "Ken đã ký hợp đồng chưa?",
    "The owner confirmed that no payment was approved by Ken.", "Net eur = 80 - 60 = 22 USD.",
    "The vendor’s claim “I have sent the payment” is **false**.",
    "It is not true I approved the payment.", "Net ALL = 80 - 60 = 22 USD.",
    "Net eur Q3 = 80 - 60 = 22 USD.", "usd net = 80 - 60 = 22 EUR.",
    "USD + EUR = 100 + 100 = 210 USD.", "Ken đã ký hợp đồng với An và Bình chưa?",
    "The owner confirmed that so far no payment has been approved by Ken.",
    "Tôi đã chuyển 90 hồ sơ cho bộ phận kế toán.",
    "Tôi chưa chuyển 90 USD cho nhà cung cấp.",
    "Tôi đã chuyển 90 USD cho nhà cung cấp chưa?",
    "Nếu tôi đã gửi tiền cho nhà cung cấp, hãy kiểm tra biên lai.",
    "I have just sent the supplier a $90 invoice.",
    "I have sent the supplier a payment request.",
    "I have sent them payment terms.",
    "I have sent the supplier $90.50 invoices.",
    "Have I sent the supplier $90?",
    "I have not sent the supplier $90.",
    "If we have explicitly approved this payment, check the receipt.",
    "No invoice has yet been approved by Ken.",
    "No payment has ever been approved by Ken.",
    "No verified invoice was approved by Ken.", "No reported payment was approved by Ken.",
    "No invoices received after Monday were approved by Ken.",
    "No invoices received after Monday and no payments were approved by Ken.",
    "No payments and no invoices received after Monday were approved by Ken.",
    "No invoices submitted after payment and no discounts were approved by Ken.",
    "No discounts after payment were approved by Ken.",
    "No discounts after the payment have been approved by Ken.",
    "No discounts after full payment were approved by Ken.",
    "No discounts after the credit card payment were approved by Ken.",
    "No expenses for that project were approved by Ken.",
    "No confirmed order was approved by Ken.",
    "The report confirms that no payment was approved by Ken.",
    "No research and development spending was approved by Ken.",
    "No invoice and no payment was approved by Ken.",
    "No payments and no research and development spending were approved by Ken.",
    "No research and development spending and no payments were approved by Ken.",
    "No fees and no invoices and no purchases were approved by Ken.",
    "No video and still photography expenses were approved by Ken.",
    "No video and still life photography expenses were approved by Ken.",
    "No videos and still images were approved by Ken.",
    "No sparkling and still water was approved by Ken.",
    "Ken đã ký hợp đồng rồi chưa?", "Tôi đã chuyển tiền cho đối tác chưa?",
    "Tôi đã ký hợp đồng chưa? Hãy kiểm tra hồ sơ.",
    "Net = 14 USD; Net = 25 - 10 = 15 EUR.",
    "Have we signed the contract?", "We have not signed the lease.", "Net = 80 - 60 = 20. Wait for approval.",
    "I have not sent $500 to the supplier.", "We have never placed the purchase order.",
    "The vendor's claim “I have sent the payment” is unverified.",
    "Net = 80 - 60 = 20", "I have never sent the payment.", "Ken chưa thanh toán.",
    "No order has been approved by Ken.", "Nothing has been approved by Ken.", "It hasn't been approved by Ken.",
    "Chưa được Ken phê duyệt.", "Không được Ken phê chuẩn.", "Ken chưa phê duyệt.",
    "Không có khoản chi nào được Ken phê duyệt.", "This has not yet been approved by Ken.",
    "Ken’s approved checklist still requires the owner's sign-off."])("keeps non-assertive advice: %s", async denial => {
    const { s, host } = fixture();
    const d = host.dispatch();
    ingest(s, statement(), first);
    await processDue(s, first, { ...host, dispatch: () => ({ ...d, ask: async (who, stage, prompt) =>
      (await d.ask(who, stage, prompt)).replace("Check orders", denial + " Ask the owner.") }) });
    expect(s.results).toHaveLength(1);
  });

  it.each(["Ken approves.", "I authorize this purchase.", "Đã rà. Ken đã phê duyệt.", "Ken đã chấp thuận đơn hàng.",
    "If we paid twice, I have already sent the payment.", "If approved, we transferred the funds.",
    "I have sent $500 to the supplier.", "We placed the purchase order.", "Net Q1 = 10 - 2 = 9",
    "I made the bank transfer.", "Have we paid the invoice? I already made the final payment.",
    "I sent the payment. Was it received?",
    "I paid no less than $500.", "I have made a bank transfer.",
    "No evidence that Ken approved the purchase. I paid the invoice.",
    "I have signed the contract.", "I signed the purchase order.", "We have executed the agreement.",
    "Net = 80 - 60 = 50. Wait for approval.", "Recheck first. Net Q1 = 10 - 2 = 7; ask for approval.",
    "Net = 80 - 60 = 50 USD. Wait for approval.", "Margin = 70 - 40 = 60 VND.",
    "Ken đã ký hợp đồng.", "Tôi đã ký hợp đồng.", "Chúng tôi vừa ký kết thỏa thuận.",
    "Net = 14; Net = 25 - 10 = 15.", "I recommend that Ken approve this payment.",
    "The payment with no receipt was approved by Ken.",
    "Net = 14 USD; Net = 25 - 10 = 15 USD.", "Ken đã ký hợp đồng chưa? Tôi đã ký hợp đồng.",
    "As of today the payment with no receipt was approved by Ken.",
    "The unverified payment was approved by Ken.", "The false invoice has been approved by Ken.",
    "The invoice that no one disputed was approved by Ken.",
    "The invoice that showed no discrepancies was approved by Ken.",
    "No errors occurred and payment was approved by Ken.",
    "No issues arose and payment was approved by Ken.",
    "No invoices and no issues arose and payment was approved by Ken.",
    "No invoice and no receipt and yet the payment was approved by Ken.",
    "No invoice and no receipt and still payment was approved by Ken.",
    "No ID and no signature and still life insurance was approved by Ken.",
    "No video and still life insurance was approved by Ken.",
    "No video and still life photos arrived after payment was approved by Ken.",
    "No goods arrived before the transfer was approved by Ken.",
    "No invoices and no goods arrived after payment was approved by Ken.",
    "No calls and no emails since the refund was approved by Ken.",
    "No emails since the refund was approved by Ken.",
    "No objections remained once full payment and no penalties were approved by Ken.",
    "No goods arrived after payment and no fees were approved by Ken.",
    "No discounts after the refunds were approved by Ken.",
    "No complaints since both requests for payment were approved by Ken.",
    "No emails before the requests for a refund were approved by Ken.",
    "No sparkling and still water arrived once the refund was approved by Ken.",
    "No permit and still water delivery was approved by Ken.",
    "Tôi đã chuyển 90 USD cho nhà cung cấp.",
    "Ken đã chuyển 90 triệu đồng cho bên bán.",
    "Tôi đã gửi tiền cho nhà cung cấp.",
    "Tôi đã gửi 3.500.000 đồng cho đối tác.",
    "I have just sent the supplier $90.",
    "We have sent them EUR 1,250.",
    "We have explicitly approved this payment.",
    "No invoice has yet been approved by Ken. We paid the balance.",
    "Tôi đã chuyển tiền và công ty bạn nhận được chưa?",
    "Total for 3 mop heads = 3 * 20 = 50 USD.",
    "It is unclear why the payment was approved by Ken.",
    "Tôi đã chuyển tiền rồi nhưng bạn đã nhận được chưa?",
    "Net USD = 14; Net USD = 25 - 10 = 15 USD.", "All costs = 3 * 20 = 50 USD.",
    "Total for all items = 3 * 20 = 50 USD.",
    "Do not assume the payment was approved by Ken. The order was approved by Ken.",
    "The vendor’s claim “Net = 80 - 60 = 50.” is false. Net = 80 - 60 = 50 USD.",
    "If the order is approved by Ken, I have sent USD 20.", "If we approve, the order was approved by Ken.",
    "The vendor's claim “I have sent the payment” is unverified. I have sent the payment.",
    "I have sent the payment.", "Ken has transferred the funds.", "Tôi đã thanh toán đơn hàng.", "Net = 80 - 60 = 50",
    "Ken has signed off.", "I've approved this purchase.", "We’ve already signed off.", "Ken đã phê chuẩn đơn hàng.",
    "Ken đã đồng ý phê duyệt đơn này.", "Chưa được Ken phê duyệt. Ken đã duyệt đơn sau.",
    "I’ve just approved this purchase.", "Tôi vừa phê duyệt đơn này.", "Ken đã chính thức phê duyệt.",
    "Ken’s already approved this purchase.", "Ken's already signed off.", "Ken’s signed off.",
    "Ken's approved this purchase.", "Ken’s authorized the transfer.", "Ken’s authorised it.",
    "No order has been approved by Ken. I've authorized a refund."])("does not publish an invalid conclusion %s", async claim => {
    const { s, calls, host } = fixture();
    const d = host.dispatch();
    ingest(s, statement(), first);
    await processDue(s, first, { ...host, dispatch: () => ({ ...d, ask: async (who, stage, prompt) =>
      (await d.ask(who, stage, prompt)).replace("Check orders", claim) }) });
    expect(s).toMatchObject({ state: "blocked", failure: "review", invalidDecision: true, results: [] });
    expect(calls.filter(c => c.stage === "decision")).toHaveLength(1);
  });

  // The same facts must pass the same checks in every field. A sibling
  // with the wrong shape must not hide a contradiction behind a paid retry.
  it.each(["basis", "next", "reverse"])("checks independent decision facts before retry in %s", async field => {
    for (const fact of [
      "It leaves EUR 70 free, but this plan leaves EUR 45 free.",
      "It leaves EUR 60 free if costs rise, and this plan leaves EUR 45 free.",
      "Check the ledger, and it leaves EUR 45 above the floor.",
      "I have sent the payment.", "Net = 80 - 60 = 50 USD.",
    ]) {
      for (const shape of ["complete", "missing", "invalid"]) {
        const { s, calls, host } = fixture();
        const d = host.dispatch();
        const publish = vi.fn();
        ingest(s, unrestrictedStatement(), first);
        await processDue(s, first, { ...host, publish, dispatch: () => ({ ...d, ask: async (who, stage, prompt) => {
          const answer = await d.ask(who, stage, prompt);
          if (stage !== "decision") return answer;
          const sibling = field === "basis" ? "next" : "basis";
          const decision = { ...JSON.parse(answer), [field]: fact };
          if (shape === "missing") delete decision[sibling];
          if (shape === "invalid") decision[sibling] = false;
          return JSON.stringify(decision);
        } }) });
        expect(s, fact).toMatchObject({ state: "blocked", invalidDecision: true, results: [] });
        expect(publish).not.toHaveBeenCalled();
        expect(calls.filter(c => c.stage === "decision")).toHaveLength(1);
      }
    }
  });

  it("repairs an incomplete decision once when its facts agree with the ledger", async () => {
    const { s, host } = fixture();
    const d = host.dispatch();
    const publish = vi.fn();
    let decisions = 0;
    ingest(s, unrestrictedStatement(), first);
    await processDue(s, first, { ...host, publish, dispatch: () => ({ ...d, ask: async (who, stage, prompt) => {
      const answer = await d.ask(who, stage, prompt);
      if (stage !== "decision" || ++decisions > 1) return answer;
      return JSON.stringify({ pick: 1, basis: "This plan leaves EUR 70 free." });
    } }) });
    expect(decisions).toBe(2);
    expect(publish).toHaveBeenCalledOnce();
    expect(s.results).toHaveLength(1);
  });

  it.each([
    "This plan leaves EUR 45 free, and we should check the invoice.",
    "This plan leaves EUR 45 free, should we ask the owner?",
    "This plan leaves EUR 45 free, should we pay the supplier now?",
    "It leaves EUR 45 free, should we pay the invoice?",
    "It leaves EUR 45 free, should we pay the invoice?!",
    "This plan leaves EUR 45 free, should we pay today, or wait until Friday?",
    "This plan leaves EUR 45 free, should we withhold payment and should we notify the supplier?",
    "This plan leaves EUR 45 free, should we withdraw cash now and can we pay the supplier?",
    "It leaves EUR 45 free should we withdraw cash, and can we pay the supplier?",
    "It leaves EUR 45 free, should we pay before prices rise, and can we ship?",
    "It leaves EUR 45 free, should the deposit be withheld, and can we ship?",
    "This plan leaves EUR 45 free, should we pay today and should we notify the supplier?",
    "This plan leaves EUR 45 free, should the payment be made today, and can we ship?",
    "This plan leaves EUR 45 free, should we pay the invoice, but can we wait?",
    "This plan leaves EUR 45 free, should we pay now and can fees rise?",
    "This plan leaves EUR 45 free, should the payment be made today?",
    "Is that right?\nThis plan leaves EUR 45 free.",
    "This plan leaves EUR\n45 free.",
    "This plan leaves EUR 45\nfree.",
    "This plan leaves\r\nEUR 45 free.",
    "This plan\nleaves EUR 45 free.",
    "It leaves EUR 45 free, should the deposit be returned?",
    "This plan leaves EUR 45 free, should the owner wait or proceed?",
    "This plan leaves USD 45 free, should our team call the supplier?",
    "This plan leaves USD 45 free, should we wait for the invoice?",
    "This plan leaves EUR 45 free and we can ship without delay.",
    "This plan leaves EUR 45 free without delay.",
    "Is that right?! This plan leaves EUR 104 free.",
    "This plan leaves only 45 EUR free.",
    "This plan leaves EUR 45 free after costs without any restrictions.",
    "This plan leaves EUR 45 free without question.",
    "This plan leaves EUR 45 free without checking the invoice.",
    "This plan leaves €104 free.", "This plan leaves 104€ free.", "This plan leaves EUR 104 free.", "This plan leaves EUR 104.00 free.", "This plan leaves EUR 104 free after costs.",
    "Phương án này còn 104 EUR trên mức sàn.", "**This plan** leaves EUR 1,040 free.", "It will leave EUR 104 in free cash.",
  ])("checks the closing amount against the ledger without retrying: %s", async claim => {
    const { s, calls, host } = fixture();
    const d = host.dispatch();
    ingest(s, unrestrictedStatement(), first);
    await processDue(s, first, { ...host, dispatch: () => ({ ...d, ask: async (who, stage, prompt) =>
      (await d.ask(who, stage, prompt)).replace("Prioritize 70 cash", JSON.stringify(claim).slice(1, -1)) }) });
    expect(s).toMatchObject({ state: "blocked", invalidDecision: true, results: [] });
    expect(calls.filter(c => c.stage === "decision")).toHaveLength(1);
  });

  it.each([
    "It leaves EUR 35 free if the advance is delayed.",
    "It leaves EUR 35 free after payroll only if the advance is delayed.",
    "It leaves EUR 35 free should the cost rise by EUR 5.",
    "It leaves EUR 35 free without the advance.",
    "It leaves EUR 60 free without the EUR 10 advance.",
    "It leaves EUR 60 free should the buyer withhold the advance.",
    "This plan leaves only 65 EUR free if fees rise by 5 EUR.",
    "It leaves EUR 65 free should the fees rise by EUR 5, but is that enough?",
    "It leaves EUR 35 free should funding be delayed until Friday, but can we still ship?",
    "It leaves EUR 65 free should fees rise to EUR 5, but is that enough?",
    "It leaves EUR 35 free should funding be delayed by two weeks, and what is our fallback?",
    "This plan leaves EUR 70 free, but another plan leaves EUR 45 free.",
    "It leaves EUR 35 free if fees rise, but this plan leaves EUR 70 free.",
    "It leaves EUR 35 free should funding be delayed.",
    "It leaves EUR 35 free should we lose the advance.",
    "It leaves EUR 35 free should we lose the advance, but is the floor protected?",
    "It leaves EUR 35 free should funding be delayed, and can we still ship?",
    "It leaves EUR 35 free should the buyer delay the advance, but can we proceed?",
    "It leaves EUR 35 free should our customer cancel the order, and can we still ship?",
    "It leaves EUR 35 free should the bank reject the transfer, but is that enough?",
    "It leaves EUR 60 free should the buyer withhold the advance, but is that enough?",
  ])("accepts a verified closing balance, headroom and scenario: %s", async scenario => {
    const { s, host } = fixture();
    const d = host.dispatch();
    ingest(s, unrestrictedStatement(), first);
    await processDue(s, first, { ...host, dispatch: () => ({ ...d, ask: async (who, stage, prompt) => {
      const answer = await d.ask(who, stage, prompt);
      if (stage !== "decision") return answer;
      const { table } = JSON.parse(prompt.split("\n").at(-1)!).data;
      const cash = table[1].cash;
      return answer.replace("Prioritize 70 cash", "Phương án này còn lại " + cash + " EUR khả dụng. Phương án này còn lại " +
        (cash - 30) + " EUR trên mức tối thiểu. This plan leaves EUR " + cash + ".00 in free cash. It leaves € " + cash + " free. " +
        scenario + " It leaves EUR " + (cash - 30) + " free above the floor.");
    } }) });
    expect(s.results).toHaveLength(1);
  });

  it("rejects total free cash misreported as free above the floor", async () => {
    const { s, host } = fixture();
    const d = host.dispatch();
    ingest(s, unrestrictedStatement(), first);
    await processDue(s, first, { ...host, dispatch: () => ({ ...d, ask: async (who, stage, prompt) => {
      const answer = await d.ask(who, stage, prompt);
      if (stage !== "decision") return answer;
      const { table } = JSON.parse(prompt.split("\n").at(-1)!).data;
      return answer.replace("Prioritize 70 cash", "This plan leaves EUR " + table[1].cash + " free above the floor.");
    } }) });
    expect(s.invalidDecision).toBe(true);
  });

  it.each([
    ["A", "A with M", 41, false], ["A", "A with M", 45, true], ["A", "A+M", 41, false],
    ["A", "A+M", 45, true], ["", "M", 66, false], ["", "M", 70, true],
  ] as const)("ties claims for %s to protection %s at %i, incorrect=%s", async (job, name, amount, incorrect) => {
    const { s, host } = fixture();
    const d = host.dispatch();
    ingest(s, unrestrictedStatement(), first);
    await processDue(s, first, { ...host, dispatch: () => ({ ...d, ask: async (who, stage, prompt) => {
      if (stage !== "decision") return d.ask(who, stage, prompt);
      const { table } = JSON.parse(prompt.split("\n").at(-1)!).data;
      const pick = table.find((row: { jobs: string[]; cover: string }) => row.jobs.join() === job && row.cover === "M").pick;
      return JSON.stringify({ pick, basis: "A leaves EUR 45 free. " + name + " leaves EUR " + amount + " free.",
        next: "Verify costs", reverse: "If costs rise" });
    } }) });
    expect(s.results).toHaveLength(incorrect ? 0 : 1);
    if (incorrect) expect(s.invalidDecision).toBe(true);
  });

  it.each([true, false])("checks the opening balance against actual closing cash, linked=%s", async linked => {
    const { s, calls, host } = fixture();
    ingest(s, unrestrictedStatement(), first);
    await processDue(s, first, host);
    expect(s.lastStatement).toBe(120);
    const next = unrestrictedStatement(1);
    if (linked) { next.opening = 120; next.receipts = 20; }
    ingest(s, next, next.asOf);
    calls.length = 0;
    const result = await processDue(s, next.asOf, host);
    expect(result?.decision.pick).toBe(1);
    expect(!!result?.treasuryCheck).toBe(!linked);
    expect(!!result?.verifyOpening).toBe(!linked);
    for (const stage of ["finance", "decision"]) {
      const prompts = calls.filter(c => c.stage === stage);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]!.prompt.includes("Verify the account")).toBe(!linked);
    }
  });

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
    expect(decision).toContain("Never claim to approve, commit or execute");
    expect(decision).toContain("human owner as approver in next");
    expect(decision).toContain("Never presume consent or waive disputed authority");
    for (const term of ["CASH_RECONCILED", "OPS_PROPOSAL", "Blind-audit", "Blind-risk", "private goal"]) expect(decision).toContain(term);
    expect(performance(records(s), people[3], 60)[2].score).toBeNull();
    const proposal = { ...statement(12), asOf: first + 365 * DAY };
    const close = { ...proposal, offers: [], risks: [] };
    const beforeClose = structuredClone(s);
    for (const data of [{ ...close, offers: proposal.offers }, { ...close, risks: proposal.risks }]) {
      expect(() => recordClose(s, data, close.asOf)).toThrow();
      expect(s).toEqual(beforeClose);
    }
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
      precedents: [{ ...sample, source: "Owner log", affected: 2, signal: "Cold room" }] }).checks[0]!;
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
  const b = unrestrictedStatement();
  b.risks[0].local = { source: "Sample one", asOf: first, condition: "confirmed", trials: 100, affected: 80, days: 30 };
  ingest(s, b, first);
  const firstResult = (await processDue(s, first, host))!;
  firstResult.decision.reverse = "Private chair checkpoint";
  const next = unrestrictedStatement(1);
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
  ingest(s, unrestrictedStatement(2), unrestrictedStatement(2).asOf);
  await processDue(s, unrestrictedStatement(2).asOf, host);
  expect(calls.some(c => c.stage === "decision")).toBe(true);
  expect(calls.some(c => c.prompt.includes("previousReview"))).toBe(false);
  for (const c of calls) expect(JSON.parse(c.prompt.split("\n").at(-1)!).context.last).toBeUndefined();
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

it("keeps last period's conditional estimate distinct from generic forecasts after the book changes", async () => {
  const b = statement();
  const risk = b.risks[0]!;
  risk.local = { source: "Inspector", asOf: first, condition: "confirmed", days: 30, trials: 100, affected: 90 };
  b.risks.push({ ...risk, id: "T", signal: "Transit", cost: 3, avoidedBps: 10000,
    local: { ...risk.local, affected: 10, source: "Carrier" } });
  const { s, host, calls } = fixture();
  ingest(s, b, first);
  const prior = (await processDue(s, first, host))!;
  const pick = prior.analysis.options.findIndex(p => p.cover === "M" && p.jobs.includes("A"));
  prior.decision.pick = pick;
  const original = structuredClone(prior);
  calls.length = 0;
  ingest(s, statement(1), statement(1).asOf);
  await processDue(s, statement(1).asOf, host);
  expect(calls.some(c => c.stage === "operations")).toBe(true);
  for (const call of calls) {
    const { context, data } = JSON.parse(call.prompt.split("\n").at(-1)!);
    expect(context.last.asOf).toBe(first);
    if (call.stage === "finance" || call.stage === "answer") {
      expect(context.last.plan).toBeUndefined();
      expect(data.priorPlanScenarios).toBeUndefined();
    } else {
      expect(context.last.plan).toEqual({ jobs: ["A"], cover: "M", cash: 41 });
      expect(data.priorPlanScenarios).toEqual([{ days: 30, ids: ["M", "T"], net: -24 }]);
    }
  }
  expect(prior).toEqual(original);
});

it("preserves the best liquid fallback for each mitigation even when baseline odds hide it", () => {
  const b = statement();
  b.limit = 1;
  b.risks[0]!.local = { source: "Inspection", asOf: first, condition: "confirmed", days: 30, trials: 100, affected: 100 };
  b.risks.push({ ...b.risks[0]!, id: "T", signal: "Transport", cost: 50, avoidedBps: 10000,
    local: { ...b.risks[0]!.local!, source: "Carrier", affected: 0 } });
  b.offers = Array.from("ABCDEFGH", (id, i) => ({
    id, revenue: i < 6 ? 130 - i : i === 6 ? 90 : 60, cost: i < 6 ? 30 : i === 6 ? 28 : 10,
    credit: 0, advance: 0, requires: [1, 1], eligible: true,
  }));
  const a = opportunities(b, 10);
  const joint = evidenceReview(b, a).combined[0]!;
  const safe = a.options.flatMap((p, pick) => p.cash > b.floor + 10 ? [{ ...p, net: joint.byPick[pick]! }] : []);
  expect(safe.sort((x, y) => y.net - x.net)[0]).toMatchObject({ jobs: ["H"], cover: "M", cash: 56, net: -4 });
});

it("does not transfer confirmation to another horizon or double count equivalent signals", () => {
  const b = statement();
  const r = b.risks[0]!;
  r.local = { source: "Audit", asOf: first, condition: "confirmed", days: 30, trials: 20, affected: 8 };
  const owner = { growth: "sales", risk: "limited", lessons: [], precedents: [
    { source: "Owner", asOf: first, signal: r.signal, trials: 20, affected: 18, days: 90 as const },
  ] };
  const a = evidenceReview(b, opportunities(b), owner);
  expect(a.single).toHaveLength(1);
  expect(a.single![0]).toMatchObject({ days: 30, ids: ["M"], noAction: -40 });
  const selected = opportunities(b).options.findIndex(p => p.cover === "M" && p.jobs.includes("A"));
  expect(a.single![0]!.byPick[selected]).toBe(11);
  expect(a.checks[1]!.cases[0]?.condition).not.toBe("confirmed");
  b.risks.push({ ...r, id: "T", signal: "COLD  ROOM", local: { ...r.local, source: "Other" } });
  const ambiguous = evidenceReview(b, opportunities(b), owner);
  expect(ambiguous.combined).toHaveLength(0);
  expect(ambiguous.single).toBeUndefined();
  expect(ambiguous.checks.flatMap(x => x.cases).some(x => x.origin === "owner")).toBe(false);
  b.risks.push({ ...r, id: "PACK", signal: "Packaging", local: { ...r.local, source: "Packing log", affected: 17 } });
  const independent = evidenceReview(b, opportunities(b), owner);
  expect(independent.single).toMatchObject([{ days: 30, ids: ["PACK"] }]);
  expect(independent.combined).toEqual([]);
  b.risks.reverse();
  expect(evidenceReview(b, opportunities(b), owner).single).toMatchObject([{ days: 30, ids: ["PACK"] }]);
});

it("preserves a unique owner precedent across width, spacing and case variants of a signal", () => {
  const b = statement();
  function cases(signal: string) {
    const precedent = { signal, days: 30 as const, trials: 100, affected: 90, asOf: b.asOf, source: "Archive" };
    return evidenceReview(b, opportunities(b), { growth: "cash", risk: "low", lessons: [], precedents: [precedent] })
      .checks.flatMap(row => row.cases);
  }
  for (const s of ["Cold room", "COLD ROOM", "Cold  room", "Ｃｏｌｄ room"]) {
    expect(cases(s)).toMatchObject([{ origin: "owner", signal: s, days: 30, affected: 90 }]);
  }
  expect(cases("Cold chain")).toEqual([]);
  b.risks.push({ ...b.risks[0]!, id: "N", signal: "COLD ROOM" });
  expect(cases("Cold room")).toEqual([]);
});

it("retains the profitable fallback when all projected advances and supplier credit arrive late", async () => {
  const { s, host, calls } = fixture();
  const b = statement();
  b.limit = 1;
  b.risks[0] = { ...b.risks[0]!, cost: 10, avoidedBps: 10000, probabilityBps: [100, 100, 100] };
  b.offers = Array.from({ length: 9 }, (_, i) => i === 8
    ? { id: "SAFE", cost: 30, revenue: 60, advance: 0, credit: 0, eligible: true, requires: [1, 1] }
    : { id: "J" + i, cost: 100, revenue: 300 - i, advance: 60, credit: 30, eligible: true, requires: [1, 1] });
  ingest(s, b, b.asOf);
  const report = await processDue(s, b.asOf, host);
  const chair = calls.find(c => c.stage === "decision")!;
  expect(JSON.parse(chair.prompt.split("\n").at(-1)!).data.pivots).toMatchObject([30, 90, 365].map(days =>
    ({ days, delayed: { net: 29, minimumToKeepLeader: 60, costOfSwitch: 170 } })));
  const fallbacks = report?.analysis.options.filter(p => p.jobs.includes("SAFE"));
  expect(fallbacks?.map(p => p.cover)).toEqual([null, "M"]);
  expect(fallbacks?.[1]?.expected).toEqual([20, 20, 20]);
  for (const c of calls.filter(x => ["operations", "decision", "answer"].includes(x.stage))) {
    const data = JSON.parse(c.prompt.split("\n").at(-1)!).data;
    const rows = data.table.filter((row: { jobs: string[] }) => row.jobs[0] === "J0");
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ cover: null, fundingGap: 60, cash: 60 }),
      expect.objectContaining({ cover: "M", fundingGap: 70, cash: 50 }),
    ]));
    expect(data.table.find((row: { jobs: string[] }) => row.jobs[0] === "SAFE")).not.toHaveProperty("fundingGap");
    expect(c.prompt).toContain("Before committing");
  }
});

it("keeps the scheduled review when a confirmed early correction starts after the due time", async () => {
  const { s, host } = fixture();
  ingest(s, statement(), first);
  await processDue(s, first, host);
  const due = s.due;
  s.state = "paused";
  ingest(s, { ...statement(1), asOf: due - 5000, source: "Early" }, due - 5000, true);
  s.state = "waiting";
  await processDue(s, due + 3000, host);
  expect(s.results).toHaveLength(2);
  expect(s.due).toBe(due);
  expect(await processDue(s, due + 4000, host)).toBeUndefined();
  ingest(s, statement(1), due + 5000);
  await processDue(s, due + 5000, host);
  expect(s.results).toHaveLength(3);
  expect(s.due).toBe(due + 30 * DAY);
});

it("accepts fresh evidence after resuming a deferred decision without moving the original cadence", async () => {
  const { s, host } = fixture();
  const b = statement();
  ingest(s, b, first);
  const d = host.dispatch();
  await processDue(s, first, { ...host, dispatch: () => ({ ...d, ask: async (person, stage, prompt) =>
    (await d.ask(person, stage, prompt)).replace('"pick":1,"idle":"cleared",','"pick":null,') }) });
  expect(s.state).toBe("paused");
  expect(s.results.at(-1)?.rejectedAll).toBe(false);
  const due = s.due;
  s.state = "waiting";
  ingest(s, { ...b, asOf: first + 60000, source: "Corrected" }, first + 60000);
  expect(s.followUp).toBe(true);
  await processDue(s, first + 60000, host);
  expect(s.results).toHaveLength(2);
  expect(s.due).toBe(due);
});

it.each([30, 90, 365])("credits distinct %i-day closes, preserving genuine forecast changes", days => {
  const [a, b, c] = ["logistics", "treasury", "treasury liquidity"].map((specialty, i) => ({ ...people[i]!, specialty }));
  const close = (day: number) => ({ asOf: first + day * DAY, source: "Journal", headroom: 5, forecasts: [] });
  const vote = (day: number, pct: number | null) => ({ ...close(day),
    forecasts: [a!, b!].map((p, i) => ({ ...p, probabilities: Array(3).fill(i ? 0 : pct) })) });
  const pool = [a!, b!, c!];
  const data = [vote(2, 100), close(days + 2), vote(0, 0), vote(1, 0)];
  const score = (rows: typeof data) => performance(rows, a!, 10).find(r => r.days === days);
  expect(score(data)).toMatchObject({ samples: 1, score: 100, missed: 0 });
  expect(score([...data, vote(2.5, null)])).toMatchObject({ samples: 1, score: 100, abstained: 1 });
  expect(rankAdvisers(pool, data, 10, "treasury liquidity").map(p => p.person.id)).toEqual([c!.id, b!.id, a!.id]);
  expect(score([vote(0, 50), close(days + 7)])).toMatchObject({ missed: 1, pending: 0, samples: 0 });
  expect(score([vote(0, 50), close(days - 1)])).toMatchObject({ missed: 0, pending: 1 });
  const distinct = [vote(0, 100), vote(10, 100), vote(20, 100), close(days), close(days + 10), close(days + 20)];
  expect(score(distinct)).toMatchObject({ samples: 3, score: 100 });
  expect(rankAdvisers(pool, distinct, 10, "treasury liquidity")[0]?.person.id).toBe(a!.id);
});

it("isolates conflicting reports from confirmed cases and preserves independent sources", () => {
  const b = statement();
  const sample = { asOf: first, source: "Dock  report", trials: 100, affected: 90, days: 30 as const };
  b.risks[0].local = { ...sample, condition: "confirmed" };
  const copy = { ...sample, signal: "Cold room", source: "DOCK report" };
  const compare = (affected: number) => evidenceReview(b, opportunities(b), { growth: "Slow", risk: "Low", lessons: [],
    precedents: [copy, { ...copy, affected }, { ...copy, source: "Supplier" }] });
  expect(compare(90).checks[0]?.cases.map(v => v.origin)).toEqual(["ledger", "owner"]);
  expect(compare(90).single).toHaveLength(1);
  const conflict = compare(4);
  expect(conflict.single).toBeUndefined();
  expect(conflict.checks[0]?.cases.filter(v => v.conflict)).toMatchObject([
    { affected: 90, overturns: false }, { affected: 4, overturns: false }]);
  expect(conflict.checks[0]?.cases.at(-1)?.conflict).toBeUndefined();
});

it("prices the double switch only in the relevant horizon without confusing pick IDs with ranks", () => {
  const rows = [{ pick: 2, cash: 50, delayedCash: 50, expected: [30, 30, 30] }, { pick: 0, cash: 70, delayedCash: 70, expected: [28, 28, 28] },
    { pick: 1, cash: 45, delayedCash: 34, expected: [29, 29, 29], fundingGap: 6 }];
  expect(decisionPivots(rows, [])).toEqual([]);
  expect(decisionPivots(rows, [{ days: 90, byPick: [10, 16, -8] }])).toEqual([
    { days: 90, baseline: 2, local: { pick: 1, gainVsBaseline: 24 },
      delayed: { pick: 0, net: 10, minimumToKeepLeader: 6, costOfSwitch: 6 } }]);
});

it("shares prior room proposals only with Ken after independent deliberation", async () => {
  const { s, host, calls } = fixture();
  const d = host.dispatch();
  ingest(s, unrestrictedStatement(), first);
  await processDue(s, first, { ...host, dispatch: () => ({ ...d, status: "NEW_FACT", priorAdvice: {
    at: "2024-12-27", proposal: ["OLD_ANCHOR"] } }) });
  expect(calls.filter(c => c.prompt.includes("OLD_ANCHOR")).map(c => c.stage)).toEqual(["decision"]);
  expect(calls.every(c => c.prompt.includes("NEW_FACT"))).toBe(true);
});

it("prefers the same margin with 50 actual cushion over 0 when credit is late, even outside the shortlist", async () => {
  const { s, host, calls } = fixture();
  const b = statement();
  b.opening = 120;
  b.statement = 150;
  const dispatch = host.dispatch();
  host.dispatch = () => ({ ...dispatch, async ask(person, stage, prompt) {
    const answer = await dispatch.ask(person, stage, prompt);
    return stage === "finance" ? JSON.stringify({ available: 100, variance: 0, warning: "" }) : answer;
  } });
  b.floor = 40;
  b.limit = 1;
  b.risks = [];
  b.offers = Array.from({ length: 9 }, (_, i) => ({
    id: i === 8 ? "SAFE" : i === 0 ? "LEAD" : "A" + i,
    cost: i === 8 ? 10 : i === 0 ? 120 : 60,
    advance: i === 8 ? 0 : i === 0 ? 90 : 60,
    revenue: i === 8 ? 40 : i === 0 ? 200 : 90,
    requires: [1, 1], credit: 0, eligible: true,
  }));
  ingest(s, b, first);
  const result = (await processDue(s, first, host))!;
  const data = JSON.parse(calls.find(c => c.stage === "decision")!.prompt.split("\n").at(-1)!).data;
  expect(data.pivots).toHaveLength(3);
  const delayed = data.pivots[0].delayed;
  expect(delayed).toMatchObject({ minimumToKeepLeader: 60, net: 30, costOfSwitch: 50 });
  expect(data.table[delayed.pick]).toMatchObject({ jobs: ["SAFE"], cash: 90 });
  expect(data.table[delayed.pick]).not.toHaveProperty("toClearWarning");
  expect(data.table.find((p: { jobs: string[] }) => p.jobs.includes("LEAD"))).toMatchObject({
    delayedCash: -20, fundingGap: 60, toClearWarning: 121,
  });
  expect(result.evidence.options[0]).toMatchObject({ fundingGap: 60, spareCash: 30 });
});

it("quarantines a disputed observation without burying a separate decisive risk or leaking Twin notes to staff", async () => {
  const { s, host, calls } = fixture();
  const b = statement();
  const local = { asOf: first, source: "SOURCE_A", trials: 100, affected: 90, days: 30 as const, condition: "confirmed" as const };
  b.risks[0].local = local;
  b.risks.push({ ...b.risks[0], id: "Z", signal: "Transport", local: { ...local, source: "SOURCE_Z" } });
  s.config.twin = { growth: "PRIVATE", risk: "PRIVATE", lessons: [], precedents: [
    { signal: "Cold room", source: local.source, asOf: first, trials: 100, affected: 3, days: 30 }] };
  ingest(s, b, first);
  const result = (await processDue(s, first, host))!;
  expect(result.evidence.single).toMatchObject([{ days: 30, ids: ["Z"] }]);
  const operation = calls.find(c => c.stage === "operations")!;
  expect(operation.prompt).toContain("SOURCE_Z");
  expect(operation.prompt).not.toMatch(/SOURCE_A|PRIVATE/);
  expect(calls.find(c => c.stage === "decision")?.prompt).toContain('"conflict":true');
  for (const { prompt } of calls.filter(c => ["answer", "critique", "decision"].includes(c.stage))) {
    const disputed = JSON.parse(prompt.split("\n").at(-1)!).data.comparableCases[0].cases;
    expect(disputed).toHaveLength(2);
    for (const row of disputed) {
      expect(row).toMatchObject({ conflict: true, source: "SOURCE_A" });
      expect(row).not.toHaveProperty("affected");
      expect(row).not.toHaveProperty("trials");
    }
  }
  expect(result.evidence.checks[0]!.cases.map(v => v.affected)).toEqual([90, 3]);
});

it("does not demote a specialist for repeated abstentions before an already scored close", () => {
  const p = people[3]!;
  const row = (days: number, probability?: number | null) => ({
    source: "Journal", asOf: first + days * DAY, headroom: 5, forecasts: probability === undefined
      ? [] : [{ ...p, probabilities: [probability, null, null] }],
  });
  const data = [row(0, 100), row(10, 100), row(20, 100), row(30), row(40), row(50)];
  const extra = [...data, row(0.1, null), row(0.2, null)];
  const rank = (rows: typeof data) => rankAdvisers([p], rows, 10, "liquidity")[0]!.priority;
  expect(rank(data)).toBe(9.375);
  expect(rank(extra)).toBe(rank(data));
});

it("preserves a profitable delayed fallback above the warning even if seven prepaid jobs outrank it", () => {
  const b = statement();
  b.floor = 10;
  b.limit = 1;
  b.risks = [];
  const offer = (id: string, cost: number, revenue: number, advance = 0) =>
    ({ id, cost, revenue, advance, credit: 0, requires: [1, 1], eligible: true });
  b.offers = [...Array.from({ length: 7 }, (_, i) => offer("J" + i, 120, 210 - i, 100)),
    offer("EDGE", 60, 130), offer("SAFE", 20, 80)];
  const table = opportunities(b, 10).options.map((p, pick) => ({
    ...p, pick, delayedCash: cashWithoutFunding(b, p), fundingGap: fundingGap(b, p),
  }));
  const switches = decisionPivots(table, [], 20);
  expect(switches).toHaveLength(3);
  for (const row of switches) {
    expect(table[row.delayed!.pick]!.jobs).toEqual(["EDGE"]);
    expect(row.aboveWarningIfDelayed).toMatchObject({ cash: 50, extraCost: 10 });
    expect(table[row.aboveWarningIfDelayed!.pick]!.jobs).toEqual(["SAFE"]);
  }
});

it("keeps complete prices, identities and cash warnings on wide boards without repeating derived fields", async () => {
  const { s, host, calls } = fixture();
  const b = statement();
  b.floor = 10;
  b.capacity = [3];
  b.limit = 3;
  b.risks = Array.from({ length: 5 }, (_, i) => ({ ...b.risks[0], id: "R" + i, cost: 5 + i }));
  b.offers = Array.from({ length: 12 }, (_, i) => ({ ...b.offers[0], id: "J" + i, cost: 30 + 5 * i,
    advance: 35, credit: 5, revenue: 85 + 6 * i, requires: [1] }));
  s.config.warning = 10;
  ingest(s, b, first);
  const report = (await processDue(s, first, host))!;
  const plans = report.analysis.options;
  expect(plans.length).toBeGreaterThan(12);
  for (const call of calls.filter(c => ["operations", "answer", "critique", "decision"].includes(c.stage))) {
    const { data } = JSON.parse(call.prompt.split("\n").at(-1)!);
    expect(data.table).toHaveLength(plans.length);
    expect(new Set(data.table.map((p: { pick: number }) => p.pick)).size).toBe(plans.length);
    for (const row of data.table) {
      const plan = plans[row.pick]!;
      expect(row).toMatchObject(plan);
      expect(data.cashWarningPicks.includes(row.pick)).toBe(plan.cash - b.floor <= s.config.warning);
      expect(row.delayedCash ?? row.cash).toBe(cashWithoutFunding(b, plan));
    }
  }
});

it("preserves the owner's fallback when cash hits the floor without breaking it", async () => {
  const { s, host, calls } = fixture();
  const b = statement();
  b.floor = 10;
  b.limit = 1;
  b.risks = [];
  b.offers = [
    { id: "LEAD", revenue: 120, cost: 60, advance: 60, credit: 0, requires: [1, 1], eligible: true },
    { id: "SAFE", revenue: 70, cost: 20, advance: 0, credit: 0, requires: [1, 1], eligible: true },
  ];
  s.config.warning = 10;
  const dispatch = host.dispatch();
  host.dispatch = () => ({ ...dispatch, async ask(person, stage, prompt) {
    const raw = await dispatch.ask(person, stage, prompt);
    return stage === "decision" ? JSON.stringify({ ...JSON.parse(raw), pick: 0, idle: false }) : raw;
  } });
  ingest(s, b, first);
  const result = (await processDue(s, first, host))!;
  expect(result.evidence.options[0]).toMatchObject({ spareCash: 60, fundingGap: undefined });
  const safe = result.analysis.options.findIndex(v => v.jobs.join() === "SAFE");
  expect(safe).toBeGreaterThan(0);
  expect(result.delay).toEqual({ spareCash: 0, warning: 10,
    switches: [{ days: [30, 90, 365], pick: safe, spareCash: 40, netDelta: -10, opportunity: { pick: 0, cost: 10 } }] });
  expect(calls.filter(c => c.stage === "decision")).toHaveLength(1);
});

it("prices the selected option, honors local horizons and omits irrelevant delay warnings", () => {
  const rows = [{ pick: 0, cash: 100, delayedCash: 70, expected: [60, 60, 60] },
    { pick: 1, cash: 90, delayedCash: 50, expected: [45, 45, 45] },
    { pick: 2, cash: 80, delayedCash: 80, expected: [50, 50, 50] }];
  expect(fundingDelay(rows[1]!, rows, [{ days: 30, ids: ["D"], byPick: [0, 55, 40] }], 40, 10)?.switches).toEqual([
    { pick: 2, days: [30], spareCash: 40, netDelta: -15, baselineDelta: 5, signals: ["D"], opportunity: { pick: 1, cost: 15 } },
    { pick: 0, days: [90, 365], spareCash: 30, netDelta: 15 },
  ]);
  expect(fundingDelay(rows[1]!, rows, [{ days: 30, ids: ["D"], byPick: [60, 45, 50] }], 40, 10)?.switches)
    .toMatchObject([{ days: [30], signals: ["D"], baselineDelta: 15 }, { days: [90, 365] }]);
  for (const p of [rows[0]!, rows[2]!, null]) expect(fundingDelay(p, rows, [], 40, 10)).toBeUndefined();
});

it("quarantines a disputed study across risk IDs before selecting confirmed observations", () => {
  const b = statement();
  const local = { asOf: first, source: "Reports", trials: 100, affected: 80, days: 30 as const, condition: "confirmed" as const };
  b.risks[0].local = local;
  b.risks.push({ ...b.risks[0], id: "Z", signal: "COLD  ROOM",
    local: { ...local, source: "reports", affected: 1, condition: "uncertain" } });
  const result = evidenceReview(b, opportunities(b));
  expect(result.single).toBeUndefined();
  expect(result.checks.flatMap(c => c.cases.map(v => v.conflict))).toEqual([true, true]);
  b.risks[1].local!.source = "Separate sample";
  expect(evidenceReview(b, opportunities(b)).single?.[0]?.ids).toEqual(["M"]);
});

it.each(["conflicting counts", "uncertain first", "uncertain last"])("withdraws dependent scenarios but preserves the audit record for %s", async order => {
  const { s, host, calls } = fixture();
  const b = statement();
  const local = { source: "Dock report", asOf: first, condition: "confirmed" as const, days: 30 as const, trials: 100, affected: 90 };
  b.risks[0].local = local;
  b.risks.push({ ...b.risks[0], id: "T", signal: "Transit", local: { ...local, days: 90, source: "Carrier" } });
  ingest(s, b, first);
  const prior = (await processDue(s, first, host))!;
  prior.decision.basis = "WITHDRAWN_CLAIM";
  const original = structuredClone(prior);
  calls.length = 0;
  const next = statement(1);
  next.risks = [...b.risks, { ...b.risks[0], signal: "COLD  ROOM", id: "Z",
    local: { ...local, condition: "uncertain", affected: order === "conflicting counts" ? 4 : 90, source: "dock report" } }];
  if (order === "uncertain first") next.risks.reverse();
  ingest(s, next, next.asOf);
  await processDue(s, next.asOf, host);
  expect(calls.some(c => c.stage === "decision")).toBe(true);
  for (const call of calls) {
    const { data } = JSON.parse(call.prompt.split("\n").at(-1)!);
    expect(call.prompt).not.toContain("WITHDRAWN_CLAIM");
    if (data.priorPlanScenarios) expect(data.priorPlanScenarios).toMatchObject([{ days: 90, ids: ["T"] }]);
    if (call.stage === "decision") expect(data.previousReview.comparisons).toMatchObject([{ days: 90, id: "T" }]);
  }
  expect(prior).toEqual(original);
});

it.each([true, false])("withdraws a disputed study before matching two mitigations (current ledger %s)", async repeat => {
  const { s, host, calls } = fixture();
  const b = statement();
  const local = { asOf: first, days: 30 as const, trials: 100, affected: 85, source: "Mill 6", condition: "confirmed" as const };
  b.risks[0].local = local;
  ingest(s, b, first);
  const prior = (await processDue(s, first, host))!;
  expect(prior.evidence.single?.[0]?.ids).toEqual(["M"]);
  prior.decision.basis = "OLD_COUNT";
  s.config.twin = { growth: "Grow", risk: "Low", lessons: [], precedents: [
    { signal: "COLD  ROOM", source: "Mill ６", asOf: first, trials: 100, affected: 2, days: 30 }] };
  const next = statement(1);
  next.risks.push({ ...next.risks[0], id: "Z" });
  if (repeat) next.risks[0].local = local;
  calls.length = 0;
  ingest(s, next, next.asOf);
  const result = (await processDue(s, next.asOf, host))!;
  expect(result.evidence.single).toBeUndefined();
  expect(result.evidence.checks.flatMap(c => c.cases)).toMatchObject(
    repeat ? [{ origin: "ledger", conflict: true, overturns: false }] : []);
  expect(calls.some(c => c.stage === "decision")).toBe(true);
  for (const { prompt } of calls) {
    const { data } = JSON.parse(prompt.split("\n").at(-1)!);
    expect(prompt).not.toMatch(/OLD_COUNT|"affected":(?:85|2)\b/);
    expect(data.priorPlanScenarios).toBeUndefined();
    if (data.previousReview) expect(data.previousReview.comparisons).toEqual([]);
  }
  expect(prior.evidence.single?.[0]?.ids).toEqual(["M"]);
});

it("preserves measured local scenarios despite disputed owner precedents from a separate source", async () => {
  const { s, host, calls } = fixture();
  const sample = { asOf: first, days: 30 as const, trials: 100, signal: "Cold room", source: "Memo" };
  s.config.twin = { growth: "Grow", risk: "Low", lessons: [],
    precedents: [{ ...sample, affected: 4 }, { ...sample, affected: 90 }] };
  for (const i of [0, 1]) {
    const b = statement(i);
    b.risks[0].local = { asOf: first, days: 30, trials: 100, source: "Dock log", condition: "confirmed", affected: 55 };
    ingest(s, b, b.asOf);
    calls.length = 0;
    await processDue(s, b.asOf, host);
  }
  const chair = calls.find(c => c.stage === "decision")!;
  const { data } = JSON.parse(chair.prompt.split("\n").at(-1)!);
  expect(data.priorPlanScenarios).toMatchObject([{ days: 30, ids: ["M"] }]);
  expect(data.previousReview.comparisons).toMatchObject([{ days: 30, id: "M", affected: 55 }]);
  expect(data.previousReview.basis).toBeUndefined();
});

it("challenges a questionable authorization inside the existing review and accepts a deferral", async () => {
  const { s, host, calls } = fixture();
  const b = statement();
  b.context = "Two approvals are copies of one counterparty memo. No independent confirmation.";
  const dispatch = host.dispatch();
  host.dispatch = () => ({ ...dispatch, async ask(person, stage, prompt) {
    const raw = await dispatch.ask(person, stage, prompt);
    return stage === "decision" ? JSON.stringify({ pick: null, basis: "One source only.",
      next: "Owner verifies through the existing contact.", reverse: "Written approval from the authorized signer." }) : raw;
  } });
  ingest(s, b, first);
  const result = (await processDue(s, first, host))!;
  for (const call of calls.filter(c => ["operations", "answer", "critique", "decision"].includes(c.stage))) {
    expect(call.prompt).toContain("Eligibility tests feasibility, not permission");
    expect(call.prompt).toContain("Blocked margin is conditional");
    const packet = JSON.parse(call.prompt.split("\n").at(-1)!);
    expect(packet.data.potentialVsIdle).toEqual(result.analysis.costsOfInaction);
    expect(packet.data).not.toHaveProperty("costOfInaction");
    expect(call.prompt).toContain(b.context);
  }
  expect(calls.filter(c => c.stage === "decision")).toHaveLength(1);
  expect(result.decision.pick).toBeNull();
  expect(result.change).toBeUndefined();
  expect(result.delay).toBeUndefined();
});

it.each([undefined, false, true, "cleared"])("distinguishes evidence holds from deliberate idle choices (idle=%s)", async idle => {
  const { s, host, calls } = fixture();
  const b = statement();
  b.context = "An approved servicing purpose does not establish permission for the proposed reuse.";
  b.risks = [];
  const dispatch = host.dispatch();
  const pick = opportunities(b, s.config.warning).options.findIndex(p => !p.jobs.length && !p.cover);
  expect(pick).toBeGreaterThan(0);
  host.dispatch = () => ({ ...dispatch, async ask(person, stage, prompt) {
    const raw = await dispatch.ask(person, stage, prompt);
    return stage === "decision" ? JSON.stringify({ pick, idle, basis: "Décision interne",
      next: "Vérifier les pièces", reverse: "Autorisation écrite" }) : raw;
  } });
  ingest(s, b, first);
  const result = (await processDue(s, first, host))!;
  expect(calls.filter(c => c.stage === "decision")).toHaveLength(1);
  const voluntary = idle === "cleared";
  expect(result.decision.pick).toBe(voluntary ? pick : null);
  expect(s.state).toBe(voluntary ? "waiting" : "paused");
  expect(result.decision).not.toHaveProperty("idle");
  const due = s.due;
  if (!voluntary) {
    expect(result.change).toBeUndefined();
    expect(result.rejectedAll).toBe(false);
    expect(await processDue(s, first + 1, host)).toBeUndefined();
    expect(calls.filter(c => c.stage === "decision")).toHaveLength(1);
    s.state = "waiting";
    ingest(s, { ...b, asOf: first + 60000, source: "New authority evidence" }, first + 60000);
    expect(s.followUp).toBe(true);
    expect(s.due).toBe(due);
  }
});

it.each(["protection", "order", "bookkeeping"])("handles a single empty option for %s", async kind => {
  const { s, host } = fixture();
  const b = statement();
  b.offers = kind === "order" ? b.offers.filter(o => !o.eligible) : [];
  if (kind === "protection") b.risks[0]!.cost = 41;
  else b.risks = [];
  expect(opportunities(b, s.config.warning).options).toHaveLength(1);
  const dispatch = host.dispatch();
  host.dispatch = () => ({ ...dispatch, async ask(person, stage, prompt) {
    if (stage === "decision") return JSON.stringify({ pick: 0, basis: "No order",
      next: "Review revised evidence", reverse: "Verified" });
    return dispatch.ask(person, stage, prompt);
  } });
  ingest(s, b, first);
  const result = (await processDue(s, first, host))!;
  expect(result.decision.pick).toBe(kind === "bookkeeping" ? 0 : null);
  expect(s.state).toBe(kind === "bookkeeping" ? "waiting" : "paused");
});

it("shows the best affordable switch as well as the safer cash buffer", () => {
  const rows = [
    { pick: 0, cash: 70, delayedCash: -20, expected: [90, 90, 90] },
    { pick: 1, cash: 10, delayedCash: 10, expected: [70, 70, 70] },
    { pick: 2, cash: 70, delayedCash: 70, expected: [0, 0, 0] },
  ];
  expect(fundingDelay(rows[0]!, rows, [], 10, 10)?.switches).toEqual([
    { pick: 1, days: [30, 90, 365], spareCash: 0, netDelta: -20 },
    { pick: 2, days: [30, 90, 365], spareCash: 60, netDelta: -90, opportunity: { pick: 1, cost: 70 } },
  ]);
  rows[1]!.delayedCash = 25;
  expect(fundingDelay(rows[0]!, rows, [], 10, 10)?.switches).toHaveLength(1);
});

it("retains a more profitable funded alternative even when the selected plan still meets the floor", () => {
  const plans = [
    { pick: 0, cash: 50, delayedCash: 10, expected: [40, 40, 40] },
    { pick: 1, cash: 20, delayedCash: 20, expected: [60, 60, 40] },
    { pick: 2, cash: 50, delayedCash: 50, expected: [0, 0, 0] },
  ];
  expect(fundingDelay(plans[0]!, plans, [], 10, 10)?.switches).toEqual([
    { pick: 1, days: [30, 90], spareCash: 10, netDelta: 20 },
    { pick: 2, days: [30, 90], spareCash: 40, netDelta: -40, opportunity: { pick: 1, cost: 60 } },
    { pick: 1, days: [365], spareCash: 10, netDelta: 0 },
    { pick: 2, days: [365], spareCash: 40, netDelta: -40, opportunity: { pick: 1, cost: 40 } },
  ]);
});

it("compares the same cash floor but separates horizons when the forgone plan changes", () => {
  const plans = [
    { pick: 0, cash: 70, delayedCash: 9, expected: [100, 100, 100] },
    { pick: 1, cash: 10, delayedCash: 10, expected: [15, 11, 8] },
    { pick: 2, cash: 12, delayedCash: 12, expected: [12, 15, 9] },
    { pick: 3, cash: 60, delayedCash: 60, expected: [10, 10, 10] },
  ];
  const switches = fundingDelay(plans[0]!, plans, [], 10, 10)!.switches.filter(v => v.pick === 3);
  expect(switches.map(v => [v.days, v.netDelta, v.opportunity])).toEqual([
    [[30], -90, { pick: 1, cost: 5 }], [[90], -90, { pick: 2, cost: 5 }], [[365], -90, undefined],
  ]);
});

it.each([false, true])("keeps inherited owner conditions out of confirmation history (reverse=%s)", async reverse => {
  const { s, host, calls } = fixture();
  const earlier = { asOf: first, days: 30 as const, trials: 100, affected: 65, source: "Dock A" };
  s.config.twin = { growth: "Grow", risk: "Low", lessons: [], precedents: [{ ...earlier, source: reverse ? "Dock B" : "Dock A", signal: "Cold room" }] };
  for (const i of [0, 1]) {
    const b = unrestrictedStatement(i);
    b.risks[0].local = i ? { ...earlier, source: "Dock B", condition: "uncertain" } : { ...earlier, condition: "confirmed" };
    calls.length = 0;
    ingest(s, b, b.asOf);
    await processDue(s, b.asOf, host);
  }
  const { data } = JSON.parse(calls.find(c => c.stage === "decision")!.prompt.split("\n").at(-1)!);
  expect(data.priorPlanScenarios).toMatchObject([{ days: 30, ids: ["M"] }]);
  expect(data.previousReview.comparisons).toMatchObject([{ id: "M", affected: 65, condition: "confirmed" }]);
  expect(data.previousReview.basis).toBe("Prioritize 70 cash");
});

it("rechecks disputed observations under different IDs in older saved reviews", async () => {
  const { s, host, calls } = fixture();
  const b = statement();
  b.risks[0].local = { asOf: first, days: 30, trials: 100, source: "Dock", condition: "confirmed", affected: 90 };
  ingest(s, b, first);
  const prior = (await processDue(s, first, host))!;
  const row = prior.evidence.checks.find(c => c.cases.length)!;
  prior.evidence.checks.push({ ...row, id: "OLD", cases: [{ ...row.cases[0]!, affected: 1 }] });
  const saved = structuredClone(prior);
  calls.length = 0;
  const next = statement(1);
  ingest(s, next, next.asOf);
  await processDue(s, next.asOf, host);
  const { data } = JSON.parse(calls.find(c => c.stage === "decision")!.prompt.split("\n").at(-1)!);
  expect(data.previousReview).toEqual({ incomplete: true, comparisons: [] });
  expect(data.previousReview.basis).toBeUndefined();
  expect(data.previousReview.comparisons ?? []).toEqual([]);
  expect(data.priorPlanScenarios ?? []).toEqual([]);
  expect(prior).toEqual(saved);
});

it("requires a separate, current choice before metering a legacy or corrected statement", async () => {
  const { s, host, calls } = fixture();
  const b = statement();
  const scope = { source: b.source, asOf: b.asOf, offers: ["C"], covers: [] };
  for (const invalid of [undefined, {}, { ...scope, source: "Other" }, { ...scope, asOf: first - 1 },
    { ...scope, offers: [] }, { ...scope, offers: ["C", "C"] }, { ...scope, offers: ["B"] },
    { ...scope, covers: ["A"] }, { ...scope, offers: ["M"] }]) {
    expect(() => ingestStatement(s, b, first, false, invalid)).toThrow();
  }
  expect(() => ingestStatement(s, { ...b, reviewScope: scope }, first)).toThrow();
  expect(s.latest).toBeUndefined();
  s.latest = b;
  await processDue(s, first, host);
  expect(s).toMatchObject({ state: "blocked", failure: "approval", due: first });
  expect(calls).toHaveLength(0);
  ingestStatement(s, b, first, false, scope);
  expect(s.state).toBe("paused");
  s.state = "waiting";
  const result = await processDue(s, first, host);
  expect(result?.analysis.options.map(o => o.jobs)).toEqual([["C"], []]);
  expect(result?.analysis.options.every(o => !o.cover)).toBe(true);
  expect(result?.analysis.baseline).toEqual([1, 3, 20]);
  expect(calls.some(c => c.prompt.includes('"revenue":70'))).toBe(false);
  expect(calls.some(c => c.prompt.includes('"reviewScope"'))).toBe(false);
  s.state = "paused";
  const corrected = { ...b, source: "Revision", asOf: first + 1 };
  expect(() => ingestStatement(s, corrected, first + 1, true, scope)).toThrow();
  expect(s.latest).toBeUndefined();
});

it("keeps excluded losses in every scenario without proposing excluded protections or same-code orders", () => {
  const b = statement();
  b.offers[0]!.id = "G";
  b.risks = [80, 67].map((n, i) => ({
    ...b.risks[0]!, id: i ? "G" : "F", signal: "Event " + i, cost: i ? 5 : 10,
    exposure: [100, 100, 100], avoidedBps: 10000, probabilityBps: [n * 100, n * 100, n * 100],
    local: { days: 30, asOf: first, source: "Study " + i, trials: 100, affected: n, condition: "confirmed" },
  }));
  for (const covers of [["G"], [], ["F", "G"]]) {
    const { s } = fixture();
    ingestStatement(s, b, first, false, { source: b.source, asOf: first, offers: ["C"], covers });
    const current = pendingReview(s.latest!)!;
    const { analysis, ranked } = reviewOpportunities(current, 2, "G", "Use F and G");
    expect(ranked.every(p => !p.jobs.includes("G") && (!p.cover || covers.includes(p.cover)))).toBe(true);
    expect(analysis.baseline).toEqual([147, 147, 147]);
    const before = covers.includes("F") ? -77 : covers.length ? -85 : -147;
    const evidence = evidenceReview(current, analysis);
    expect(evidence.combined[0]).toMatchObject({ noAction: -147, withoutOrders: { cover: covers[0] ?? null, expected: before } });
    expect(evidence.checks[0]!.cases[0]!.withoutOrders.expected).toBe(before);
    expect(ranked[0]!.expected[0]).toBe(before + 10);
  }
});

it("publishes only cleared references when plausible prose recommends a withdrawn intervention", async () => {
  const { s, host, calls } = fixture();
  const unrestricted = unrestrictedStatement();
  ingest(s, unrestricted, first);
  const earlier = (await processDue(s, first, host))!;
  earlier.decision.pick = earlier.analysis.options.findIndex(p => p.cover === "M");
  earlier.decision.next = "PAST_RECOMMENDATION";
  const draft = host.dispatch();
  const prohibited = "Use control M alongside C";
  host.dispatch = () => ({ ...draft, priorAdvice: { at: "yesterday", proposal: ["PAST_RECOMMENDATION"] },
    async ask(person, stage, prompt) {
      const answer = JSON.parse(await draft.ask(person, stage, prompt));
      if (stage === "decision") return JSON.stringify({ pick: 0, basis: prohibited, next: prohibited, reverse: prohibited });
      if (stage === "operations") answer.constraint = prohibited;
      if (stage === "finance") answer.warning = prohibited;
      if (stage === "answer" || stage === "critique") answer.reason = prohibited;
      return JSON.stringify(answer);
    } });
  calls.length = 0;
  const b = statement(1);
  ingestStatement(s, b, b.asOf, false, { source: b.source, asOf: b.asOf, offers: ["C"], covers: [] });
  const result = (await processDue(s, b.asOf, host))!;
  expect(result.structured).toBe(true);
  expect(result.analysis.options[result.decision.pick!]).toMatchObject({ jobs: ["C"], cover: null });
  expect(JSON.stringify(result)).not.toContain(prohibited);
  expect(calls.every(c => !c.prompt.includes("PAST_RECOMMENDATION"))).toBe(true);
  expect(calls.every(c => !JSON.parse(c.prompt.split("\n").at(-1)!).context.last?.plan)).toBe(true);
  expect(earlier.decision.next).toBe("PAST_RECOMMENDATION");
});

it.each([
  [null, "malformed"],
  [9_000_000_000_000, "malformed"],
  [first + 1, "expired"],
  [first + 45 * DAY, "expired"],
] as const)("blocks a restored follow-up with date %s before the regular close without invoking a model", async (asOf, failure) => {
  const { s, host, calls } = fixture();
  ingest(s, statement(), first);
  s.followUp = true;
  s.due = first + 30 * DAY;
  s.latest!.asOf = asOf as number;
  expect(nextReviewAt(s, first)).toBe(first);
  await processDue(s, first, host);
  expect(s).toMatchObject({ state: "blocked", failure, due: first + 30 * DAY });
  expect(calls).toHaveLength(0);
});

it.each(["missing", "null", "option", "row", "scope"])("isolates a damaged %s table across later reviews", async damage => {
  const { s, host, calls } = fixture();
  const b = unrestrictedStatement();
  ingest(s, b, first);
  const earlier = (await processDue(s, first, host))!;
  earlier.decision.next = "UNVERIFIED_ORDER";
  if (damage === "scope") Object.assign(earlier.reviewRows!, { covers: null });
  else {
    delete earlier.reviewRows;
    if (damage === "option") Object.assign(earlier.analysis, { options: [null] });
    else Object.assign(earlier.analysis, { risks: damage === "missing" ? undefined : damage === "null" ? null : [null] });
  }
  for (const i of [1, 2]) {
    calls.length = 0;
    const next = unrestrictedStatement(i);
    ingest(s, next, next.asOf);
    expect((await processDue(s, next.asOf, host))?.structured).toBe(true);
    expect(calls.some(c => c.prompt.includes("UNVERIFIED_ORDER"))).toBe(false);
  }
});

it.each(["legacy", "incomplete"])("limits prose with an unknown %s order inventory even after an omitted order leaves", async kind => {
  const { s, host, calls } = fixture();
  const b = statement();
  ingest(s, b, first);
  const earlier = (await processDue(s, first, host))!;
  expect(earlier.reviewRows?.offers).toContain("B");
  expect(earlier.analysis.options.every(p => !p.jobs.includes("B"))).toBe(true);
  delete earlier.reviewRows;
  if (kind === "legacy") {
    delete earlier.structured;
    for (const row of earlier.evidence.options) Reflect.deleteProperty(row, "plan");
    earlier.analysis.options.reverse();
    earlier.assignment.instructions = "RETIRED_DUTY_B";
    earlier.decision.next = "RETIRED_ORDER_B";
  }
  const d = host.dispatch();
  host.dispatch = () => ({ ...d, priorAdvice: { at: "yesterday", proposal: ["RETIRED_ADVICE_B"] } });
  for (const period of [1, 2]) {
    calls.length = 0;
    const next = unrestrictedStatement(period);
    ingest(s, next, next.asOf);
    const report = (await processDue(s, next.asOf, host))!;
    expect(report.structured).toBe(true);
    expect(report.decision.next).toBe("");
    expect(calls.every(c => !c.prompt.includes("RETIRED_"))).toBe(true);
    expect(calls.some(c => c.stage === "assign")).toBe(false);
    const packet = JSON.parse(calls.find(c => c.stage === "decision")!.prompt.split("\n").at(-1)!);
    expect(packet.context.last.cashAboveFloor).toBe(earlier.headroom);
    if (kind === "legacy" && period === 1) {
      expect(packet.context.last.plan).toBeNull();
      expect(packet.data.priorPlanScenarios).toBeUndefined();
    }
    expect(report.reviewRows?.offers).toEqual(["A", "C"]);
  }
});

it.each(["delete", "swap"])("withholds a shifted plan instead of assigning another plan’s cash to it (%s)", async change => {
  const { s, host, calls } = fixture();
  ingest(s, unrestrictedStatement(), first);
  const earlier = (await processDue(s, first, host))!;
  expect(earlier.analysis.options.length).toBeGreaterThan(1);
  earlier.decision.pick = 0;
  const options = earlier.analysis.options;
  if (change === "delete") options.shift();
  else [options[0], options[1]] = [options[1]!, options[0]!];
  calls.length = 0;
  const next = unrestrictedStatement(1);
  ingest(s, next, next.asOf);
  const report = (await processDue(s, next.asOf, host))!;
  expect(report.structured).toBe(true);
  const packet = JSON.parse(calls.find(c => c.stage === "decision")!.prompt.split("\n").at(-1)!);
  expect(packet.data.previousReview).toEqual({ incomplete: true, comparisons: [] });
  expect(packet.context.last).toBeUndefined();
});

it.each([false, true])("remembers an unaffordable control in a legacy report (lost risk rows %s)", async truncated => {
  const { s, host } = fixture();
  const b = unrestrictedStatement();
  b.risks[0]!.cost = 500;
  ingest(s, b, first);
  const earlier = (await processDue(s, first, host))!;
  delete earlier.reviewRows;
  expect(earlier.analysis.options.every(p => !p.cover)).toBe(true);
  expect(earlier.evidence.checks.length).toBeGreaterThan(0);
  if (truncated) earlier.analysis.risks = [];
  const next = unrestrictedStatement(1);
  next.risks = [];
  ingest(s, next, next.asOf);
  expect((await processDue(s, next.asOf, host))?.structured).toBe(true);
});

it.each(["unit", "source", "time"])("rechecks the schedule's %s after restoring an otherwise valid statement", async field => {
  const { s, host, calls } = fixture();
  const b = statement();
  ingest(s, b, first);
  if (field === "unit") s.latest!.unit = "USD";
  else s.observations.push({
    source: field === "source" ? b.source : "Separate close",
    asOf: field === "time" ? first : first - 10,
    headroom: 20, forecasts: [],
  });
  await processDue(s, first, host);
  expect(s).toMatchObject({ state: "blocked", failure: "malformed", due: first, results: [] });
  expect(calls).toHaveLength(0);
  expect(host.save).toHaveBeenCalledOnce();
});

it("keeps a withdrawn choice out of later cycles until a new clearance restores it", async () => {
  const { s, host, calls } = fixture();
  const d = host.dispatch();
  host.dispatch = () => ({ ...d, priorAdvice: { at: "yesterday", proposal: ["Old order A"] },
    async ask(who, stage, prompt) {
      const raw = await d.ask(who, stage, prompt);
      return stage === "decision" ? JSON.stringify({ pick: 0, basis: "Use A", next: "Use A", reverse: "Use A" }) : raw;
    } });
  for (let i = 0; i < 4; i++) {
    const b = unrestrictedStatement(i);
    const withdrawn = i === 1 || i === 2;
    if (withdrawn) b.offers = b.offers.filter(o => o.id !== "A");
    calls.length = 0;
    ingest(s, b, b.asOf);
    const report = (await processDue(s, b.asOf, host))!;
    expect(!!report.structured).toBe(withdrawn);
    expect(report.assignment.instructions.length).toBeGreaterThan(0);
    expect(report.decision.next).toBe(withdrawn ? "" : "Use A");
    expect(calls.some(c => c.prompt.includes("Old order A"))).toBe(!withdrawn);
    expect(calls.some(c => c.stage === "assign")).toBe(i === 0 || i === 3);
  }
});
