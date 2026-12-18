import type { RoutineScriptJson } from "../shared/routines.ts";
import type { CoordinateBotsCall, Coordinator, HandoffView } from "./coordinator.ts";

export type StaffingLimit = { until: number; eligible: string[] };

const fields = (x: RoutineScriptJson | undefined) => x && typeof x === "object" && !Array.isArray(x) ? x : undefined;
const botId = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(x);
const stopped = (): StaffingLimit => ({ until: 0, eligible: [] });

type Watch = { enabled: boolean; botId?: string; script?: { args?: RoutineScriptJson } };
function reviewInterval(a: NonNullable<ReturnType<typeof fields>>) {
  if (typeof a.reviewDays !== "number" || !Number.isInteger(a.reviewDays) || a.reviewDays < 1 || a.reviewDays > 90 ||
      typeof a.firstReviewAt !== "number" || !Number.isSafeInteger(a.firstReviewAt) || a.firstReviewAt <= 0 ||
      typeof a.endsAt !== "number" || !Number.isSafeInteger(a.endsAt) || a.endsAt <= a.firstReviewAt ||
      a.endsAt > 8640000000000000) return;
  return { period: a.reviewDays * 86400000, first: a.firstReviewAt, end: a.endsAt };
}

export function checkStaffingWatch(input: Watch, saved: readonly (Watch & { id: string })[], currentId?: string) {
  const a = fields(input.script?.args);
  if (!input.enabled || (a?.kenStaffing !== "manage" && a?.kenStaffing !== "review")) return;
  if (!reviewInterval(a)) throw Object.assign(new Error("Ask the owner for a review interval, first close and expiry."), { status: 400 });
  if (!botId(a.company) || !botId(a.job)) return;
  if (saved.some(other => {
    const b = fields(other.script?.args);
    return other.enabled && other.id !== currentId && input.botId === other.botId &&
      (b?.kenStaffing === "review" || b?.kenStaffing === "manage") && b.company === a.company && b.job === a.job;
  })) throw Object.assign(new Error("This job already has a team review. Update its schedule instead."), { status: 409 });
}

export function loadStaffing(value: StaffingLimit): StaffingLimit {
  if (!Number.isSafeInteger(value?.until) || !Array.isArray(value?.eligible) ||
      value.eligible.length > 12 || !value.eligible.every(botId)) return stopped();
  return { until: value.until, eligible: [...value.eligible] };
}

// Script data can only narrow this run's choices. It cannot grant access to a bot.
export function staffingLimit(args: RoutineScriptJson | undefined, state: RoutineScriptJson | undefined, at: number) {
  const a = fields(args), s = fields(state);
  if (a?.kenStaffing !== "manage" && a?.kenStaffing !== "review") return;
  const window = reviewInterval(a);
  if (a.kenStaffing === "review" || !window || window.first > at || !s || s.hold || !Array.isArray(a.team) || a.team.length > 12 ||
      typeof s.until !== "number" || !Number.isSafeInteger(s.until) || s.until <= at ||
      s.until > Math.min(window.end, at + window.period - (at - window.first) % window.period) ||
      !Array.isArray(s.eligible) || !s.eligible.every(botId) ||
      !Array.isArray(s.benched) || !s.benched.every(botId) ||
      !Array.isArray(s.needsProof) || !s.needsProof.every(botId)) return stopped();
  const excluded = new Set([...s.benched, ...s.needsProof]);
  const roster = new Set(a.team.map(member => fields(member)?.bot).filter(botId));
  return { until: s.until, eligible: s.eligible.filter(bot => roster.has(bot) && !excluded.has(bot)) };
}

type Delivery = { status: number; body: Record<string, unknown> };
export function staffHandoff(run: { staffing?: StaffingLimit } | null, call: CoordinateBotsCall, send: () => Promise<Delivery>, now = Date.now()): Promise<Delivery> {
  const limit = run?.staffing;
  if (limit && !call.ownThread && (now >= limit.until || call.botIds.some(id => !limit.eligible.includes(id)))) {
    return Promise.resolve({ status: 409, body: { error: "This review does not allow that assignment. No work sent. Check the roster, evidence and next review with the owner." } });
  }
  return send();
}

type Receipt = Pick<HandoffView, "botId" | "mode" | "status" | "outcome" | "statusOnly" | "createdAt" | "groupId">;
export function summarizeWork(rows: Receipt[], target: string, since: number, now: number) {
  const tally = { completed: 0, stalled: 0, blocked: 0, pending: 0, unconfirmed: 0 };
  for (const r of rows) {
    if (r.botId !== target || r.mode !== "work" || r.groupId || r.createdAt < since || r.createdAt > now ||
        r.outcome === "duplicate") continue;
    if (r.status === "completed" && r.outcome === "done" && !r.statusOnly) tally.completed++;
    else if (r.outcome === "stalled") tally.stalled++;
    else if (r.outcome && ["denied", "provider_error", "budget", "expired", "refused", "interrupted", "needs_input"].includes(r.outcome)) tally.blocked++;
    else if (["waiting", "queued", "running", "resume"].includes(r.status)) tally.pending++;
    else tally.unconfirmed++;
  }
  return Object.values(tally).some(Boolean) ? { ...tally, since, scope: "Direct work in this conversation only. Completion does not establish quality, cause or revenue." } : undefined;
}

export function staffReceipts(source: Pick<Coordinator, "inThread" | "children">, thread: string, sender: string, target: string, now = Date.now()) {
  const since = now - 14 * 86400000;
  const roots = source.inThread(thread, { since }).filter(r => !r.parentId && !r.groupId && r.threadId === thread && r.botId === sender);
  const sample = roots.slice(-64);
  const result = summarizeWork(sample.flatMap(row => source.children(row.id)), target, since, now);
  return result && { ...result, truncated: sample.length !== roots.length };
}
