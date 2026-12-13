import { Fault } from "../ledger.mjs";
import { settled, usdMicros } from "./funding.mjs";

// Protect one further payment for each renewing subscription. Use the last
// paid allowance until a downgrade actually settles, and the pinned catalog
// for a scheduled increase. This forecast never creates a grant.
function renewalReserve(s) {
  const groups = s.all(
    `SELECT c.revision,c.nextPlan,g.credits,count(*) n FROM ai_contracts c
     JOIN orders o ON o.id=c.orderId JOIN grants g ON g.orderId=c.orderId
     WHERE c.retired=0 AND c.subscription IS NOT NULL AND o.currency='USD'
       AND (c.renew=1 OR c.state IN ('pending','past_due'))
       AND g.start=(SELECT max(start) FROM grants WHERE orderId=c.orderId AND end IS NOT NULL)
     GROUP BY c.revision,c.nextPlan,g.credits`,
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

// Quotes use the order's pinned allowance. Once paid, its grant takes over in
// the same transaction. Held costs are included in spent, even past expiry.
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
  const held = s.get(
    `SELECT coalesce(sum(a.held),0) n FROM requests r JOIN allocations a ON a.owner=r.owner AND a.request=r.id
     WHERE r.state='held'`,
  ).n;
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

  s.db.exec(`CREATE TABLE IF NOT EXISTS ai_funding_history(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), workspace TEXT NOT NULL,
    external INTEGER NOT NULL, observed INTEGER NOT NULL)`);
  function remember(used) {
    return s.ledger.tx(() => {
      // Never forget charges predating the ledger. Ignore amounts that can
      // already be explained by local settlement or an outstanding hold.
      const external = Math.max(0, used - settled(s) - commitments(s, Date.now()).held);
      const history = s.get(
        `INSERT INTO ai_funding_history VALUES(1,?,?,?)
         ON CONFLICT(singleton) DO UPDATE SET external=max(external,excluded.external),
         observed=max(observed,excluded.observed) WHERE workspace=excluded.workspace
         RETURNING external,observed`, workspace, external, used,
      );
      if (!history) throw new Fault(409, "workspace_budget");
      return history;
    });
  }

  let sample, running, previous;
  function snapshot(now = Date.now()) {
    const usage = commitments(s, now);
    const cost = settled(s);
    const at = sample?.at ?? null;
    if (!sample || !valid(now) || now < at || now - at > 30000 || !valid(cost) || cost < sample.baseline)
      return { ...usage, at, status: "unknown", capacity: null, headroom: null, shortfall: null };

    // Count all historical account usage against the workspace. A settlement
    // racing the provider read must also reduce the cached balance immediately.
    const debit = Math.max(cost + sample.external, sample.observed, sample.used + (cost - sample.baseline));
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
    const credits = usdMicros(data?.total_credits);
    const used = usdMicros(data?.total_usage, true);
    sample = { at, baseline, limit, credits, used, ...remember(used) };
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
  return { refresh, snapshot, requireCoverage };
}
