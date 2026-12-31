import { creditOnKey } from "../../apps/ai-pilot/commercial/credit-usage.mjs";
import { acceptedTerms } from "../../apps/ai-pilot/commercial/managed-terms.mjs";
import { requireState as check } from "../../apps/ai-pilot/commercial/periods.mjs";
import { expiresAt } from "./credit-policy.mjs";

const off = () => false;
const safe = n => Number.isSafeInteger(n) && n >= 0;

// All three decisions are synchronous, server-owned, and checked again inside
// admission. A larger local cap alone is never evidence of provider capacity.
export function creditSpend(s, { enabled = off, optedIn = off, verifiedCap = off } = {}) {
  check(s.environment === "live" && !s.prepaidPass, "credit_config");
  s.ledger.tx(() => {
    s.db.exec(`CREATE TABLE IF NOT EXISTS credit_spend(
      owner TEXT NOT NULL, request TEXT NOT NULL, grantId TEXT NOT NULL,
      lotId TEXT NOT NULL REFERENCES credit_lots(id), payment TEXT NOT NULL, position INTEGER NOT NULL,
      held INTEGER NOT NULL CHECK(held>0), used INTEGER CHECK(used>=0 AND used<=held),
      PRIMARY KEY(owner,request,lotId), UNIQUE(owner,request,position),
      FOREIGN KEY(owner,request,grantId) REFERENCES allocations(owner,request,grantId));
      CREATE INDEX IF NOT EXISTS credit_spend_grant ON credit_spend(grantId,owner);`);
  });

  function capMatches(g, k) {
    if (!k || k.grantId !== g.id || k.state !== "ready" || !safe(k.cap) || !safe(g.credits)) return false;
    const extra = creditOnKey(s, g);
    if (k.cap === g.credits) return extra === 0;
    const { grantId, hash, name, workspace, cap, state } = k;
    return k.cap > g.credits && extra <= k.cap - g.credits &&
      /^[a-f0-9]{64}$/.test(hash) && !!workspace &&
      verifiedCap(g, { grantId, hash, name, workspace, cap, state }) === cap;
  }

  function allowance(g, now, verified) {
    if (s.monthlyChat !== true || s.prepaidPass || enabled() !== true || optedIn(g.owner, g) !== true ||
        g.state !== "active" || g.frozen || g.pending || g.ceiling != null || !(g.start <= now && now < g.end) ||
        !acceptedTerms(s, g.owner)) return;
    const c = s.contract(g.owner);
    if (!c?.subscription || c.currency !== "USD" || c.phase !== "paid" || c.orderId !== g.orderId ||
        c.retired || c.state !== "active" || !g.payment) return;
    const plan = s.catalog.read(g.revision).plans.find(p => p.id === g.plan);
    if (plan?.version !== "ai-v2" || plan.weekReset !== "period" || plan.concurrency !== 1 || plan.daily || plan.weekly) return;
    const k = s.get("SELECT grantId,hash,name,workspace,cap,state FROM ai_keys WHERE grantId=?", g.id);
    if (!k || (verified && ["grantId","hash","name","workspace","cap","state"].some(key => verified[key] !== k[key])) ||
        k.cap <= g.credits || !capMatches(g, k)) return;
    const capacity = k.cap - g.credits - creditOnKey(s, g);
    if (!safe(capacity) || !capacity) return;
    const [week] = s.catalog.windowBalances(g, plan, now);
    if (!week?.fixed || !safe(week.remaining)) return;
    const lots = s.all(
      `SELECT l.*,o.cents FROM credit_lots l JOIN credit_orders o ON o.id=l.id AND o.owner=l.owner
         AND o.payment=l.payment AND o.credits=l.credits AND o.state='paid' AND o.revision='extra-v2'
       WHERE l.owner=? AND l.frozen=0 AND l.start<=? AND l.end>? AND l.credits>l.spent
         AND NOT EXISTS(SELECT 1 FROM credit_notices n WHERE n.payment=l.payment AND n.held<>0)
       ORDER BY l.end,l.start,l.id LIMIT 64`, g.owner, now, now,
    );
    let available = 0;
    for (const lot of lots) {
      check(safe(lot.spent) && safe(lot.credits) && safe(lot.cents) && lot.cents >= 1000 &&
        lot.cents * 8000 === lot.credits && lot.end === expiresAt(lot.start), "credit_review");
      available += Math.min(capacity - available, lot.credits - lot.spent);
    }
    return { available, lots, weekly: week.remaining };
  }

  function available(g) {
    return allowance(g, Date.now())?.available ?? 0;
  }

  function split(g, amount, now, key) {
    if (!key || !safe(amount) || !amount) return;
    const result = allowance(g, now, key);
    if (!result || amount <= result.weekly) return;
    const extra = amount - result.weekly;
    check(extra <= result.available, "weekly_limit");
    return { extra, lots: result.lots };
  }

  function hold(g, id, { extra, lots }) {
    check(s.db.isTransaction && safe(extra) && extra > 0, "credit_review");
    let left = extra, position = 0;
    for (const lot of lots) {
      const held = Math.min(left, lot.credits - lot.spent);
      check(s.run(`UPDATE credit_lots SET spent=spent+? WHERE id=? AND owner=? AND payment=? AND frozen=0
        AND spent=? AND credits-spent>=?`, held, lot.id, g.owner, lot.payment, lot.spent, held).changes === 1, "credit_review");
      s.run("INSERT INTO credit_spend(owner,request,grantId,lotId,payment,position,held) VALUES(?,?,?,?,?,?,?)",
        g.owner, id, g.id, lot.id, lot.payment, position++, held);
      left -= held;
      if (!left) break;
    }
    check(left === 0, "credit_review");
  }

  return { available, capMatches, split, hold };
}
