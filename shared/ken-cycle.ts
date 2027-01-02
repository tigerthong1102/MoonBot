export type ReviewScope = {
  source: string;
  asOf: number;
  offers: string[];
  covers: string[];
};

export function hasReviewTable(table: Report["analysis"], structured = false) {
  const series = (values: number[]) => Array.isArray(values) && values.length === 3 && values.every(Number.isFinite);
  return Array.isArray(table?.options) && table.options.length > 0 && series(table.costsOfInaction) &&
    table.options.every(p => Array.isArray(p?.jobs) && p.jobs.every(id => typeof id === "string") &&
      (p.cover === null || typeof p.cover === "string") && series(p.expected)) &&
    Array.isArray(table.risks) && table.risks.every(r => typeof r?.id === "string" &&
      typeof r.signal === "string" && typeof r.source === "string" &&
      (r.reviewExcluded === undefined || typeof r.reviewExcluded === "boolean") &&
      series(r.probabilityBps) && series(r.loss)) &&
    new Set(table.risks.map(r => r.id)).size === table.risks.length &&
    (!structured || table.options.every(p => p.cover === null ||
      table.risks.some(r => r.id === p.cover && !r.reviewExcluded)));
}

export function isAggregateHistory(r: Pick<Report, "structured" | "reviewRows" | "evidence">) {
  const rows = r.evidence?.options;
  return r.structured === undefined && r.reviewRows === undefined &&
    (rows === undefined || Array.isArray(rows) && rows.every(row => row?.plan === undefined));
}

export function hasReviewPicks(
  r: Pick<Report, "analysis" | "evidence" | "decision" | "operations" | "advice" | "delay" | "change">,
  full = false, legacyTotalsOnly = false,
) {
  const plans = r.analysis.options;
  const valid = (i: number | undefined) => typeof i === "number" && Number.isInteger(i) && i >= 0 && i < plans.length;
  const optional = (i: number | undefined) => !full && i === undefined || valid(i);
  const rows = r.evidence?.options;
  if (rows !== undefined || full || !legacyTotalsOnly || r.delay !== undefined) {
    if (!Array.isArray(rows) || rows.length !== plans.length || !rows.every((row, index) => {
      if (row?.pick !== index || !Number.isFinite(row.spareCash)) return false;
      if (row.plan === undefined) return legacyTotalsOnly;
      const plan = plans[index]!;
      return row.plan?.cover === plan.cover && Array.isArray(row.plan.jobs) &&
        row.plan.jobs.length === plan.jobs.length && row.plan.jobs.every((id, i) => id === plan.jobs[i]);
    })) return false;
  }
  const aligned = (rows?: { byPick: number[] }[]) => rows === undefined || Array.isArray(rows) &&
    rows.every(row => Array.isArray(row?.byPick) && row.byPick.length === plans.length && row.byPick.every(Number.isFinite));
  return (r.decision?.pick === null || valid(r.decision?.pick)) && optional(r.operations?.pick) &&
    Array.isArray(r.advice) && r.advice.every(v => v && optional(v.pick) &&
      (v.critique === undefined || optional(v.critique?.pick))) &&
    Array.isArray(r.evidence?.checks) && r.evidence.checks.every(c => valid(c?.alternative) &&
      (c.protect === null || valid(c.protect))) && aligned(r.evidence.combined) && aligned(r.evidence.single) &&
    (r.change === undefined || valid(r.change?.from) && valid(r.change?.to)) &&
    (r.delay === undefined || Array.isArray(r.delay?.switches) && r.delay.switches.every(s => valid(s?.pick) &&
      (s.opportunity === undefined || valid(s.opportunity?.pick))));
}

// Display and editing contract for Ken's internal operating review.
// Input validation and scoring run on the server.
export interface Adviser {
  id: string;
  model: string;
  instance: string;
  connection?: string;
  specialty: string;
}

type Observation = { signal: string; source: string; trials: number; affected: number };
export type Mandate = {
  goal: string; language: string; unit: string; warning: number;
  first: number; everyDays: number; chair: string; staff: string[]; advisers: string[]; seats: number;
  twin?: {
    growth: string; risk: string; lessons: string[]; sharedId?: string;
    precedents?: (Observation & { asOf: number; days: 30 | 90 | 365 })[];
  };
};

export type Inaction = { noAction?: number; withoutOrders?: { cover: string | null; expected: number } };
export type FundingSwitch = {
  days: number[]; pick: number; spareCash: number; netDelta: number; baselineDelta?: number; signals?: string[];
  opportunity?: { pick: number; cost: number };
};
type Report = {
  structured?: boolean;
  reviewRows?: { offers: string[]; covers: string[] };
  treasuryCheck?: boolean;
  verifyOpening?: boolean;
  asOf: number; source: string; headroom: number;
  decision: { pick: number | null; basis: string; next: string; reverse: string };
  analysis: {
    options: { jobs: string[]; cover: string | null; expected: number[] }[];
    costsOfInaction: number[];
    risks: { id: string; reviewExcluded?: boolean; signal: string; source: string; cost?: number; exposure?: number[]; avoidedBps?: number; loss: number[]; probabilityBps: number[] }[];
  };
  evidence: {
    combined?: (Inaction & { ids: string[]; days: number; byPick: number[] })[];
    single?: { byPick: number[] }[];
    options?: { pick: number; spareCash: number; fundingGap?: number; plan?: { jobs: string[]; cover: string | null } }[];
    checks: {
      id: string; days: number; protect: number | null; alternative: number;
      cases: (Observation & Inaction & { conflict?: boolean; asOf?: number; origin: string; net: number | null })[];
    }[];
  };
  accounts: { warning: string };
  operations: { pick?: number; constraint: string };
  forecasts: Pick<Adviser, "id" | "model">[];
  advice: { id: string; pick?: number; reason: string; critique?: { pick?: number; reason: string } }[];
  delay?: {
    spareCash: number; warning: number;
    switches: FundingSwitch[];
  };
  change?: { from: number; to: number; cashDelta: number; expectedDelta: number[] };
};

export type Snapshot = {
  seats: (Adviser & { name: string; chair: boolean })[];
  closed: boolean;
  shared?: string;
  excerpt?: string;
  schedule?: {
    key: string; revision: number; state: "waiting" | "running" | "paused" | "blocked"; due: number;
    config: Mandate; members: Adviser[]; last?: Report; count: number; pending: boolean; failure?: string;
    superseded?: boolean; retryConsent?: boolean; selectionRequired?: boolean;
    statementOpensAt?: number;
    invalidDecision?: boolean;
    pendingStatement?: { source: string; asOf: number };
    ratings: { id: string; scores: { samples: number; score: number | null }[] }[];
  };
};
