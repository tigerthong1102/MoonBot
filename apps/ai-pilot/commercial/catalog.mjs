import { Fault } from "../ledger.mjs";

export const plans = Object.freeze([
  ["Plus", 1900, 10000000],
  ["Super", 9900, 70000000],
  ["Ultra", 19900, 150000000],
].map(([name, amount, allowance]) => Object.freeze({
  id: name.toLowerCase(), name: "StartupBot " + name, version: "ai-v1",
  currency: "USD", interval: "month", amount, allowance, managedCloud: false,
})));

export function planFor(id) {
  const plan = plans.find(p => p.id === id);
  if (!plan) throw new Fault(400, "unknown_plan");
  return plan;
}

export function scenario(id, { use = 100, fundingBps = 550, fxBps = 0,
  tax = 0, refund = 0, support = 0, gateway = 0, disputeFee = 0 } = {}) {
  const {amount, allowance} = planFor(id);
  if (![use, fundingBps, fxBps, tax, refund, support, gateway, disputeFee].every(
    n => Number.isSafeInteger(n) && n >= 0 && n <= 10000000) || use > 100 || tax + refund > amount)
    throw new Fault(400,"scenario_range");
  const eligible = amount - tax - refund;
  const inference = allowance * use / 1000000;
  const funding = Math.ceil(inference * fundingBps / 10000);
  const processing = 50 + Math.ceil(amount * 5 / 100);
  const referral = Math.floor(eligible / 10);
  const fx = Math.ceil(amount * fxBps / 10000);
  return { amount, eligible, inference, funding, processing, referral, fx, gateway, support, disputeFee,
    contribution: eligible - inference - funding - processing - referral - fx - gateway - support - disputeFee };
}
