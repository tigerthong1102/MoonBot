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
  asOf: number; source: string; headroom: number;
  decision: { pick: number | null; basis: string; next: string; reverse: string };
  analysis: {
    options: { jobs: string[]; cover: string | null; expected: number[] }[];
    costsOfInaction: number[];
    risks: { id: string; signal: string; source: string; exposure?: number[]; avoidedBps?: number; loss: number[]; probabilityBps: number[] }[];
  };
  evidence: {
    combined?: (Inaction & { ids: string[]; days: number; byPick: number[] })[];
    options?: { pick: number; spareCash: number; fundingGap?: number }[];
    checks: {
      id: string; days: number; protect: number | null; alternative: number;
      cases: (Observation & Inaction & { conflict?: boolean; asOf?: number; origin: string; net: number | null })[];
    }[];
  };
  accounts: { warning: string };
  operations: { constraint: string };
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
    superseded?: boolean; retryConsent?: boolean;
    statementOpensAt?: number;
    invalidDecision?: boolean;
    pendingStatement?: { source: string; asOf: number };
    ratings: { id: string; scores: { samples: number; score: number | null }[] }[];
  };
};
