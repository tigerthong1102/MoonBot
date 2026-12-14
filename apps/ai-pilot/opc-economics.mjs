function units(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Expected nonnegative integer units");
  return value;
}

function sum(...values) {
  return values.reduce((total, value) => units(total + units(value)), 0);
}

function roundCostUp(numerator, denominator) {
  const divisor = BigInt(denominator);
  return units(Number((numerator + divisor - 1n) / divisor));
}

function timeCost(minutes, hourlyRate) {
  units(minutes);
  if (!minutes) return 0;
  if (hourlyRate === null) return null;
  return roundCostUp(BigInt(minutes) * BigInt(units(hourlyRate)), 60);
}

export function customerEconomics({
  tasks, startupBotAllocation, aiSubscriptionAllocation, hourlyRate, manualMinutesPerOutcome = null,
}) {
  if (!Array.isArray(tasks) || !tasks.length) throw new RangeError("Expected comparable tasks");
  if (hourlyRate !== null) units(hourlyRate);
  const counts = { accepted: 0, rejected: 0, failed: 0, abandoned: 0 };
  let knownSubtotal = 0, reviewMinutes = 0, correctionMinutes = 0, correctedTasks = 0;
  const unknown = new Set();
  function include(category, amount) {
    if (amount === null) unknown.add(category);
    else knownSubtotal = sum(knownSubtotal, amount);
  }

  include("startupBotAllocation", startupBotAllocation);
  include("aiSubscriptionAllocation", aiSubscriptionAllocation);
  for (const task of tasks) {
    if (typeof task.status !== "string" || !Object.hasOwn(counts, task.status)) {
      throw new RangeError("Expected final task status");
    }
    counts[task.status]++;
    if (!Array.isArray(task.customerApiCalls)) throw new TypeError("Expected customer API costs");
    for (const cost of task.customerApiCalls) include("customerApiCalls", cost);
    include("managedOverages", task.managedOverages);
    include("infrastructure", task.infrastructure);
    include("tools", task.tools);
    reviewMinutes = sum(reviewMinutes, task.reviewMinutes);
    correctionMinutes = sum(correctionMinutes, task.correctionMinutes);
    if (task.correctionMinutes > 0) correctedTasks++;
  }
  return {
    ...counts, reviewMinutes, correctionMinutes, correctedTasks,
    ...priceAcceptedWork({ accepted: counts.accepted, reviewMinutes, correctionMinutes,
      hourlyRate, manualMinutesPerOutcome, costs: { knownSubtotal }, missing: [...unknown] }),
  };
}

export function priceAcceptedWork({ accepted, reviewMinutes, correctionMinutes, hourlyRate,
  manualMinutesPerOutcome = null, costs, missing = [] }) {
  units(accepted);
  if (hourlyRate !== null) units(hourlyRate);
  const unknown = new Set(missing);
  const laborMinutes = sum(reviewMinutes, correctionMinutes);
  let knownSubtotal = 0;
  for (const [category, amount] of Object.entries({ ...costs, labor: timeCost(laborMinutes, hourlyRate) })) {
    if (amount === null) unknown.add(category);
    else knownSubtotal = sum(knownSubtotal, amount);
  }
  const total = unknown.size ? null : knownSubtotal;
  const perAccepted = total === null || !accepted ? null : roundCostUp(BigInt(total), accepted);
  const manualCost = manualMinutesPerOutcome === null ? null : timeCost(manualMinutesPerOutcome, hourlyRate);
  return {
    knownSubtotal, unknown: [...unknown],
    total, perAccepted, manualCost,
    estimatedMinutesSaved: manualMinutesPerOutcome === null || !accepted ? null :
      units(manualMinutesPerOutcome * accepted) - laborMinutes,
    estimatedSavingsPerOutcome: perAccepted === null || manualCost === null ? null : manualCost - perAccepted,
  };
}

const initialReferral = Object.freeze({ version: 1, basisPoints: 1000 });

export function startupBotEconomics({
  subscription, taxes, refunds, chargebacks, ineligibleNet, netTopUps,
  managedInference, managedCloud, infrastructure, processing, variableSupport, overhead,
}, policy = initialReferral) {
  const { version, basisPoints } = policy;
  if (!units(version) || units(basisPoints) > 10000 ||
      (version === initialReferral.version && basisPoints !== initialReferral.basisPoints)) {
    throw new RangeError("Invalid referral policy or conflicting version");
  }
  const netSubscription = units(units(subscription) - sum(taxes, refunds, chargebacks));
  const eligible = units(netSubscription - units(ineligibleNet));
  const referral = Number(BigInt(eligible) * BigInt(basisPoints) / 10000n);
  const revenue = sum(netSubscription, netTopUps);
  const direct = sum(managedInference, managedCloud, infrastructure);
  const gross = revenue - direct;
  const variableCosts = sum(direct, processing, variableSupport, referral);
  const contribution = revenue - variableCosts;
  const afterOverhead = revenue - sum(variableCosts, overhead);
  return {
    policy: { version, basisPoints }, netSubscription, eligible, referral, revenue,
    gross, contribution, afterOverhead,
    grossMargin: revenue ? gross / revenue : null,
    contributionMargin: revenue ? contribution / revenue : null,
  };
}
