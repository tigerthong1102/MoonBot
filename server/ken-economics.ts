import type { Adviser, ReviewScope } from "../shared/ken-cycle.ts";
import { z } from "zod";
import { containsTwinCredential } from "../shared/ai-twin-sensitive.ts";
import { redactSecretsInText } from "./redact.ts";

export const DAY = 86_400_000;
export const horizons = [30, 90, 365] as const;
export const note = (max: number) => z.string().trim().min(1).max(max).refine(text =>
  !containsTwinCredential(text) && redactSecretsInText(text) === text &&
  !/[\p{Cc}\u202a-\u202e\u2066-\u2069]|<(?:attached-|pasted-text)|<!--omb-citation/iu.test(text));
const money = z.number().int().min(0).max(1_000_000_000_000);
const bps = z.number().int().min(0).max(10_000);
const code = z.string().regex(/^[A-Z][A-Z0-9_]{0,11}$/);
const timestamp = z.number().int().positive().max(8_000_000_000_000);
const dimensions = z.array(money).min(1).max(6);
const offer = z.strictObject({
  id: code, revenue: money, cost: money, advance: money, credit: money, requires: dimensions, eligible: z.boolean(),
  revenueAfterDays: z.number().int().nonnegative().max(36500).optional(),
}).refine(x => x.advance <= x.revenue && x.credit <= x.cost);
const localObservation = z.strictObject({
  source: note(120), asOf: timestamp, trials: z.number().int().min(1).max(1e6),
  affected: z.number().int().nonnegative(), days: z.union([z.literal(30), z.literal(90), z.literal(365)]),
  condition: z.enum(["confirmed", "uncertain"]),
}).refine(v => v.affected <= v.trials);
const risk = z.strictObject({
  local: localObservation.optional(),
  id: code, signal: note(140), cost: money, avoidedBps: bps,
  exposure: z.tuple([money, money, money]), probabilityBps: z.tuple([bps, bps, bps]), source: note(120),
}).refine(x => x.probabilityBps.every((p, i, all) => !i || p >= all[i - 1]!));
export const books = z.strictObject({
  asOf: timestamp, source: note(120), unit: note(32),
  opening: money, receipts: money, payments: money, statement: money, restricted: money, due: money,
  receivables: money, floor: money, capacity: dimensions, limit: z.number().int().min(1).max(3),
  offers: z.array(offer).max(12), risks: z.array(risk).max(5), context: note(800),
}).refine(x => x.offers.every(o => o.requires.length === x.capacity.length) &&
  x.risks.every(r => !r.local || (r.local.asOf <= x.asOf && x.asOf - r.local.asOf <= 365 * DAY)) &&
  [x.offers, x.risks].every(rows => new Set(rows.map(r => r.id)).size === rows.length));
// A statement describes opportunities. Only a separate owner action may clear them for review.
export type Books = z.infer<typeof books> & { reviewScope?: ReviewScope };
const selected = (max: number) => z.array(code).max(max).refine(ids => new Set(ids).size === ids.length);
export const reviewScope = z.strictObject({
  source: books.shape.source, asOf: timestamp, offers: selected(12), covers: selected(5),
});

export function clearedForReview(b: Books) {
  const actionable = b.offers.some(o => o.eligible) || b.risks.length > 0;
  if (b.reviewScope === undefined) return !actionable;
  const { data: scope } = reviewScope.safeParse(b.reviewScope);
  return !!scope && scope.source === b.source && scope.asOf === b.asOf &&
    (!actionable || scope.offers.length + scope.covers.length > 0) &&
    scope.offers.every(id => b.offers.some(o => o.id === id && o.eligible)) &&
    scope.covers.every(id => b.risks.some(r => r.id === id));
}

export function reviewOffers(b: Books) {
  const scope = b.reviewScope;
  return b.offers.filter(o => !scope || scope.offers.includes(o.id));
}

