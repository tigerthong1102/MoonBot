// Keep the provider-facing forecast separate from the customer's original hold.
// A larger observed bill is a reason to stop, not evidence to settle a charge.
export function heldExposure(s) {
  return s.get(
    `SELECT coalesce(sum(max(a.held,coalesce(x.observed,0))),0) n
     FROM requests r JOIN allocations a ON a.owner=r.owner AND a.request=r.id
     LEFT JOIN ai_cost_excess x ON x.owner=r.owner AND x.request=r.id WHERE r.state='held'`,
  ).n;
}

export function rememberExcess(s, owner, request, observed) {
  const alert = s.get(
    `INSERT INTO ai_cost_excess(owner,request,observed)
     SELECT a.owner,a.request,? FROM allocations a JOIN requests r ON r.owner=a.owner AND r.id=a.request
     WHERE a.owner=? AND a.request=? AND r.state='held' AND a.held<?
     ON CONFLICT(owner,request) DO UPDATE SET observed=excluded.observed
       WHERE excluded.observed>ai_cost_excess.observed RETURNING observed`,
    observed, owner, request, observed,
  );
  if (!alert) return;
  s.run("UPDATE ai_controls SET paused=1 WHERE scope='inference'");
  s.audit("cost_overrun", request, { owner, observed });
}

export function initializeRisk(s) {
  s.db.exec(`CREATE TABLE IF NOT EXISTS ai_cost_excess(
    owner TEXT NOT NULL, request TEXT NOT NULL, observed INTEGER NOT NULL CHECK(observed>0),
    PRIMARY KEY(owner,request), FOREIGN KEY(owner,request) REFERENCES requests(owner,id))`);
  if (!s.get("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ai_evidence'")) return;
  for (const row of s.all(
    `SELECT e.owner,e.request,e.reported FROM ai_evidence e
     JOIN requests r ON r.owner=e.owner AND r.id=e.request
     JOIN allocations a ON a.owner=e.owner AND a.request=e.request
     WHERE r.state='held' AND e.reported>a.held`,
  )) rememberExcess(s, row.owner, row.request, row.reported);
}
