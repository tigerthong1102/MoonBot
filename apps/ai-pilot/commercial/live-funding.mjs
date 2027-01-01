import { heldExposure } from "./cost-risk.mjs";
import { creditCommitments } from "./credit-usage.mjs";
import { Fault } from "../ledger.mjs";
import { settled, usdMicros, fundingHistory, fundingDebit, providerAmounts } from "./funding.mjs";

function subscriptionReserves(s) {
  const hosted = s.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hosted_plan_changes'");
  const upgrades = s.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hosted_upgrades'");
  // A network timeout can leave a change scheduled before its read-back is available.
  const target = hosted ? "coalesce(c.nextPlan,h.plan)" : "c.nextPlan";
  const pending = upgrades ? "u.plan" : "NULL";
  const groups = s.all(
    `SELECT c.revision,${target} AS nextPlan,${pending} AS upgradePlan,
       g.credits, CASE WHEN m.funded=0 OR a.carryUsed>0 THEN p.plan END AS discountedPlan,
       count(*) n FROM ai_contracts c
     JOIN orders o ON o.id=c.orderId JOIN grants g ON g.orderId=c.orderId
     JOIN ai_periods p ON p.grantId=g.id
     LEFT JOIN ai_paid_upgrades a ON a.grantId=g.id
     LEFT JOIN ai_promo_uses m ON m.payment=g.payment
     ${hosted ? "LEFT JOIN hosted_plan_changes h ON h.orderId=c.orderId AND h.grantId=g.id" : ""}
     ${upgrades ? "LEFT JOIN hosted_upgrades u ON u.orderId=c.orderId AND u.grantId=g.id AND u.state='pending'" : ""}
     WHERE c.retired=0 AND c.subscription IS NOT NULL AND o.currency='USD'
       AND (${pending} IS NOT NULL OR (c.state<>'canceled'
         AND NOT (c.state='active' AND c.renew IS 0 AND c.scheduledAction IS 'cancel')))
       AND g.start=(SELECT max(start) FROM grants WHERE orderId=c.orderId AND end IS NOT NULL)
     GROUP BY c.revision,${target},${pending},g.credits,discountedPlan`,
  );
  const catalogs = new Map();
  function allowanceFor(revision, plan) {
    if (plan === null) return 0;
    if (!catalogs.has(revision)) catalogs.set(revision, s.catalog.read(revision).plans);
    const target = catalogs.get(revision).find(p => p.id === plan);
    if (!target) throw new Fault(503, "funding_unknown");
    return target.allowance;
  }
  let pendingUpgrades = 0, renewals = 0;
  for (const { revision, nextPlan, upgradePlan, discountedPlan, credits, n } of groups) {
    const upgrade = allowanceFor(revision, upgradePlan);
    pendingUpgrades += upgrade * n;
    renewals += Math.max(credits, allowanceFor(revision, discountedPlan), allowanceFor(revision, nextPlan), upgrade) * n;
  }
  return { pendingUpgrades, renewals };
}

function commitments(s, now) {
  const { pending: orders, recurring } = s.get(
    `SELECT coalesce(sum(o.credits),0) pending,
       coalesce(sum(CASE WHEN o.currency='USD' THEN o.credits ELSE 0 END),0) recurring
     FROM ai_contracts c JOIN orders o ON o.id=c.orderId
     WHERE c.retired=0 AND c.subscription IS NULL AND c.state='pending'`,
  );
  const credits = creditCommitments(s, now);
  const paid = credits.paid + s.get(
    `SELECT coalesce(sum(max(0,g.credits-g.spent)),0) n
     FROM grants g JOIN ai_periods p ON p.grantId=g.id WHERE g.end>?`,
    now,
  ).n;
  const held = heldExposure(s);
  const reserves = subscriptionReserves(s);
  const pending = orders + reserves.pendingUpgrades + credits.pending;
  const committed = pending + paid + held;
  // A verified single-use pass has no future collection or renewal.
  const renewals = (s.prepaidPass===true && s.passSku==='pro' ? 0 : recurring) + reserves.renewals;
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
  const expired = now => sample && now - sample.at > 30000;
  function snapshot(now = Date.now()) {
    const usage = commitments(s, now);
    const cost = settled(s);
    const at = sample?.at ?? null;
    if (!sample || !valid(now) || now < at || expired(now) || !valid(cost) || cost < sample.baseline)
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
    const budgetPath="workspaces/" + workspace + "/budgets/lifetime";
    const [budgetResult,accountResult]=s.prepaidPass?
      await Promise.all([api(budgetPath,management),api("credits",management)]):[await api(budgetPath,management)];
    const {data:budget}=budgetResult;
    if (budget?.workspace_id !== workspace || budget.reset_interval !== null)
      throw new Fault(503, "workspace_budget");
    const limit = usdMicros(budget.limit_usd);
    if (!limit || limit > ceilingMicros) throw new Fault(409, "workspace_budget");
    const { data } = accountResult ?? await api("credits", management);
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
  // Key or offer validation may outlast a successful balance sample. Join
  // an in-flight read or renew an aged sample only. Failed reads clear sample.
  function refreshExpired() {
    return running ?? (expired(Date.now()) ? refresh() : undefined);
  }
  return { refresh, refreshExpired, snapshot, requireCoverage, pending: () => running };
}
