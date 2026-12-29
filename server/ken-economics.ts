import type { Adviser } from "../shared/ken-cycle.ts";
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
export type Books = z.infer<typeof books>;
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

export function opportunities(b: Books, warning?: number) {
  const { available, variance, headroom } = reconcile(b);
  if (variance || b.restricted > b.statement || headroom < 0) throw new Error("Reconciliation required");
  const risks = b.risks.map(r => {
    const loss = r.exposure.map((x, i) => x * (r.probabilityBps[i]! / 10000));
    const avoided = loss.map(x => x * (r.avoidedBps / 10000));
    return { ...r, loss, avoided, net: avoided.map(x => x - r.cost) };
  });
  const baseline = horizons.map((_, i) => risks.reduce((sum, r) => sum + r.loss[i]!, 0));
  const choices: Plan[] = [];
  function visit(start: number, jobs: string[], left: number[], cash: number, margin: number) {
    for (const cover of [null, ...risks]) {
      const free = cash - (cover?.cost ?? 0);
      if (free < b.floor) continue;
      choices.push({ jobs, cover: cover?.id ?? null, cash: free, margin,
        expected: baseline.map((loss, i) => Number((margin - loss + (cover?.net[i] ?? 0)).toFixed(6))) });
    }
    if (jobs.length === b.limit) return;
    for (let i = start; i < b.offers.length; ++i) {
      const o = b.offers[i]!;
      if (!o.eligible) continue;
      const remaining = left.map((n, k) => n - o.requires[k]!);
      if (remaining.some(n => n < 0)) continue;
      visit(i + 1, [...jobs, o.id], remaining, cash + o.advance - o.cost + o.credit, margin + o.revenue - o.cost);
    }
  }
  visit(0, [], b.capacity, available, 0);
  const ranked = choices.sort((a, b) => b.expected[2]! - a.expected[2]! || b.expected[1]! - a.expected[1]! ||
    b.expected[0]! - a.expected[0]! || b.cash - a.cash);
  const idle = ranked.find(p => p.jobs.length === 0 && !p.cover)!;
  // A short-term winner or a cash-preserving fallback can disappear from the annual top six.
  const winners = (plans: Plan[]) => plans.length ? horizons.map((_, i) =>
    plans.reduce((x, y) => y.expected[i]! > x.expected[i]! ? y : x)) : [];
  const best = winners(ranked);
  const liquid = warning === undefined ? [] : ranked.filter(p => p.cash - b.floor > warning);
  // A local loss rate changes the relative value of covers, never the margin ranking within a cover.
  const buffered = new Map<string | null, Plan>();
  for (const p of liquid) if (!buffered.has(p.cover)) buffered.set(p.cover, p);
  const prepaid = b.offers.some(o => o.eligible && (o.advance || o.credit));
  // If advances arrive late, a different cover can win under a local loss rate.
  const funded = new Map<string | null, Plan>();
  const protectedCash = new Map<string | null, Plan>();
  if (prepaid) for (const p of ranked) {
    const delayed = cashWithoutFunding(b, p);
    if (delayed < b.floor) continue;
    // Preserve both cash thresholds even when the highest-margin funded plan
    // leaves nothing above the floor. Equal margins favor actual delayed cash.
    for (const candidates of [funded, protectedCash]) {
      if (candidates === protectedCash && (warning === undefined || delayed - b.floor <= warning)) continue;
      const prior = candidates.get(p.cover);
      if (!prior || (prior.margin === p.margin && delayed > cashWithoutFunding(b, prior))) candidates.set(p.cover, p);
    }
  }
  const reserve = ranked.reduce((x, y) => y.cash > x.cash ? y : x);
  const shortlist = [...new Set([ranked[0]!, idle, ...best, reserve, ...[null, ...risks.map(r => r.id)]
    .map(id => ranked.find(p => p.cover === id)).filter((x): x is Plan => !!x), ...ranked.slice(0, 6), ...winners(liquid), ...buffered.values(), ...funded.values(), ...protectedCash.values()])];
  return { baseline, costsOfInaction: idle.expected.map((v, i) => Number((best[i]!.expected[i]! - v).toFixed(6))),
    risks, options: shortlist, feasible: ranked.length };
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
    // Corrections may share a close. Score the latest eligible forecast once per
    // outcome and horizon. A later abstention cannot erase an earlier prediction.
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
