export function exposure(s, admin, now = Date.now()) {
  const { n: customers } = s.get("SELECT count(*) n FROM users WHERE id<>?", admin);
  const contracts = s.all(
    `SELECT state,count(*) n FROM ai_contracts WHERE retired=0 AND subscription IS NOT NULL GROUP BY state ORDER BY state`,
  );
  const plans = s.all(
    `SELECT p.plan,count(DISTINCT c.owner) customers,
    count(DISTINCT CASE WHEN c.state='active' AND p.frozen=0 AND coalesce(o.paused,0)=0 THEN c.owner END) active,
    count(DISTINCT CASE WHEN c.state='active' AND c.renew=0 AND c.scheduledAction='cancel' THEN c.owner END) ending,
    count(DISTINCT CASE WHEN p.frozen=1 OR o.paused=1 OR c.state='paused' THEN c.owner END) suspended,
    sum(max(0,g.credits-g.spent)) outstanding
    FROM grants g JOIN ai_periods p ON p.grantId=g.id JOIN ai_contracts c ON c.orderId=g.orderId
    LEFT JOIN ai_controls o ON o.scope='owner:'||g.owner
    WHERE g.start<=? AND g.end>? AND c.retired=0 GROUP BY p.plan ORDER BY p.plan`,
    now,
    now,
  );
  const usage = s.get(
    `SELECT
    coalesce(sum(CASE WHEN r.state='held' THEN max(a.held,coalesce(x.observed,0)) ELSE 0 END),0) reserved,
    coalesce(sum(CASE WHEN r.state='settled' AND r.created>=? THEN r.cost ELSE 0 END),0) recent,
    coalesce(sum(CASE WHEN r.state='held' AND r.created<? THEN 1 ELSE 0 END),0) overdue,
    coalesce(sum(CASE WHEN r.state='held' AND e.generation IS NULL AND r.created<? THEN 1 ELSE 0 END),0) missing,
    coalesce(sum(CASE WHEN (r.state='settled' AND r.cost>a.held) OR (r.state='held' AND x.observed>a.held) THEN 1 ELSE 0 END),0) overruns
    FROM requests r JOIN allocations a ON a.owner=r.owner AND a.request=r.id LEFT JOIN ai_evidence e ON e.owner=r.owner AND e.request=r.id
    LEFT JOIN ai_cost_excess x ON x.owner=r.owner AND x.request=r.id`,
    now - 86400000,
    now - 300000,
    now - 300000,
  );
  const funding = plans.reduce((n, p) => n + p.outstanding, usage.reserved);
  const failures = s.all(
    `SELECT resource, max(occurred) lastFailure,count(*) events FROM ai_events WHERE kind='transaction.payment_failed' GROUP BY resource ORDER BY lastFailure DESC LIMIT 50`,
  );
  const coverage = s.funding?.snapshot(now);
  return { customers, contracts, plans, usage, funding, failures, [s.environment]: coverage };
}
