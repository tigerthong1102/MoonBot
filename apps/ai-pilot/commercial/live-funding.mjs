import { heldExposure } from "./cost-risk.mjs";
import { Fault } from "../ledger.mjs";
import { settled, usdMicros, fundingHistory, fundingDebit, providerAmounts } from "./funding.mjs";

function renewalReserve(s) {
  const hosted = s.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hosted_plan_changes'");
  // A network timeout can leave a change scheduled before its read-back is available.
  const target = hosted ? "coalesce(c.nextPlan,h.plan)" : "c.nextPlan";
  const groups = s.all(
    `SELECT c.revision,${target} AS nextPlan,g.credits,count(*) n FROM ai_contracts c
     JOIN orders o ON o.id=c.orderId JOIN grants g ON g.orderId=c.orderId
     ${hosted ? "LEFT JOIN hosted_plan_changes h ON h.orderId=c.orderId AND h.grantId=g.id" : ""}
     WHERE c.retired=0 AND c.subscription IS NOT NULL AND o.currency='USD'
       AND c.state<>'canceled'
       AND NOT (c.state='active' AND c.renew IS 0 AND c.scheduledAction IS 'cancel')
       AND g.start=(SELECT max(start) FROM grants WHERE orderId=c.orderId AND end IS NOT NULL)
     GROUP BY c.revision,${target},g.credits`,
  );
  const catalogs = new Map();
  let total = 0;
  for (const { revision, nextPlan, credits, n } of groups) {
    let allowance = credits;
    if (nextPlan) {
      if (!catalogs.has(revision)) catalogs.set(revision, s.catalog.read(revision).plans);
      const next = catalogs.get(revision).find((p) => p.id === nextPlan);
      if (!next) throw new Fault(503, "funding_unknown");
      allowance = Math.max(credits, next.allowance);
    }
    total += allowance * n;
  }
  return total;
}

function commitments(s, now) {
  const { pending, recurring } = s.get(
    `SELECT coalesce(sum(o.credits),0) pending,
       coalesce(sum(CASE WHEN o.currency='USD' THEN o.credits ELSE 0 END),0) recurring
     FROM ai_contracts c JOIN orders o ON o.id=c.orderId
     WHERE c.retired=0 AND c.subscription IS NULL AND c.state='pending'`,
  );
  const paid = s.get(
    `SELECT coalesce(sum(max(0,g.credits-g.spent)),0) n
     FROM grants g JOIN ai_periods p ON p.grantId=g.id WHERE g.end>?`,
    now,
  ).n;
  const held = heldExposure(s);
  const committed = pending + paid + held;
  const renewals = recurring + renewalReserve(s);
  if (![pending, paid, held, committed, renewals, committed + renewals].every(valid)) throw new Fault(503, "funding_unknown");
  return { pending, paid, held, committed, renewals };
}

const valid = (n) => Number.isSafeInteger(n) && n >= 0;

// Requires a dedicated provider account and lifetime workspace. A shared pool
// cannot promise the same funds to multiple independent ledgers.
export function liveFunding(s, api, management, workspace, policy) {
  const { ceilingMicros, reserveMicros } = policy ?? {};
  if (s.environment !== "live" || !workspace || !management || policy?.workspace !== workspace ||
      !valid(ceilingMicros) || !valid(reserveMicros) || reserveMicros >= ceilingMicros)
    throw new Fault(409, "funding_policy");

  const remember = fundingHistory(s, workspace);
  let sample, running, previous;
  function snapshot(now = Date.now()) {
    const usage = commitments(s, now);
    const cost = settled(s);
    const at = sample?.at ?? null;
    if (!sample || !valid(now) || now < at || now - at > 30000 || !valid(cost) || cost < sample.baseline)
      return { ...usage, at, status: "unknown", capacity: null, headroom: null, shortfall: null };

    const debit = fundingDebit(sample, cost);
    const capacity = Math.max(0, Math.min(ceilingMicros, sample.limit, sample.credits) - debit - reserveMicros);
    return {
      ...usage, at, capacity,
      status: capacity > 0 && capacity >= usage.committed ? "funded" : "low",
      headroom: Math.max(0, capacity - usage.committed - usage.renewals),
      shortfall: Math.max(0, usage.committed + usage.renewals - capacity),
    };
  }

  async function measure() {
    sample = undefined;
    const at = Date.now();
    const baseline = settled(s);
    const { data: budget } = await api("workspaces/" + workspace + "/budgets/lifetime", management);
    if (budget?.workspace_id !== workspace || budget.reset_interval !== null)
      throw new Fault(503, "workspace_budget");
    const limit = usdMicros(budget.limit_usd);
    if (!limit || limit > ceilingMicros) throw new Fault(409, "workspace_budget");
    const { data } = await api("credits", management);
    const { credits, used } = providerAmounts(data);
    sample = { at, baseline, limit, credits, used, ...remember(used, baseline) };
    const live = snapshot();
    const condition = live.status === "funded" && live.shortfall ? "renewal_shortfall" : live.status;
    if (condition !== previous) {
      s.audit("funding", condition, {
        source: "provider", committed: live.committed, capacity: live.capacity,
        renewals: live.renewals, shortfall: live.shortfall,
      });
      previous = condition;
    }
    return { at, status: live.status, live };
  }
  function refresh() {
    running ??= measure().catch((error) => {
      sample = undefined;
      throw error;
    }).finally(() => { running = undefined; });
    return running;
  }
  function requireCoverage(action) {
    const { status, shortfall } = snapshot();
    if (status === "unknown") throw new Fault(503, "funding_unknown");
    if (status !== "funded") throw new Fault(409, "funding_low");
    if (shortfall && (action === "checkout" || action === "upgrade"))
      throw new Fault(409, "renewal_shortfall");
  }
  return { refresh, snapshot, requireCoverage, pending: () => running };
}
