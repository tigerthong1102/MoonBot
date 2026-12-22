import { estimatePeriod } from "./economics.js";
import { Fault } from "../ledger.mjs";

export const plans = Object.freeze([
  ["Plus", 1900, 15000000],
  ["Super", 9900, 70000000],
  ["Ultra", 19900, 150000000],
].map(([name, amount, allowance]) => Object.freeze({
  id: name.toLowerCase(), name: "StartupBot " + name, version: "ai-v1",
  currency: "USD", interval: "month", amount, allowance, managedCloud: false,
  weekReset: "period",
})));

export const defaultAiBps = 8000;
export const validAiBps = value => Number.isSafeInteger(value) && value > 0 && value <= 10000;
const commercialEdition = (tiers) => Object.freeze([
  ["Starter", 1000],
  ["Plus", 2000],
  ["Pro", 5000],
  ["Super", 10000],
  ...tiers,
].map(([name, amount]) => Object.freeze({
  id: name.toLowerCase(), name: "StartupBot " + name, version: "ai-v2",
  currency: "USD", interval: "month", amount, aiBps: defaultAiBps, allowance: amount * defaultAiBps,
  managedCloud: false, weekReset: "period",
})));

export const commercialPlans = commercialEdition([["Max", 20000], ["Ultra", 50000]]);
export const previousCommercialPlans = commercialEdition([["Ultra", 20000], ["Max", 50000]]);

export function hasCommercialPlans(config) {
  return commercialPlans.some(({ id }) => !plans.some(p => p.id === id) && Object.hasOwn(config, id));
}

export function planFor(id) {
  const plan = plans.find(p => p.id === id) ?? commercialPlans.find(p => p.id === id);
  if (!plan) throw new Fault(400, "unknown_plan");
  return plan;
}

export function scenario(id, { use = 100, fundingBps = 550, fxBps = 0,
  tax = 0, refund = 0, support = 0, gateway = 0, disputeFee = 0 } = {}) {
  const {amount, allowance} = planFor(id);
  if (![use, fundingBps, fxBps, tax, refund, support, gateway, disputeFee].every(
    n => Number.isSafeInteger(n) && n >= 0 && n <= 10000000) || use > 100 || tax + refund > amount)
    throw new Fault(400,"scenario_range");
  return estimatePeriod({ amount, allowance }, { use, fundingBps, fxBps, tax, refund, support, gateway, disputeFee });
}