export type Plan = { jobs: string[]; cover: string | null; cash: number; margin: number; expected: number[] };
export function reconcile(b: Books) {
  const variance = b.statement - (b.opening + b.receipts - b.payments);
  const available = b.statement - b.restricted - b.due;
  return { variance, available, headroom: available - b.floor };
}

export function cashWithoutFunding(b: Books, plan: Plan) {
  const funding = plan.jobs.reduce((sum, id) => {
    const offer = b.offers.find(o => o.id === id)!;
    return sum + offer.advance + offer.credit;
  }, 0);
  return plan.cash - funding;
}

export function fundingGap(b: Books, plan: Plan) {
  return Math.max(0, b.floor - cashWithoutFunding(b, plan));
}

export function marginAt(b: Books, plan: Pick<Plan, "jobs" | "margin">, days: number) {
  return b.offers.reduce((margin, offer) => (offer.revenueAfterDays ?? 0) > days && plan.jobs.includes(offer.id)
    ? margin - offer.revenue : margin, plan.margin);
}

export function opportunities(b: Books, warning?: number, goal = "") {
  return reviewOpportunities(b, warning, goal).analysis;
}

function standaloneOrBestBundle(ranked: Plan[], job: string) {
  return ranked.find(p => !p.cover && p.jobs.length === 1 && p.jobs[0] === job)
    ?? ranked.find(p => p.jobs.includes(job));
}

