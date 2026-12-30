import { RunBudgetReached } from "./cap-tokens.ts";
import { books, DAY, reconcile, type Books, type Review, type Adviser } from "./ken-economics.ts";
import { mandate, reviewPeriod, UnverifiedDecision, type Dispatch, type Mandate, type Result } from "./ken-review.ts";

export type Schedule = {
  groupId: string;
  threadId: string;
  config: Mandate;
  people: Adviser[];
  revision: number;
  reassign?: boolean;
  due: number;
  state: "waiting" | "running" | "paused" | "blocked";
  failure?: string;
  invalidDecision?: boolean;
  latest?: Books;
  followUp?: boolean;
  observations: Review[];
  results: Result[];
};

export function startSchedule(groupId: string, threadId: string, config: unknown, people: Adviser[]): Schedule {
  const m = mandate.parse(config);
  const chosen = [m.chair, ...m.staff, ...m.advisers].map(id => {
    const person = people.find(p => p.id === id);
    if (!person || !person.instance || !person.model) throw new Error("Unavailable member");
    return person;
  });
  if (m.advisers.length && new Set([chosen[0]!, ...chosen.slice(1 + m.staff.length)].map(p =>
    p.model.split("/").pop()?.toLowerCase())).size <= m.seats) throw new Error("Insufficient distinct models");
  return { groupId, threadId, config: m, people: chosen, revision: 1, due: m.first, state: "waiting", observations: [], results: [] };
}

export function records(s: Schedule): Review[] {
  return [...s.observations, ...s.results].sort((a, b) => a.asOf - b.asOf);
}

// A separate reconciled close can grade forecasts even when no decision is due.
export function recordClose(s: Schedule, input: unknown, now: number) {
  if (s.state === "running" || s.latest || !s.results.length) throw new Error("Decision pending");
  const b = books.parse(input);
  if (b.offers.length || b.risks.length) throw new Error("Invalid close");
  const { headroom, variance } = reconcile(b);
  const prior = records(s);
  if (b.asOf > now || now - b.asOf > DAY || b.asOf <= prior.at(-1)!.asOf || variance || b.restricted > b.statement ||
      b.unit !== s.config.unit || prior.some(r => r.source === b.source)) throw new Error("Invalid close");
  s.observations.push({ asOf: b.asOf, source: b.source, headroom, forecasts: [] });
  s.revision++;
}

function statementFailure(b: Books, now: number) {
  if (b.asOf > now || now - b.asOf > DAY) return "expired";
  const { variance, headroom } = reconcile(b);
  if (variance || b.restricted > b.statement) return "reconcile";
  if (headroom < 0) return "liquidity";
}

export function nextReviewAt(s: Schedule) {
  return s.followUp && s.latest ? Math.min(s.due, s.latest.asOf) : s.due;
}

export function needsRetryConsent(s: Schedule) {
  const correction = s.followUp && s.results.at(-1)?.decision.pick != null;
  return !!s.latest && (correction || s.failure === "budget" || s.failure === "interrupted" || s.failure === "review");
}

export function statementWindow(s: Schedule, now: number, correction = false) {
  const deferred = s.results.at(-1)?.decision.pick === null;
  const followUp = now < s.due && !s.reassign && (deferred || correction || !!(s.followUp && s.latest));
  return { followUp, earliest: (followUp ? now : s.due) - DAY };
}

export function ingest(s: Schedule, input: unknown, now: number, correction = false) {
  if (s.state === "running") throw new Error("Review running");
  const b = books.parse(input);
  const lastPick = s.results.at(-1)?.decision.pick;
  if (correction && (s.state !== "paused" || s.reassign || lastPick == null || s.latest || now >= s.due))
    throw new Error("Pause a completed review before correcting it");
  const { followUp, earliest } = statementWindow(s, now, correction);
  const prior = records(s);
  if (b.asOf > now || b.asOf < earliest || b.asOf <= (prior.at(-1)?.asOf ?? 0) ||
      b.unit !== s.config.unit || prior.some(r => r.source === b.source)) throw new Error("Stale or duplicate statement");
  if (s.latest && s.state === "waiting") throw new Error("Statement pending");
  if (needsRetryConsent(s)) {
    if (statementFailure(b, now)) throw new Error("Correct the statement before retrying");
    if (s.failure === "expired" || s.failure === "reconcile" || s.failure === "liquidity") {
      s.failure = undefined;
      s.state = "paused";
    }
  } else if (s.state === "blocked") {
    s.failure = statementFailure(b, now);
    if (!s.failure) s.state = "paused";
  }
  s.latest = b;
  s.followUp = followUp;
  s.revision++;
}

export interface ScheduleHost {
  save(): void;
  dispatch(): Dispatch;
  publish?(result: Result): void;
}
export async function processDue(s: Schedule, now: number, host: ScheduleHost) {
  if (s.state !== "waiting" || now < nextReviewAt(s) || !s.latest) return;
  const b = s.latest;
  const block = (message: string, invalidDecision = false) => {
    s.state = "blocked";
    s.failure = message;
    s.invalidDecision = invalidDecision || undefined;
    s.revision++;
    host.save();
  };
  const problem = statementFailure(b, now);
  if (problem) return block(problem);
  s.state = "running";
  const revision = ++s.revision;
  try {
    host.save();
    const dispatch = host.dispatch();
    const check = () => {
      if (s.state !== "running" || s.revision !== revision) throw new Error("Approval changed");
      dispatch.check();
    };
    check();
    const result = await reviewPeriod(s.config, b, s.results, { ...dispatch, check, observations: s.observations, reassign: s.reassign });
    check();
    const before = { ...s, reassign: s.reassign };
    s.results = [...s.results, result];
    s.latest = undefined;
    s.followUp = false;
    s.reassign = false;
    const period = s.config.everyDays * DAY;
    if (!before.followUp && now >= s.due) s.due += (Math.floor((now - s.due) / period) + 1) * period;
    s.state = result.decision.pick === null ? "paused" : "waiting";
    s.failure = undefined;
    s.revision++;
    try { host.save(); }
    catch (error) { Object.assign(s, before); throw error; }
    host.publish?.(result);
    return result;
  } catch (error) {
    const capped = error instanceof RunBudgetReached ||
      (typeof error === "object" && error !== null && "code" in error && error.code === "spend_cap");
    if (s.state === "running" && s.revision === revision) block(capped ? "budget" : "review", error instanceof UnverifiedDecision);
    else if (s.state !== "paused") throw new Error("Could not publish review");
  }
}
