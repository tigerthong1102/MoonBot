import { books, DAY, reconcile, type Books, type Review, type Adviser } from "./ken-economics.ts";
import { mandate, reviewPeriod, type Dispatch, type Mandate, type Result } from "./ken-review.ts";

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
  latest?: Books;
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
  const { headroom, variance } = reconcile(b);
  const prior = records(s);
  if (b.asOf > now || now - b.asOf > DAY || b.asOf <= prior.at(-1)!.asOf || variance || b.restricted > b.statement ||
      b.unit !== s.config.unit || prior.some(r => r.source === b.source)) throw new Error("Invalid close");
  s.observations.push({ asOf: b.asOf, source: b.source, headroom, forecasts: [] });
  s.revision++;
}

export function ingest(s: Schedule, input: unknown, now: number) {
  if (s.state === "running") throw new Error("Review running");
  const b = books.parse(input);
  if (b.asOf > now || b.asOf < s.due - DAY || b.asOf <= (records(s).at(-1)?.asOf ?? 0) ||
      b.unit !== s.config.unit || records(s).some(r => r.source === b.source)) throw new Error("Stale or duplicate statement");
  if (s.latest && s.state === "waiting") throw new Error("Statement pending");
  s.latest = b;
  s.revision++;
}

export interface ScheduleHost {
  save(): void;
  dispatch(): Dispatch;
  publish?(result: Result): void;
}
export async function processDue(s: Schedule, now: number, host: ScheduleHost) {
  if (s.state !== "waiting" || now < s.due || !s.latest) return;
  const b = s.latest;
  const block = (message: string) => {
    s.state = "blocked";
    s.failure = message;
    s.revision++;
    host.save();
  };
  if (b.asOf > now || now - b.asOf > DAY) return block("expired");
  const { variance, headroom } = reconcile(b);
  if (variance || b.restricted > b.statement) return block("reconcile");
  if (headroom < 0) return block("liquidity");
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
    s.reassign = false;
    const period = s.config.everyDays * DAY;
    s.due += (Math.floor((now - s.due) / period) + 1) * period;
    s.state = result.decision.pick === null ? "paused" : "waiting";
    s.failure = undefined;
    s.revision++;
    try { host.save(); }
    catch (error) { Object.assign(s, before); throw error; }
    host.publish?.(result);
    return result;
  } catch {
    if (s.state === "running" && s.revision === revision) block("review");
    else if (s.state !== "paused") throw new Error("Could not publish review");
  }
}
