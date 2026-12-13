import { requireState as check } from "./periods.mjs";

export async function stagingBudget(api, management, workspace) {
  const { data } = await api("workspaces/" + workspace + "/budgets/lifetime", management);
  check(
    data?.workspace_id === workspace &&
      data.reset_interval === null &&
      Number.isFinite(data.limit_usd) &&
      data.limit_usd > 0 &&
      data.limit_usd <= 1,
    "workspace_budget",
  );
  return data.limit_usd;
}

// Generation details can lag the completion by minutes. Keep a bounded eight
// read attempts, with more frequent checks during the first three minutes.
const retrySeconds = [15, 30, 30, 30, 60, 240, 1440, 3600];

export function providerOperations(s, api, management, workspace, reconcile) {
  s.db
    .exec(`CREATE TABLE IF NOT EXISTS ai_retries(owner TEXT,request TEXT,attempts INTEGER NOT NULL,nextAt INTEGER NOT NULL,
 PRIMARY KEY(owner,request),FOREIGN KEY(owner,request) REFERENCES ai_evidence(owner,request));`);
  async function funding() {
    const limit = await stagingBudget(api, management, workspace);
    let status = "unknown";
    try {
      const { data } = await api("credits", management);
      const { total_credits: total, total_usage: usage } = data;
      if (Number.isFinite(total) && Number.isFinite(usage) && total >= 0 && usage >= 0)
        status = total - usage >= limit ? "funded" : "low";
    } catch {
      /* A workspace-scoped key may not read aggregate account credits. */
    }
    return { limit, status, at: Date.now() };
  }
  let running = false;
  async function drain() {
    if (running) return;
    const now = Date.now();
    const row = s.ledger.tx(() => {
      const candidate = s.get(
        `SELECT e.owner,e.request,coalesce(q.attempts,0) n
     FROM ai_evidence e JOIN requests r ON r.owner=e.owner AND r.id=e.request
     LEFT JOIN ai_retries q ON q.owner=e.owner AND q.request=e.request
     WHERE r.state='held' AND r.created<=? AND coalesce(q.nextAt,0)<=? AND coalesce(q.attempts,0)<8
     ORDER BY r.created LIMIT 1`,
        now - 8000,
        now,
      );
      if (candidate)
        s.run(
          "INSERT OR REPLACE INTO ai_retries VALUES(?,?,?,?)",
          candidate.owner,
          candidate.request,
          candidate.n + 1,
          now + 1000 * retrySeconds[candidate.n],
        );
      return candidate;
    });
    if (!row) return;
    running = true;
    try {
      await reconcile(row.owner, row.request);
      s.audit("generation_settled", row.request, { attempt: row.n + 1 });
    } catch {
      if (row.n === 7) s.audit("generation_review", row.request, { attempt: 8 });
    } finally {
      running = false;
    }
  }
  return { funding, drain };
}
