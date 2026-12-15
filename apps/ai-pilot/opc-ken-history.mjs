import { createHash } from "node:crypto";
import { priceAcceptedWork } from "./opc-economics.mjs";
import { Fault } from "./ledger.mjs";

function group(job) {
  const scope = job.autoTeam ? "auto" : [...job.roles].sort();
  return createHash("sha256").update(JSON.stringify([job.source, scope, job.goal.normalize("NFC").trim()])).digest("hex");
}

function add(row, key, amount) {
  const next = row[key] + amount;
  if (Number.isSafeInteger(amount) && amount >= 0 && Number.isSafeInteger(next)) row[key] = next;
  else row.incomplete = true;
}

function accumulate(prior, job) {
  const row = prior ? { ...prior } : {
    accepted: 0, rejected: 0, failed: 0, abandoned: 0, calls: 0, unknown: 0,
    input: 0, output: 0, ms: 0, correctionsCount: 0, reused: 0, incomplete: false,
  };
  const status = job.returnTo ?? job.status;
  const bucket = status === "accepted" || status === "rejected" ? status :
    status === "blocked" ? "failed" : "abandoned";
  row[bucket]++;
  row.calls += job.calls.length;
  row.reused += job.room?.filter(turn => turn.reused).length ?? 0;
  if (job.providerCostMicros !== 0) row.incomplete = true;
  for (const call of job.calls) {
    if (call.status !== "returned" || ![call.input, call.output].every(n => Number.isSafeInteger(n) && n > 0)) {
      row.unknown++;
      continue;
    }
    add(row, "input", call.input);
    add(row, "output", call.output);
    add(row, "ms", call.ms);
  }
  if (job.correctionCount !== undefined) add(row, "correctionsCount", job.correctionCount);
  else if (job.correction) row.incomplete = true;
  return row;
}

export function compactGoal(state, job) {
  const key = group(job);
  const history = state.olderGoalUsage ??= {};
  history[key] = accumulate(history[key], job);
  const review = job.costReview ?? job.previousCostReview;
  if (review) history[key].lastEstimate = review;
}

export function goalUsage(state) {
  const job = state.objective;
  if (!job || !["accepted", "rejected", "blocked", "stopped"].includes(job.status)) return {};
  const key = group(job);
  let totals = state.olderGoalUsage?.[key];
  for (const previous of state.previousGoals ?? []) {
    if (group(previous) === key) totals = accumulate(totals, previous);
  }
  const { lastEstimate: _previous, ...goalUsage } = accumulate(totals, job);
  const saved = job.costReview;
  if (saved && Object.keys(goalUsage).some(k => k !== "reused" && goalUsage[k] !== saved.usage?.[k])) {
    const { costReview, ...objective } = job;
    return { goalUsage, objective: { ...objective, previousCostReview: costReview } };
  }
  return { goalUsage };
}

export function reviewCost(record, body) {
  const { goalUsage: usage, objective: job } = record;
  const invalid = () => { throw new Fault(400, "opc_invalid"); };
  if (!usage || !job || job.id !== body.objective || !["VND", "USD-cent"].includes(body.unit)) invalid();
  const read = (key, max, optional = true) => {
    const value = body[key];
    if (optional && value === null) return null;
    if (!Number.isSafeInteger(value) || value < 0 || value > max) invalid();
    return value;
  };
  const inputs = {
    unit: body.unit,
    reviewMinutes: read("reviewMinutes", 1000000, false),
    correctionMinutes: read("correctionMinutes", 1000000, false),
    manualMinutesPerOutcome: read("manualMinutesPerOutcome", 1000000),
    hourlyRate: read("hourlyRate", 1000000000),
    startupBotAllocation: read("startupBotAllocation", 1000000000000),
    aiSubscriptionAllocation: read("aiSubscriptionAllocation", 1000000000000),
    infrastructure: read("infrastructure", 1000000000000),
    tools: read("tools", 1000000000000),
  };
  const { startupBotAllocation, aiSubscriptionAllocation, infrastructure, tools } = inputs;
  const estimate = priceAcceptedWork({
    ...inputs, accepted: usage.accepted, costs: { startupBotAllocation, aiSubscriptionAllocation, infrastructure, tools },
    missing: usage.unknown || usage.incomplete ? ["incompleteUsage"] : [],
  });
  return { ...job, previousCostReview: undefined, costReview: { inputs, estimate, usage, at: Date.now() } };
}
