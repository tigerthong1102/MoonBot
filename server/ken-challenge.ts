import { z } from "zod";
import { DAY, horizons, note, reconcile, type Books, type opportunities } from "./ken-economics.ts";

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
      if (r.cost <= cash && gain > withoutOrders.expected) {
        withoutOrders.cover = r.id;
        withoutOrders.expected = gain;
      }
    }
    withoutOrders.expected = Number((noAction + withoutOrders.expected).toFixed(6));
    const byPick = () => a.options.map(p =>
      Number((noAction + p.margin + (p.cover ? gains.get(p.cover)! : 0)).toFixed(6)));
    return { noAction: Number(noAction.toFixed(6)), withoutOrders, byPick };
  }
  // This is an additional sensitivity, never a replacement for the original forecast.
  const combined = horizons.flatMap((days, i) => {
    const rows = a.risks.filter(r => r.local?.days === days && r.local.condition === "confirmed");
    if (rows.length < 2 || new Set(rows.map(r => r.signal)).size !== rows.length) return [];
    const rates = new Map(rows.map(r => [r.id, r.local!.affected / r.local!.trials]));
    const { noAction, withoutOrders, byPick } = sensitivity(i, rates);
    return [{ days, ids: [...rates.keys()], noAction, withoutOrders, byPick: byPick() }];
  });
  const matched = owner?.precedents?.filter(v => v.asOf <= b.asOf && b.asOf - v.asOf <= 365 * DAY &&
    a.risks.filter(r => r.signal === v.signal).length === 1) ?? [];
  const checks = a.risks.flatMap(r => horizons.map((days, i) => {
    const avoidable = r.exposure[i]! * (r.avoidedBps / 10000);
    // Every cover has its highest-margin feasible job set on the shortlist.
    // A mitigation may displace a higher-margin order or a better use of the same money.
    const protect = a.options.findIndex(p => p.cover === r.id);
    let alternative = 0;
    for (const [k, p] of a.options.entries()) {
      if (p.cover !== r.id && (alternative === protect || p.expected[i]! > a.options[alternative]!.expected[i]!)) alternative = k;
    }
    const other = a.options[alternative]!;
    const rival = a.risks.find(v => v.id === other.cover);
    const displaced = protect < 0 ? null : Math.max(0, other.margin - a.options[protect]!.margin + (rival?.net[i] ?? 0));
    const hurdle = displaced == null ? null : r.cost + displaced;
    const criticalPct = avoidable > 0 && hurdle !== null ? 100 * hurdle / avoidable : null;
    const local = r.local?.days === days ? [{ ...r.local, signal: r.signal, origin: "ledger" as const }] : [];
    const ownerCases = matched.filter(v => v.signal === r.signal && v.days === days)
      .map(v => ({ ...v, origin: "owner" as const, condition: r.local?.condition }));
    const cases = [...local, ...ownerCases].map(v => {
      const rate = v.affected / v.trials;
      // Wilson interval, descriptive only. Do not average duplicate or overlapping samples.
      const z = 1.96, k = z * z / v.trials;
      const half = z * Math.sqrt((rate * (1 - rate) + k / 4) / v.trials);
      const range = [-half, half].map(offset => (rate + k / 2 + offset) / (1 + k));
      const netRange = hurdle === null ? null : range.map(p => Number((p * avoidable - hurdle).toFixed(3)));
      const advantage = r.net[i]! - (displaced ?? 0);
      const overturns = !!netRange && ((netRange[0]! > 0 && advantage < 0) || (netRange[1]! < 0 && advantage > 0));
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
    return { pick, spareCash: p.cash - b.floor, slacks };
  });
  return { checks, options, combined };
}

export const challenges = [
  "Act as a treasury auditor. Find the strongest feasible alternative with more cash. Price the extra headroom. Check what payment delay would break the floor. Separate restricted money, debt, margins and pending receipts.",
  "Act as an operating partner. Independently reconstruct capacity and concentration. Find a failure mode that changes delivery or customer retention. Quantify the change needed to reverse your preferred choice.",
  "Act as a skeptical investor. Challenge growth assumptions and evidence quality. Test whether a reversible experiment beats committing or waiting. Name one measurable stop trigger.",
];
