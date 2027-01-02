import { z } from "zod";
import type { FundingSwitch } from "../shared/ken-cycle.ts";
import { cashWithoutFunding, DAY, fundingGap, horizons, marginAt, note, reconcile, reviewOpportunities, type Books, type opportunities } from "./ken-economics.ts";

const signalKey = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

type Study = Pick<NonNullable<Books["risks"][number]["local"]>, "days" | "asOf" | "affected" | "trials" | "source"> & { signal: string };
export const studyKey = (v: Study) => JSON.stringify([signalKey(v.signal), signalKey(v.source), v.asOf, v.days]);

const study = z.strictObject({
  signal: note(140), source: note(120), asOf: z.number().int().positive(),
  days: z.union([z.literal(30), z.literal(90), z.literal(365)]),
  trials: z.number().int().min(1).max(1e6), affected: z.number().int().nonnegative(),
}).refine(v => v.affected <= v.trials);

export const ownerPolicy = z.strictObject({
  sharedId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).optional(),
  growth: note(200), risk: note(200), lessons: z.array(note(240)).max(10),
  precedents: z.array(study).max(12).optional(),
});

export function currentPrecedents(b: Books, owner?: z.infer<typeof ownerPolicy>) {
  return owner?.precedents?.filter(v => v.asOf <= b.asOf && b.asOf - v.asOf <= 365 * DAY) ?? [];
}

// Keep company assumptions and the owner's comparable cases distinct. A historical
// frequency isn't a new forecast. Only compare like signals over the same horizon.
export function evidenceReview(b: Books, a: ReturnType<typeof opportunities>, owner?: z.infer<typeof ownerPolicy>) {
  const cash = reconcile(b).headroom;
  function sensitivity(i: number, rates: Map<string, number>) {
    let noAction = 0;
    const gains = new Map<string, number>();
    const withoutOrders: { cover: string | null; expected: number } = { cover: null, expected: 0 };
    for (const r of a.risks) {
      const rate = rates.get(r.id);
      const loss = rate === undefined ? r.loss[i]! : rate * r.exposure[i]!;
      noAction -= loss;
      const gain = loss * (r.avoidedBps / 10000) - r.cost;
      gains.set(r.id, gain);
      if (!r.reviewExcluded && r.cost <= cash && gain > withoutOrders.expected) {
        withoutOrders.cover = r.id;
        withoutOrders.expected = gain;
      }
    }
    withoutOrders.expected = Number((noAction + withoutOrders.expected).toFixed(6));
    const byPick = () => a.options.map(p =>
      Number((noAction + marginAt(b, p, horizons[i]!) + (p.cover ? gains.get(p.cover)! : 0)).toFixed(6)));
    return { noAction: Number(noAction.toFixed(6)), withoutOrders, byPick };
  }
  const current = currentPrecedents(b, owner);
  const matched = current.filter(v => a.risks.filter(r => signalKey(r.signal) === signalKey(v.signal)).length === 1);
  const figures = new Map<string, Set<string>>();
  for (const v of [...current, ...a.risks.flatMap(r => r.local ? [{ ...r.local, signal: r.signal }] : [])]) {
    const key = studyKey(v);
    const claims = figures.get(key) ?? new Set();
    claims.add(v.affected + "/" + v.trials);
    figures.set(key, claims);
  }
  function observations(r: typeof a.risks[number], days: number) {
    const local = r.local?.days === days ? [{ ...r.local, signal: r.signal, origin: "ledger" as const }] : [];
    const ownerCases = matched.filter(v => signalKey(v.signal) === signalKey(r.signal) && v.days === days)
      .map(v => ({ ...v, origin: "owner" as const, condition: local[0]?.condition }));
    const distinct = new Set<string>();
    return [...local, ...ownerCases].flatMap(v => {
      const key = studyKey(v);
      const claim = key + v.affected + "/" + v.trials;
      if (distinct.has(claim)) return [];
      distinct.add(claim);
      return [{ ...v, conflict: figures.get(key)!.size > 1 || undefined }];
    });
  }
  const conditional = horizons.flatMap((days, i) => {
    const eligible = a.risks.filter(r => r.local?.days === days && r.local.condition === "confirmed" &&
      !observations(r, days).some(v => v.origin === "ledger" && v.conflict));
    const keys = eligible.map(r => signalKey(r.signal));
    const rows = eligible.filter((_, k) => keys.indexOf(keys[k]!) === keys.lastIndexOf(keys[k]!));
    if (!rows.length) return [];
    const rates = new Map(rows.map(r => [r.id, r.local!.affected / r.local!.trials]));
    const { noAction, withoutOrders, byPick } = sensitivity(i, rates);
    return [{ days, ids: [...rates.keys()], noAction, withoutOrders, byPick: byPick() }];
  });
  const combined = conditional.filter(row => row.ids.length > 1);
  const single = conditional.filter(row => row.ids.length === 1);
  const checks = a.risks.flatMap(r => horizons.map((days, i) => {
    const avoidable = r.exposure[i]! * (r.avoidedBps / 10000);
    let protect = -1;
    for (const [k, p] of a.options.entries()) {
      if (p.cover === r.id && (protect < 0 || p.expected[i]! > a.options[protect]!.expected[i]!)) protect = k;
    }
    let alternative = -1;
    for (const [k, p] of a.options.entries()) {
      if (p.cover !== r.id && (alternative < 0 || p.expected[i]! > a.options[alternative]!.expected[i]!)) alternative = k;
    }
    const other = a.options[alternative]!;
    const rival = a.risks.find(v => v.id === other.cover);
    const displaced = protect < 0 ? null : Math.max(0, marginAt(b, other, days) - marginAt(b, a.options[protect]!, days) + (rival?.net[i] ?? 0));
    const hurdle = displaced == null ? null : r.cost + displaced;
    const criticalPct = avoidable > 0 && hurdle !== null ? 100 * hurdle / avoidable : null;
    const cases = observations(r, days).map(v => {
      const rate = v.affected / v.trials;
      // Wilson interval, descriptive only. Do not average duplicate or overlapping samples.
      const z = 1.96, k = z * z / v.trials;
      const half = z * Math.sqrt((rate * (1 - rate) + k / 4) / v.trials);
      const range = [-half, half].map(offset => (rate + k / 2 + offset) / (1 + k));
      const netRange = hurdle === null ? null : range.map(p => Number((p * avoidable - hurdle).toFixed(3)));
      const advantage = r.net[i]! - (displaced ?? 0);
      const overturns = !v.conflict && !!netRange && ((netRange[0]! > 0 && advantage < 0) || (netRange[1]! < 0 && advantage > 0));
      const net = hurdle === null ? null : Number((rate * avoidable - hurdle).toFixed(4));
      const { noAction, withoutOrders } = sensitivity(i, new Map([[r.id, rate]]));
      return { ...v, netRange, net, overturns, noAction, withoutOrders,
        triggerThresholdPct: rate > 0 && criticalPct !== null ? Number((criticalPct / rate).toFixed(3)) : null };
    });
    return { id: r.id, days, protect: protect < 0 ? null : protect, alternative,
      displaced: displaced === null ? null : Number(displaced.toFixed(6)), criticalPct: criticalPct === null ? null : Number(criticalPct.toFixed(4)), cases };
  }));
  const options = a.options.map((p, pick) => {
    const slacks = b.capacity.map((limit, d) => limit - b.offers.filter(o => p.jobs.includes(o.id))
      .reduce((sum, o) => sum + o.requires[d]!, 0));
    return { pick, spareCash: p.cash - b.floor, fundingGap: fundingGap(b, p) || undefined, slacks,
      plan: { jobs: [...p.jobs], cover: p.cover } };
  });
  return { checks, options, combined, single: single.length ? single : undefined };
}

