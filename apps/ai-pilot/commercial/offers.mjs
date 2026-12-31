import { Fault } from "../ledger.mjs";
import { commercialPlans, defaultAiBps, previousCommercialPlans, plans, planFor, validAiBps } from "./catalog.mjs";
import { models, originalModels } from "./model-routes.mjs";
import { routeId } from "./live-routes.mjs";
export { models };
const initial = (followWorkspace, edition) => edition.map((p) => ({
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
      concurrency <= (["ultra", "max"].includes(base.id) ? 5 : 3),
  );
  return { ...base, name, available, models: approved, daily, weekly, concurrency, windows:planWindows({...base,daily,weekly}) };
}

export function planWindows(p) {
  const weekly = Math.max(1, (p.weekReset === "period" ? Math.ceil : Math.floor)(p.allowance / 4));
  return [
    ...(p.daily ? [{hours:24,limit:p.daily,code:"daily_limit"}] : []),
    ...(p.version === "ai-v1" && p.id === "plus" ? [{hours:5,limit:Math.max(1,Math.floor(p.allowance/20)),code:"five_hour_limit"}] : []),
    {hours:168,limit:Math.min(weekly,p.weekly ?? weekly),code:"weekly_limit",
      ...(p.weekReset === "period" ? { fixed: true } : {})},
  ];
}

function editionOf(items) {
  if (items?.[0]?.version !== "ai-v2") return plans;
  return previousCommercialPlans.every((p, i) => p.id === items[i]?.id) ? previousCommercialPlans : commercialPlans;
}

function budget(p, aiBps) {
  const allowance = p.amount * aiBps;
  const cap = n => n === null ? null : Math.min(n, allowance);
  const plan = { ...p, aiBps, allowance, daily: cap(p.daily), weekly: cap(p.weekly) };
  return { ...plan, windows: planWindows(plan) };
}

export function commercialUpgrade(items, followWorkspace) {
  if (editionOf(items) === commercialPlans) return;
  const rate = items[0].aiBps ?? defaultAiBps;
  return initial(followWorkspace, commercialPlans).map(p => {
    const old = items.find((x) => x.id === p.id);
    if (!old) return budget(p, rate);
    if (old.version === p.version && old.price) return old;
    const { name, available, models, daily, weekly, concurrency } = old;
    return budget({ ...p, name, available, models, daily, weekly, concurrency }, rate);
  });
}

export function offers({ ledger, get, run, audit, followWorkspace, commercial }) {
  ledger.tx(() => {
    ledger.db.exec(`CREATE TABLE IF NOT EXISTS ai_catalog(revision INTEGER PRIMARY KEY,terms TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ai_rates(revision INTEGER PRIMARY KEY,plan TEXT NOT NULL,price TEXT UNIQUE NOT NULL,amount INTEGER NOT NULL,allowance INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS ai_budget_rates(revision INTEGER PRIMARY KEY REFERENCES ai_catalog(revision),
   aiBps INTEGER NOT NULL CHECK(aiBps BETWEEN 1 AND 10000));
 CREATE INDEX IF NOT EXISTS ai_usage_window ON requests(owner,created);`);
    run("INSERT OR IGNORE INTO ai_catalog VALUES(1,?)", JSON.stringify(initial(followWorkspace, commercial ? commercialPlans : plans)));
  });
  const { rates, read } = catalogReader(get);
  ledger.tx(function migrateCatalog() {
    const current = read();
    const next = commercial && commercialUpgrade(current.plans, followWorkspace);
    if (next) return publishInside("system", current.revision, next, commercialPlans);
    if (current.plans[0].weekReset !== undefined) return;
    const bases = rates(current.revision + 1);
    publishInside("system", current.revision, current.plans.map((item, i) => ({
      ...item, allowance: bases[i].allowance, weekReset: bases[i].weekReset,
    })));
  });
  function publish(actor, expected, items, aiBps) {
    return ledger.tx(() => publishInside(actor, expected, items, undefined, aiBps));
  }
  function publishInside(actor, expected, items, migration, aiBps) {
    const current = read();
    check(current.revision === expected, "stale_catalog");
    const edition = migration ?? editionOf(current.plans);
    check(Array.isArray(items) && items.length === edition.length);
    check(aiBps === undefined || (edition !== plans && validAiBps(aiBps)));
    const bases = rates(expected + 1, false, edition);
    const normalized = items.map((p, i) => {
      const validated = validate(p, bases[i]);
      return aiBps === undefined ? validated : budget(validated, aiBps);
    });
    check(new Set(normalized.map((p) => p.name.toLowerCase())).size === edition.length);
    const revision = expected + 1;
    run("INSERT INTO ai_catalog VALUES(?,?)", revision, JSON.stringify(normalized));
    if (aiBps !== undefined && aiBps !== current.plans[0].aiBps) {
      run("INSERT INTO ai_budget_rates VALUES(?,?)", revision, aiBps);
      audit("ai_budget", String(revision), { actor, previous: current.plans[0].aiBps, aiBps });
    }
    audit("catalog", String(revision), { actor, previous: expected });
    return revision;
  }
  function recordRate(actor, expected, { plan, price, amount, allowance, aiBps }, provider = "paddle") {
    const atomic = (work) => ledger.db.isTransaction ? work() : ledger.tx(work);
    return atomic(() => {
      const current = read();
      check(current.revision === expected, "stale_catalog");
      const p = current.plans.find((x) => x.id === plan);
      if (p?.aiBps && allowance === undefined && Number.isSafeInteger(amount)) allowance = amount * p.aiBps;
      check(
        p &&
          typeof price === "string" &&
          (provider === "dodo" ? /^pdt_[A-Za-z0-9_-]{1,124}$/.test(price) : /^pri_[a-z0-9]{26}$/.test(price)) &&
          Number.isSafeInteger(amount) &&
          amount > 0 &&
          amount <= 99999999 &&
          (aiBps === undefined || aiBps === p.aiBps) &&
          (p.aiBps === undefined || allowance === amount * p.aiBps) &&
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
    check(routeId(model) && (p?.models[0] === "*" || p?.models.includes(model) || (followWorkspace && ledger.passModel?.(g,p,model)===true)), "model_unavailable");
    return p;
  }
  function admit(g, model, amount, now = Date.now()) {
    const p = permitted(g, model);
    check(
      (ledger.inFlight?.(g.owner, g.id) ?? get("SELECT count(*) n FROM requests WHERE owner=? AND state='held'", g.owner).n) < p.concurrency,
      "pending_reconciliation",
    );
    for (const {code,remaining} of windowBalances(g,p,now)) check(amount<=remaining,code);
  }
  function windowBalances(g, p, now = Date.now()) {
    return planWindows(p).map(({hours,limit,code,fixed})=>{
      const span=hours*3600000;
      if (fixed) {
        const start = g.start + Math.floor((now - g.start) / span) * span;
        const end = Math.min(start + span, g.end);
        const through = (time) =>
          BigInt(g.credits) * BigInt(time - g.start) / BigInt(g.end - g.start);
        const share = Number(through(end) - through(start));
        limit = Math.min(limit, Math.max(1, share));
        const { used } = get(
          `SELECT coalesce(sum(CASE WHEN r.state='held' THEN a.held ELSE r.cost END),0) used
           FROM requests r JOIN allocations a ON a.request=r.id AND a.owner=r.owner
           WHERE r.owner=? AND a.grantId=?
             AND (r.state='held' OR (r.state='settled' AND r.created>=?))`,
          g.owner, g.id, start,
        );
        return {
          hours, limit, code, fixed, remaining: Math.max(0, Math.min(limit-used, g.credits-g.spent)),
          nextAt: end < g.end ? end : null,
        };
      }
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
  const hasBudgetRates = get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_budget_rates'");
  function budgetRate(revision) {
    if (!hasBudgetRates) return defaultAiBps;
    const rate = get("SELECT aiBps FROM ai_budget_rates WHERE revision<=? ORDER BY revision DESC LIMIT 1", revision);
    if (!rate) return defaultAiBps;
    check(validAiBps(rate.aiBps));
    return rate.aiBps;
  }
  function rates(revision, legacy = false, edition = plans) {
    const aiBps = edition === plans ? undefined : budgetRate(revision);
    return edition.map(({weekReset, ...terms}) => {
      const p = legacy
        ? { ...terms, allowance: terms.id === "plus" ? 10000000 : terms.allowance }
        : { ...terms, weekReset };
      const row = get(
        `SELECT a.price,a.amount,a.allowance,a.revision FROM ai_rates a LEFT JOIN ai_catalog c ON c.revision=a.revision
         WHERE a.plan=? AND a.revision<=? AND (c.revision IS NULL OR json_extract(c.terms,'$[0].version')=?)
         ORDER BY a.revision DESC LIMIT 1`,
        p.id, revision, p.version,
      );
      if (row) {
        const { price, amount, allowance } = row;
        if (aiBps) check(allowance === amount * budgetRate(row.revision));
        Object.assign(p, { price, amount, allowance });
      }
      return aiBps ? { ...p, aiBps, allowance: p.amount * aiBps } : p;
    });
  }
  function read(revision) {
    const row =
      revision === undefined
        ? get("SELECT * FROM ai_catalog ORDER BY revision DESC LIMIT 1")
        : get("SELECT * FROM ai_catalog WHERE revision=?", revision);
    check(row, "unknown_catalog");
    const items = JSON.parse(row.terms);
    const edition = editionOf(items);
    check(Array.isArray(items) && items.length === edition.length);
    const legacy = edition === plans && items.every((p) => p?.weekReset === undefined);
    const bases = rates(row.revision, legacy, edition);
    return { revision: row.revision, plans: items.map((p, i) => validate(p, bases[i])) };
  }
  return { read, rates };
}
