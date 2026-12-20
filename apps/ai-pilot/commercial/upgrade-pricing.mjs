import { requireState as check } from "./periods.mjs";
import { defaultAiBps, validAiBps } from "./catalog.mjs";

// Cents in the catalog, micro-USD in the private ledger. Round once, in
// favour of never transferring an unfunded cent into the new period.
const ratio = (value, numerator, denominator) =>
  Number(BigInt(value) * BigInt(numerator) / BigInt(denominator));

export function upgradePrice(g, from, to, now) {
  // Paid value includes a prior transferred credit exactly once, excludes
  // any marketing discount and never exceeds the pinned price.
  const discount = g.promoAmount ?? 0;
  const paid = from.amount - discount;
  check([g.start, g.end, now, g.spent, g.credits, from.amount, to.amount, discount].every(Number.isSafeInteger) &&
    g.start <= now && now < g.end && Number.isSafeInteger(g.end - g.start) &&
    from.id === g.plan && from.amount > 0 && to.amount > from.amount &&
    validAiBps(from.aiBps) && to.aiBps === from.aiBps && from.allowance === from.amount * from.aiBps &&
    discount >= 0 && paid > 0 && g.credits === (g.promoFunded ? from.amount : paid) * from.aiBps &&
    g.spent >= 0 && g.spent <= g.credits &&
    Number.isSafeInteger(to.allowance) && to.allowance === to.amount * to.aiBps, "upgrade_review");
  check(g.pending === 0, "pending_reconciliation");
  const time = ratio(paid, g.end - now, g.end - g.start);
  const usage = ratio(paid, g.credits - g.spent, g.credits);
  const credit = Math.min(time, usage);
  return {
    credit, amount: to.amount - credit, list: to.amount,
    ...usageFractions(g, now, g.end),
  };
}

export function usageFractions(g, now, end) {
  return {
    elapsedBps: ratio(10000, now - g.start, end - g.start),
    usageBps: ratio(10000, g.spent, g.credits),
  };
}

// The previous payment already funded the unused allowance. Marketing
// funds the AI share of a sponsored discount. Taxes are not revenue.
// International subscription card fee on gross, pooled PayGo credit buys.
// This is internal reporting only. A buyer's credit never depends on the
// merchant's commission agreement or payment processing costs.
export function upgradeContribution(amount, tax, commission, { aiBps = defaultAiBps, fundedDiscount = 0 } = {}) {
  check(validAiBps(aiBps) && [amount, tax, commission, fundedDiscount, (amount + tax) * 10000,
    (amount + fundedDiscount) * aiBps].every(Number.isSafeInteger) &&
    amount > 0 && tax >= 0 && commission >= 0 && fundedDiscount >= 0, "upgrade_review");
  const provider = 40 + Math.ceil((amount + tax) * 600 / 10000);
  const ai = Math.ceil((amount + fundedDiscount) * aiBps / 10000);
  const funding = Math.ceil(ai * 550 / 10000);
  return amount - provider - ai - funding - commission;
}