type ScenarioPlan = { pick: number; cash: number; delayedCash: number; expected: number[]; fundingGap?: number };
type Condition = { days: number; byPick: number[] };

// A cash-only switch never establishes permission to commit.
export function cashSteps(table: ScenarioPlan[], conditions: Condition[], warningAt: number, recommendations?: ReadonlySet<number>) {
  const rows = table.filter(p => p.delayedCash > warningAt);
  if (rows.length < 2) return [];
  return horizons.flatMap((days, i) => {
    const local = conditions.find(c => c.days === days);
    const net = (p: ScenarioPlan) => local?.byPick[p.pick] ?? p.expected[i]!;
    const best = (a: ScenarioPlan, b: ScenarioPlan) =>
      net(b) > net(a) || (net(b) === net(a) && b.delayedCash > a.delayedCash) ? b : a;
    const transition = (from: ScenarioPlan, to: ScenarioPlan) => ({
      days, from: from.pick, to: to.pick,
      dropFrom: from.delayedCash - warningAt, dropBelow: to.delayedCash - warningAt,
    });
    const leader = rows.reduce(best);
    const alternatives = rows.filter(p => p.delayedCash > leader.delayedCash);
    if (!alternatives.length) return [];
    const next = alternatives.reduce(best);
    const steps = [transition(leader, next)];
    if (recommendations?.has(next.pick)) {
      const remaining = alternatives.filter(p => p.delayedCash > next.delayedCash);
      if (remaining.length) steps.push(transition(next, remaining.reduce(best)));
    }
    return steps;
  });
}

export function cashReviewOptions(b: Books, warning: number, goal: string, priorities: string,
  owner?: z.infer<typeof ownerPolicy>) {
  const { analysis, publicCount, ranked } = reviewOpportunities(b, warning, goal, priorities);
  if (warning <= 0 || ranked.length === publicCount) return { analysis, publicCount };
  const full = ranked.map((plan, pick) => ({ ...plan, pick, delayedCash: cashWithoutFunding(b, plan) }));
  const confirmed = b.risks.some(r => r.local?.condition === "confirmed");
  const visible = new Set(analysis.options.slice(0, publicCount));
  function retainSwitches(policy?: z.infer<typeof ownerPolicy>) {
    const local = confirmed ? evidenceReview(b, { ...analysis, options: ranked }, policy) : undefined;
    const conditions = [...local?.single ?? [], ...local?.combined ?? []];
    for (const step of cashSteps(full, conditions, b.floor + warning)) {
      visible.add(ranked[step.from]!);
      visible.add(ranked[step.to]!);
    }
  }
  // Staff must get the same choices and IDs with or without private owner history.
  retainSwitches();
  const staffCount = visible.size;
  for (const plan of analysis.options.slice(publicCount)) visible.add(plan);
  if (confirmed && owner?.precedents?.length) retainSwitches(owner);
  return { analysis: { ...analysis, options: [...visible] }, publicCount: staffCount };
}

