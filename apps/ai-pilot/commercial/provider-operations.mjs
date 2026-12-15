import { sandboxFunding, providerAmounts } from "./funding.mjs";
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

export function providerFunding(s, api, management, workspace, prepaid) {
  return sandboxFunding(s, async () => {
    const limit = await stagingBudget(api, management, workspace);
    try {
      const { data } = await api("credits", management);
      return { limit, ...providerAmounts(data) };
    } catch (error) {
      // Only a scoped-key denial can use an independent, time-limited prepaid declaration.
      if (error?.message === "router_403" && prepaid?.workspace === workspace)
        return { limit, credits: null, prepaid };
    }
    return { limit, credits: null };
  }, workspace);
}

// Generation details can lag the completion by minutes.
const retrySeconds = [15, 30, 30, 30, 60, 240, 1440, 3600];

export function providerOperations(s, reconcile) {
  s.db
    .exec(`CREATE TABLE IF NOT EXISTS ai_retries(owner TEXT,request TEXT,attempts INTEGER NOT NULL,nextAt INTEGER NOT NULL,
 PRIMARY KEY(owner,request),FOREIGN KEY(owner,request) REFERENCES ai_evidence(owner,request));`);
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
  return { drain };
}
