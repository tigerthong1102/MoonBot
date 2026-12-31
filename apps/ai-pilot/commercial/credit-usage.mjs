import { Fault } from "../ledger.mjs";

const present = (s, table) => s.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", table);
const valid = n => Number.isSafeInteger(n) && n >= 0;

export function creditCommitments(s, now) {
  const orders = present(s, "credit_orders"), lots = present(s, "credit_lots");
  if (!orders && !lots) return { pending: 0, paid: 0 };
  if (!orders || !lots) throw new Fault(503, "funding_unknown");
  // A frozen lot is still an obligation until its disposition is confirmed.
  const { pending, paid, invalid } = s.get(
    `SELECT
       coalesce(sum(CASE WHEN o.state IN ('pending','review') AND l.id IS NULL THEN o.credits ELSE 0 END),0) pending,
       coalesce(sum(CASE WHEN l.end>? THEN l.credits-l.spent ELSE 0 END),0) paid,
       count(CASE WHEN o.state IS NULL OR o.state NOT IN ('pending','paid','review','expired')
         OR typeof(o.credits)<>'integer' OR o.credits<=0 OR (o.state='paid' AND l.id IS NULL)
         OR (l.id IS NOT NULL AND (o.state NOT IN ('paid','review') OR o.owner IS NOT l.owner
           OR o.payment IS NOT l.payment OR l.credits IS NOT o.credits OR typeof(l.end)<>'integer'
           OR l.end<=l.start OR typeof(l.spent)<>'integer' OR l.spent<0 OR l.spent>l.credits)) THEN 1 END) invalid
       FROM credit_orders o LEFT JOIN credit_lots l ON l.id=o.id`, now,
  );
  if (invalid || !valid(pending) || !valid(paid) ||
      s.get("SELECT 1 FROM credit_lots l WHERE NOT EXISTS(SELECT 1 FROM credit_orders o WHERE o.id=l.id) LIMIT 1"))
    throw new Fault(503, "funding_unknown");
  return { pending, paid };
}

export function creditOnKey(s, g) {
  if (!present(s, "credit_spend")) return 0;
  const { used } = s.get(
    "SELECT coalesce(sum(coalesce(used,held)),0) used FROM credit_spend WHERE grantId=? AND owner=?", g.id, g.owner,
  );
  if (!valid(used) || !valid(used + g.spent)) throw new Fault(409, "key_review");
  return used;
}

// Run inside the same transaction as the ledger settlement, including recovery
// after a restart with new credit spending disabled. The request records the full
// provider cost. Only the weekly portion belongs to the subscription grant.
export function settleInference(s, owner, id, generation, cost, tokens) {
  if (!s.db.isTransaction || !valid(cost)) throw new Fault(409, "pending_reconciliation");
  if (present(s, "credit_spend")) {
    const parts = s.all(
      `SELECT c.*,a.held AS total FROM credit_spend c
       JOIN allocations a ON a.owner=c.owner AND a.request=c.request AND a.grantId=c.grantId
       WHERE c.owner=? AND c.request=? AND c.used IS NULL ORDER BY c.position`, owner, id,
    );
    if (parts.length) {
      const { total, grantId } = parts[0];
      const extra = parts.reduce((n, row) => n + row.held, 0);
      const state = s.get("SELECT state FROM requests WHERE owner=? AND id=?", owner, id);
      if (!valid(total) || !valid(extra) || extra > total || cost > total || state?.state !== "held" ||
          s.get("SELECT 1 FROM ai_cost_excess WHERE owner=? AND request=?", owner, id))
        throw new Fault(409, "pending_reconciliation");
      let left = Math.max(0, cost - (total - extra));
      const release = extra - left;
      for (const row of parts) {
        const used = Math.min(left, row.held);
        if (row.grantId !== grantId || !valid(row.held) ||
            s.run(`UPDATE credit_lots SET spent=spent-? WHERE id=? AND owner=? AND payment=?
                    AND spent>=? AND spent<=credits`, row.held - used, row.lotId, owner, row.payment, row.held).changes !== 1 ||
            s.run(`UPDATE credit_spend SET used=? WHERE owner=? AND request=? AND lotId=? AND used IS NULL`,
              used, owner, id, row.lotId).changes !== 1)
          throw new Fault(409, "pending_reconciliation");
        left -= used;
      }
      // The common ledger releases total held minus actual cost. Restore the
      // credit-funded part of that release so it is never returned twice.
      if (left || s.run("UPDATE grants SET spent=spent+? WHERE id=? AND owner=?", release, grantId, owner).changes !== 1)
        throw new Fault(409, "pending_reconciliation");
    }
  }
  s.ledger.settleInTransaction(owner, id, generation, cost, tokens, false);
}