export function fundingDelay(
  selected: ScenarioPlan | null, table: ScenarioPlan[], conditions: (Condition & { ids: string[] })[], floor: number, warning: number,
) {
  if (!selected || selected.cash === selected.delayedCash || selected.delayedCash > floor + warning) return;
  const funded = table.filter(p => p.delayedCash >= floor);
  const buffered = funded.filter(p => p.delayedCash > floor + warning);
  const switches: FundingSwitch[] = [];
  horizons.forEach((days, index) => {
    const local = conditions.find(c => c.days === days);
    const net = (p: ScenarioPlan) => local?.byPick[p.pick] ?? p.expected[index]!;
    const best = (a: ScenarioPlan, b: ScenarioPlan) =>
      net(b) > net(a) || (net(b) === net(a) && b.delayedCash > a.delayedCash) ? b : a;
    if (!funded.length) return;
    const benchmark = funded.reduce(best);
    const choices = [benchmark];
    if (benchmark.delayedCash <= floor + warning && buffered.length) choices.push(buffered.reduce(best));
    for (const option of choices) {
      if (option.pick === selected.pick) continue;
      const netDelta = Number((net(option) - net(selected)).toFixed(6));
      const cost = Number((net(benchmark) - net(option)).toFixed(6));
      const opportunity = cost > 0 ? { pick: benchmark.pick, cost } : undefined;
      const same = !local && switches.find(v => !v.signals && v.pick === option.pick && v.netDelta === netDelta
        && v.opportunity?.pick === opportunity?.pick && v.opportunity?.cost === opportunity?.cost);
      if (same) same.days.push(days);
      else switches.push({ days: [days], pick: option.pick, spareCash: option.delayedCash - floor, netDelta, opportunity,
        signals: local?.ids,
        baselineDelta: local ? Number((option.expected[index]! - selected.expected[index]!).toFixed(6)) : undefined });
    }
  });
  return { spareCash: selected.delayedCash - floor, warning, switches };
}

export function decisionPivots(
  table: ScenarioPlan[],
  conditions: Condition[],
  warningAt?: number,
) {
  return horizons.flatMap((days, i) => {
    const local = conditions.find(c => c.days === days);
    const baseline = table.reduce((x, y) => y.expected[i]! > x.expected[i]! ||
      (x.expected[i] === y.expected[i] && y.cash > x.cash) ? y : x);
    const net = (p: typeof baseline) => local?.byPick[p.pick] ?? p.expected[i]!;
    const best = (a: typeof baseline, b: typeof baseline) =>
      net(b) > net(a) || (net(b) === net(a) && b.cash > a.cash) ? b : a;
    const leader = table.reduce(best);
    const threatened = warningAt !== undefined && leader.delayedCash <= warningAt && leader.cash > warningAt;
    if (!leader.fundingGap && baseline === leader && !threatened) return [];
    const safer = (a: typeof baseline, b: typeof baseline) =>
      net(b) > net(a) || (net(b) === net(a) && b.delayedCash > a.delayedCash) ? b : a;
    const fallback = leader.fundingGap ? table.filter(p => !p.fundingGap).reduce(safer) : undefined;
    const delayed = fallback ?? leader;
    const safe = table.filter(p => warningAt !== undefined && delayed.delayedCash <= warningAt && p.delayedCash > warningAt);
    const buffer = safe.length ? safe.reduce(safer) : undefined;
    if (baseline === leader && !fallback && !buffer) return [];
    return [{ days, baseline: baseline.pick,
      aboveWarningIfDelayed: buffer ? { pick: buffer.pick, cash: buffer.delayedCash,
        extraCost: Number((net(delayed) - net(buffer)).toFixed(6)) } : undefined,
      local: local ? { pick: leader.pick, gainVsBaseline: Number((net(leader) - net(baseline)).toFixed(6)) } : undefined,
      delayed: fallback ? { pick: fallback.pick, net: net(fallback), minimumToKeepLeader: leader.fundingGap,
        costOfSwitch: Number((net(leader) - net(fallback)).toFixed(6)) } : undefined }];
  });
}

export const challenges = [
  "Act as a treasury auditor. Find the strongest feasible alternative with more cash. Price the extra headroom. Check what payment delay would break the floor. Separate restricted money, debt, margins and pending receipts.",
  "Act as an operating partner. Independently reconstruct capacity and concentration. Find a failure mode that changes delivery or customer retention. Quantify the change needed to reverse your preferred choice.",
  "Act as a skeptical investor. Challenge growth assumptions and evidence quality. Test whether a reversible experiment beats committing or waiting. Name one measurable stop trigger.",
];