// Owner-only hints must never displace the options visible to staff.
export function reviewOpportunities(b: Books, warning?: number, goal = "", ownerHints = "") {
  const { available, variance, headroom } = reconcile(b);
  if (variance || b.restricted > b.statement || headroom < 0) throw new Error("Reconciliation required");
  const risks = b.risks.map(r => {
    const loss = r.exposure.map((x, i) => x * (r.probabilityBps[i]! / 10000));
    const avoided = loss.map(x => x * (r.avoidedBps / 10000));
    const reviewExcluded = b.reviewScope && !b.reviewScope.covers.includes(r.id);
    return { ...r, reviewExcluded: reviewExcluded || undefined, loss, avoided, net: avoided.map(x => x - r.cost) };
  });
  const baseline = horizons.map((_, i) => risks.reduce((sum, r) => sum + r.loss[i]!, 0));
  const choices: Plan[] = [];
  const ordered = reviewOffers(b).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const timed = ordered.some(o => o.eligible && (o.revenueAfterDays ?? 0) > horizons[0]);
  const prepaid = ordered.some(o => o.eligible && (o.advance || o.credit));
  const funding = new Map<string[], number>();
  const interventions = [null, ...risks.filter(r => !r.reviewExcluded)];
  function enumerateFeasiblePlans(start: number, jobs: string[], left: number[], cash: number, margin: number, advances: number) {
    if (prepaid) funding.set(jobs, advances);
    const earned = horizons.map(days => timed ? marginAt(b, { jobs, margin }, days) : margin);
    for (const cover of interventions) {
      const free = cash - (cover?.cost ?? 0);
      if (free < b.floor) continue;
      choices.push({ jobs, cover: cover?.id ?? null, cash: free, margin,
        expected: baseline.map((loss, i) => Number((earned[i]! - loss + (cover?.net[i] ?? 0)).toFixed(6))) });
    }
    if (jobs.length === b.limit) return;
    for (let i = start; i < ordered.length; ++i) {
      const o = ordered[i]!;
      if (!o.eligible) continue;
      const remaining = left.map((n, k) => n - o.requires[k]!);
      if (remaining.some(n => n < 0)) continue;
      enumerateFeasiblePlans(i + 1, [...jobs, o.id], remaining, cash + o.advance - o.cost + o.credit,
        margin + o.revenue - o.cost, advances + o.advance + o.credit);
    }
  }
  enumerateFeasiblePlans(0, [], b.capacity, available, 0, 0);
  const ranked = choices.sort((a, b) => b.expected[2]! - a.expected[2]! || b.expected[1]! - a.expected[1]! ||
    b.expected[0]! - a.expected[0]! || b.cash - a.cash);
  const idle = ranked.find(p => p.jobs.length === 0 && !p.cover)!;
  // A short-term winner or a cash-preserving fallback can disappear from the annual top six.
  const cash = (plan: Plan) => plan.cash;
  const delayed = (plan: Plan) => plan.cash - funding.get(plan.jobs)!;
  const horizonWinners = (plans: Plan[], available = cash) => plans.length ? horizons.map((_, i) =>
    plans.reduce((x, y) => y.expected[i]! > x.expected[i]! ||
      (y.expected[i] === x.expected[i] && available(y) > available(x)) ? y : x)) : [];
  const best = horizonWinners(ranked);
  const reserve = ranked.reduce((x, y) => y.cash > x.cash ? y : x);
  const covers = interventions.map(r => r?.id ?? null);
  const shortlist = new Set([ranked[0]!, idle, ...best, reserve, ...covers
    .map(id => ranked.find(p => p.cover === id)).filter((x): x is Plan => !!x), ...ranked.slice(0, 6)]);
  for (const cover of covers) {
    const plans = ranked.filter(p => p.cover === cover);
    if (timed) for (const p of horizonWinners(plans)) shortlist.add(p);
    if (warning !== undefined) {
      for (const p of horizonWinners(plans.filter(p => p.cash - b.floor > warning))) shortlist.add(p);
    }
    if (!prepaid) continue;
    const funded = plans.filter(p => delayed(p) >= b.floor);
    for (const p of horizonWinners(funded, delayed)) shortlist.add(p);
    if (warning !== undefined) {
      for (const p of horizonWinners(funded.filter(p => delayed(p) - b.floor > warning), delayed)) shortlist.add(p);
    }
  }
  for (const offer of ordered) {
    const representative = standaloneOrBestBundle(ranked, offer.id);
    if (representative) shortlist.add(representative);
  }
  const references = (text: string) => text.match(/\b[A-Z][A-Z0-9_]{0,11}\b/gu) ?? [];
  function includeReferencedPlans(refs: string[], text: string, privateRefs?: Set<string>) {
    const jobs = refs.filter(id => ordered.some(o => o.id === id));
    if (!jobs.length) return;
    const named = new Set(jobs);
    const namedCovers = new Set(refs.filter(id => covers.includes(id)));
    const groups = new Set<string>();
    for (let i = 0; i < jobs.length; i++) {
      for (let n = 1; n <= b.limit && i + n <= jobs.length; n++) {
        const group = jobs.slice(i, i + n);
        if (new Set(group).size !== n) break;
        groups.add(group.sort().join(","));
      }
    }
    const extra = ranked.filter(p => !shortlist.has(p) && p.jobs.length && p.jobs.every(id => named.has(id)) &&
      (!p.cover || namedCovers.has(p.cover)) &&
      (!privateRefs || p.jobs.some(id => privateRefs.has(id)) || (p.cover && privateRefs.has(p.cover))));
    if (extra.length <= 32) {
      for (const plan of extra) shortlist.add(plan);
    } else {
      const explicit = new Set<string>();
      const protectedGroups = new Set<string>();
      const focus = new Set(privateRefs ?? references(goal));
      const requestedJobs = [...focus].filter(id => named.has(id));
      if (requestedJobs.length && requestedJobs.length <= b.limit) {
        const key = requestedJobs.sort().join(",");
        explicit.add(key);
        for (const id of focus) if (namedCovers.has(id)) protectedGroups.add(key + ":" + id);
      }
      for (const [bundle] of text.matchAll(/\b[A-Z][A-Z0-9_]{0,11}\b(?:\s*(?:[+&]|and|with)\s*\b[A-Z][A-Z0-9_]{0,11}\b){1,3}/gu)) {
        const codes = references(bundle);
        const jobs = codes.filter(id => named.has(id));
        const controls = codes.filter(id => namedCovers.has(id));
        if (jobs.length + controls.length < 2) continue;
        const key = jobs.sort().join(",");
        explicit.add(key);
        for (const control of controls) protectedGroups.add(key + ":" + control);
      }
      const buckets = Array.from({ length: 16 }, () => [] as Plan[]);
      for (const plan of extra) {
        const group = plan.jobs.join(",");
        const requested = plan.cover && protectedGroups.has(group + ":" + plan.cover);
        const priority = (requested ? 12 : explicit.has(group) ? 8 : groups.has(group) ? 4 : 0) + plan.jobs.length;
        const bucket = buckets[priority]!;
        if (bucket.length < 32) bucket.push(plan);
      }
      for (const plan of buckets.reverse().flat().slice(0, 32)) shortlist.add(plan);
    }
  }
  const text = goal + " " + b.context;
  const shared = ranked.length > 32 ? references(text) : [];
  if (ranked.length <= 32) {
    for (const plan of ranked) shortlist.add(plan);
  } else {
    for (const plan of ranked) if (!plan.jobs.length) shortlist.add(plan);
    includeReferencedPlans(shared, text);
  }
  const publicCount = shortlist.size;
  if (ownerHints && publicCount < ranked.length) {
    const extra = references(ownerHints);
    if (extra.length) includeReferencedPlans([...shared, ...extra], ownerHints, new Set(extra));
  }
  const analysis = { baseline, costsOfInaction: idle.expected.map((v, i) => Number((best[i]!.expected[i]! - v).toFixed(6))),
    risks, options: [...shortlist], feasible: ranked.length };
  return { analysis, publicCount, ranked };
}

