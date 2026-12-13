import { Fault } from "../ledger.mjs";
import { plans, planFor } from "./catalog.mjs";

export const models = Object.freeze(["openai/gpt-4.1-nano", "openai/gpt-4.1-mini"]);
const initial = plans.map((p) => ({ ...p, available: true, models, daily: null, weekly: null, concurrency: 1 }));
function check(ok, code = "invalid_catalog") {
  if (!ok) throw new Fault(409, code);
}
function validate(p, i) {
  const base = plans[i];
  check(base && p && typeof p === "object" && Object.entries(base).every(([k, v]) => k === "name" || p[k] === v));
  const { name, available, models: approved, daily, weekly, concurrency } = p;
  const limit = (n) => n === null || (Number.isSafeInteger(n) && n > 0 && n <= base.allowance);
  check(
    typeof name === "string" &&
      name === name.trim() &&
      name.length > 0 &&
      name.length <= 60 &&
      typeof available === "boolean" &&
      Array.isArray(approved) &&
      approved.length > 0 &&
      approved.every((m) => models.includes(m)) &&
      new Set(approved).size === approved.length &&
      limit(daily) &&
      limit(weekly) &&
      (!weekly || !daily || weekly >= daily) &&
      Number.isSafeInteger(concurrency) &&
      concurrency >= 1 &&
      concurrency <= 3,
  );
  return { ...base, name, available, models: approved, daily, weekly, concurrency };
}

export function offers({ ledger, get, run, audit }) {
  ledger.tx(() => {
    ledger.db.exec(`CREATE TABLE IF NOT EXISTS ai_catalog(revision INTEGER PRIMARY KEY,terms TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS ai_usage_window ON requests(owner,created);`);
    if (
      !ledger.db
        .prepare("PRAGMA table_info(ai_contracts)")
        .all()
        .some((col) => col.name === "revision")
    )
      ledger.db.exec("ALTER TABLE ai_contracts ADD COLUMN revision INTEGER NOT NULL DEFAULT 1");
    run("INSERT OR IGNORE INTO ai_catalog VALUES(1,?)", JSON.stringify(initial));
  });
  function read(revision) {
    const row =
      revision === undefined
        ? get("SELECT * FROM ai_catalog ORDER BY revision DESC LIMIT 1")
        : get("SELECT * FROM ai_catalog WHERE revision=?", revision);
    check(row, "unknown_catalog");
    const items = JSON.parse(row.terms);
    check(Array.isArray(items) && items.length === plans.length);
    return { revision: row.revision, plans: items.map(validate) };
  }
  function publish(actor, expected, items) {
    return ledger.tx(() => {
      check(read().revision === expected, "stale_catalog");
      check(Array.isArray(items) && items.length === plans.length);
      const normalized = items.map(validate);
      check(new Set(normalized.map((p) => p.name.toLowerCase())).size === plans.length);
      const revision = expected + 1;
      run("INSERT INTO ai_catalog VALUES(?,?)", revision, JSON.stringify(normalized));
      audit("catalog", String(revision), { actor, previous: expected });
      return revision;
    });
  }
  function sale(plan, expected) {
    const latest = read();
    check(latest.revision === expected, "stale_catalog");
    check(latest.plans.find((p) => p.id === planFor(plan).id)?.available, "sale_paused");
    return latest.revision;
  }
  function permitted(g, model) {
    const p = read(g.revision).plans.find((x) => x.id === g.plan);
    check(p?.models.includes(model), "model_unavailable");
    return p;
  }
  function admit(g, model, amount) {
    const p = permitted(g, model);
    check(
      get("SELECT count(*) n FROM requests WHERE owner=? AND state='held'", g.owner).n < p.concurrency,
      "pending_reconciliation",
    );
    for (const [days, limit] of [
      [1, p.daily],
      [7, p.weekly],
    ]) {
      if (limit === null) continue;
      const used = get(
        `SELECT coalesce(sum(CASE WHEN r.state='held' THEN a.held ELSE r.cost END),0) n
 FROM requests r JOIN allocations a ON a.request=r.id AND a.owner=r.owner
 WHERE r.owner=? AND a.grantId=? AND r.created>? AND r.state IN ('held','settled')`,
        g.owner,
        g.id,
        Date.now() - days * 86400000,
      ).n;
      check(used + amount <= limit, days === 1 ? "daily_limit" : "weekly_limit");
    }
  }
  return { read, publish, sale, permitted, admit };
}
