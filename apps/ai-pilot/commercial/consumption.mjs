import { settledUsage } from "../account-usage.mjs";
import {kenPlanning} from "./ken.mjs";
import { spendable, enabledModels, windowsFor } from "./allowance.mjs";
import { requireState as check } from "./periods.mjs";

export function bindIssuer(s, origin) {
  check(new URL(origin).protocol === "https:" && new URL(origin).origin === origin, "identity_origin");
  s.ledger.tx(() => {
    s.db.exec(
      "CREATE TABLE IF NOT EXISTS ai_issuer(singleton INTEGER PRIMARY KEY CHECK(singleton=1),origin TEXT NOT NULL)",
    );
    s.run("INSERT OR IGNORE INTO ai_issuer VALUES(1,?)", origin);
    check(s.get("SELECT origin FROM ai_issuer").origin === origin, "issuer_changed");
  });
}

// Only expose existing paid features to the verified mobile account. No catalog or purchase URLs.
export function consumption(s, ai, owners) {
  function usage(owner) {
    if (!owners.includes(owner)) return undefined;
    const g = s.current(owner);
    if (!g) return undefined;
    s.ledger.requireOpen(owner);
    const p = s.catalog.read(g.revision).plans.find((plan) => plan.id === g.plan);
    const available = enabledModels(s, p.models);
    const windows=windowsFor(s,g);
    let canRestore = false;
    try {
      canRestore = s.active(owner).id === g.id;
    } catch (error) {
      if (!["service_paused", "no_active_period"].includes(error.message)) throw error;
    }
    return {
      canRestore,
      period: g.id,
      name: p.name,
      end: g.end,
      allowance: g.credits,
      noticeAt: s.noticeAt(g),
      used: g.spent - g.pending,
      pending: g.pending,
      remaining: Math.max(0, g.credits - g.spent),
      windows,
      spendable: spendable(s, g, available,windows),
      models: available,
      active: available.length > 0 && g.state === "active" && !g.frozen && g.spent < Math.min(g.ceiling ?? g.credits, g.credits),
    };
  }
  async function draft(owner, body, authorize) {
    const grant = s.active(owner);
    check(owners.includes(owner) && body.period === grant.id && body.account === owner, "period_changed");
    const current = async () => {
      await authorize();
      check(s.active(owner).id === grant.id, "period_changed");
    };
    const result = await ai.draft(owner, { id: body.id, text: body.text, model: body.model }, current);
    await current();
    return { account: owner, id: body.id, ...result, commercial: usage(owner) };
  }
  async function work(owner, body, authorize) {
    check(owners.includes(owner) && body.account === owner, "account_changed");
    const result = await ai.work(owner, body, authorize);
    await authorize();
    return { ...result, account: owner, task: body.task, commercial: usage(owner) };
  }
  function accountReport(owner) {
    const read = () => {
      const commercial = usage(owner);
      return { commercial, breakdown:commercial ? [settledUsage(s.db,owner,commercial.period)] : [] };
    };
    return s.db.isTransaction ? read() : s.ledger.tx(read);
  }
  function shopActive(owner) {
    if (!owners.includes(owner)) return false;
    try { s.ledger.requireOpen(owner); return !!s.active(owner); }
    catch { return false; }
  }
  return { usage, accountReport, draft, work, shopActive, ken:kenPlanning(s,ai,usage) };
}
