import { Fault } from "../ledger.mjs";
import { plans, planFor } from "./catalog.mjs";
import { models, originalModels } from "./model-routes.mjs";
import { routeId } from "./live-routes.mjs";
export { models };
const initial = (followWorkspace) => plans.map((p) => ({
  ...p, available: true, models: followWorkspace ? ["*"] : originalModels, daily: null, weekly: null, concurrency: 1,
}));
function check(ok, code = "invalid_catalog") {
  if (!ok) throw new Fault(409, code);
}
function validate(p, base) {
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
      ((approved.length === 1 && approved[0] === "*") || approved.every(routeId)) &&
      new Set(approved).size === approved.length &&
      limit(daily) &&
      limit(weekly) &&
      (!weekly || !daily || weekly >= daily) &&
      Number.isSafeInteger(concurrency) &&
      concurrency >= 1 &&
      concurrency <= 3,
  );
  return { ...base, name, available, models: approved, daily, weekly, concurrency, windows:planWindows({...base,daily,weekly}) };
}

export function planWindows(p) {
  const weekly = Math.max(1, Math.floor(p.allowance / 4));
  return [
    ...(p.daily ? [{hours:24,limit:p.daily,code:"daily_limit"}] : []),
    ...(p.id==="plus" ? [{hours:5,limit:Math.max(1,Math.floor(p.allowance/20)),code:"five_hour_limit"}] : []),
    {hours:168,limit:Math.min(weekly,p.weekly ?? weekly),code:"weekly_limit"},
  ];
}

export function offers({ ledger, get, run, audit, followWorkspace }) {
  ledger.tx(() => {
    ledger.db.exec(`CREATE TABLE IF NOT EXISTS ai_catalog(revision INTEGER PRIMARY KEY,terms TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ai_rates(revision INTEGER PRIMARY KEY,plan TEXT NOT NULL,price TEXT UNIQUE NOT NULL,amount INTEGER NOT NULL,allowance INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS ai_usage_window ON requests(owner,created);`);
    run("INSERT OR IGNORE INTO ai_catalog VALUES(1,?)", JSON.stringify(initial(followWorkspace)));
  });
  const { rates, read } = catalogReader(get);
  function publish(actor, expected, items) {
    return ledger.tx(() => publishInside(actor, expected, items));
  }
  function publishInside(actor, expected, items) {
    check(read().revision === expected, "stale_catalog");
    check(Array.isArray(items) && items.length === plans.length);
    const bases = rates(expected + 1);
    const normalized = items.map((p, i) => validate(p, bases[i]));
    check(new Set(normalized.map((p) => p.name.toLowerCase())).size === plans.length);
    const revision = expected + 1;
    run("INSERT INTO ai_catalog VALUES(?,?)", revision, JSON.stringify(normalized));
    audit("catalog", String(revision), { actor, previous: expected });
    return revision;
  }
  // Called only after Paddle confirms the new price against the existing product.
  function recordRate(actor, expected, { plan, price, amount, allowance }) {
    const atomic = (work) => ledger.db.isTransaction ? work() : ledger.tx(work);
    return atomic(() => {
      const current = read();
      check(current.revision === expected, "stale_catalog");
      const p = current.plans.find((x) => x.id === plan);
      check(
        p &&
          typeof price === "string" &&
          /^pri_[a-z0-9]{26}$/.test(price) &&
          Number.isSafeInteger(amount) &&
          amount > 0 &&
          amount <= 99999999 &&
          Number.isSafeInteger(allowance) &&
          allowance > 0 &&
          allowance <= amount * 10000,
      );
      check(!get("SELECT 1 FROM ai_rates WHERE price=?", price), "price_reused");
      run("INSERT INTO ai_rates VALUES(?,?,?,?,?)", expected + 1, plan, price, amount, allowance);
      const before = { amount: p.amount, allowance: p.allowance };
      Object.assign(p, { price, amount, allowance });
      const revision = publishInside(actor, expected, current.plans);
      audit("rate", plan, { actor, revision, price, before, amount, allowance });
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
    check(routeId(model) && (p?.models[0] === "*" || p?.models.includes(model)), "model_unavailable");
    return p;
  }
  function admit(g, model, amount) {
    const p = permitted(g, model);
    check(
      get("SELECT count(*) n FROM requests WHERE owner=? AND state='held'", g.owner).n < p.concurrency,
      "pending_reconciliation",
    );
    for (const {code,remaining} of windowBalances(g,p)) check(amount<=remaining,code);
  }
  function windowBalances(g,p) {
    const now=Date.now();
    return planWindows(p).map(({hours,limit,code})=>{
      const span=hours*3600000;
      const {used,first}=get(
        `WITH charges AS (
           SELECT r.created, CASE WHEN r.state='held' THEN a.held ELSE r.cost END AS amount,
             CASE WHEN r.state='settled' THEN r.cost ELSE 0 END AS released
           FROM requests r JOIN allocations a ON a.request=r.id AND a.owner=r.owner
           WHERE r.owner=? AND a.grantId=?
           AND (r.state='held' OR (r.created>? AND r.state='settled'))
         ), balances AS (
           SELECT created,released,sum(amount) OVER () AS total,
             sum(released) OVER (ORDER BY created) AS expired FROM charges
         )
         SELECT coalesce(max(total),0) used,
           min(CASE WHEN released>0 AND total-expired<? THEN created END) first FROM balances`,
        g.owner,g.id,now-span,limit,
      );
      return {hours,limit,code,remaining:Math.max(0,limit-used),nextAt:first===null || first+span>=g.end ? null : first+span};
    });
  }
  return { read, publish, sale, permitted, admit, recordRate, windowBalances };
}

export function catalogReader(get) {
  function rates(revision) {
    return plans.map((p) => {
      const row = get(
        "SELECT price,amount,allowance FROM ai_rates WHERE plan=? AND revision<=? ORDER BY revision DESC LIMIT 1",
        p.id,
        revision,
      );
      return row ? { ...p, ...row } : p;
    });
  }
  function read(revision) {
    const row =
      revision === undefined
        ? get("SELECT * FROM ai_catalog ORDER BY revision DESC LIMIT 1")
        : get("SELECT * FROM ai_catalog WHERE revision=?", revision);
    check(row, "unknown_catalog");
    const items = JSON.parse(row.terms);
    check(Array.isArray(items) && items.length === plans.length);
    const bases = rates(row.revision);
    return { revision: row.revision, plans: items.map((p, i) => validate(p, bases[i])) };
  }
  return { read, rates };
}