export type { Adviser };
export type Forecast = Pick<Adviser, "id" | "model" | "instance" | "connection"> & { probabilities: (number | null)[] };
export type Observation = { asOf: number; source: string; headroom: number };
export type Review = Observation & { forecasts: Forecast[] };

export function performance(reviews: Review[], person: Adviser, warning: number) {
  const ordered = [...reviews].sort((a, b) => a.asOf - b.asOf);
  const predictions = ordered.map(r => r.forecasts.find(v => v.id === person.id && v.model === person.model &&
    v.instance === person.instance && v.connection === person.connection));
  return horizons.map((days, index) => {
    let cursor = 0, abstained = 0, pending = 0, missed = 0;
    const errors = new Map<number, number>();
    const unscored = new Set<number>();
    for (const [i, f] of predictions.entries()) {
      if (!f) continue;
      const probability = f.probabilities[index];
      const due = ordered[i]!.asOf + days * DAY;
      while (cursor < ordered.length && ordered[cursor]!.asOf < due) cursor++;
      const result = ordered[cursor];
      if (probability == null) {
        abstained++;
        if (result && result.asOf < due + 7 * DAY) unscored.add(result.asOf);
        continue;
      }
      if (!result) { pending++; continue; }
      if (result.asOf >= due + 7 * DAY) { missed++; continue; }
      errors.set(result.asOf, (probability / 100 - Number(result.headroom <= warning)) ** 2);
    }
    const samples = errors.size;
    const squared = [...errors.values()].reduce((s, v) => s + v, 0);
    for (const asOf of errors.keys()) unscored.delete(asOf);
    return { days, samples, abstained, unscored: unscored.size, pending, missed, score: samples ? Math.round((1 - squared / samples) * 1000) / 10 : null };
  });
}

export function rankAdvisers<T extends Adviser>(pool: T[], reviews: Review[], warning: number, objective: string) {
  const terms = new Set(objective.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(s => s.length > 2));
  return pool.map(person => {
    const record = performance(reviews, person, warning);
    const expertise = [...new Set(person.specialty.toLowerCase().split(/[^\p{L}\p{N}]+/u))].filter(x => terms.has(x)).length;
    const ratings = record.filter(v => v.samples >= 3);
    const quality = ratings.length ? ratings.reduce((s, v) => s + (v.score! - 75) * v.samples / (v.samples + v.unscored + 5), 0) / ratings.length : 0;
    return { person, record, priority: Math.min(3, expertise) * 4 + quality };
  }).sort((a, b) => b.priority - a.priority);
}
