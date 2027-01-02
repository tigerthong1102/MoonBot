import { randomUUID } from "node:crypto";
import { Fault } from "../ledger.mjs";
import { validAiBps } from "./catalog.mjs";

function check(ok) {
  if (!ok) throw new Fault(409, "upgrade_review");
}

export function upgradeCarryUsed(g, target, amount) {
  check(Number.isSafeInteger(g.credits) && g.credits > 0 && Number.isSafeInteger(g.spent) && g.spent >= 0 &&
    validAiBps(target?.aiBps) && Number.isSafeInteger(target.allowance) &&
    Number.isSafeInteger(amount) && amount > 0 && Number.isSafeInteger(amount * target.aiBps));
  return Math.max(0, target.allowance - Math.max(0, g.credits - g.spent) - amount * target.aiBps);
}

function hasHeldFundingSource(s, g) {
  return s.get(
    `WITH RECURSIVE sources(id,payment) AS (
       VALUES(?,?)
       UNION
       SELECT prior.id,prior.payment FROM sources src
       JOIN ai_paid_upgrades u ON u.grantId=src.id AND u.payment=src.payment
       JOIN hosted_upgrades q ON q.payment=u.payment AND q.grantId=u.previousGrantId AND q.amount=u.amount
       JOIN grants prior ON prior.id=u.previousGrantId AND prior.orderId=q.orderId
       JOIN ai_periods p ON p.grantId=prior.id
       WHERE q.orderId=? AND q.state='paid' AND q.credit>0 AND prior.owner=? AND p.frozen=1
     )
     SELECT 1 FROM sources JOIN ai_adjustment_holds USING(payment)
     WHERE NOT EXISTS (
       SELECT 1 FROM ai_history h JOIN sources s ON s.payment=h.subject
       WHERE h.action='hold' AND coalesce(h.detail,'') NOT IN (?,?)
     ) LIMIT 1`,
    g.id, g.payment, g.orderId, g.owner, JSON.stringify("provider_adjustment"), JSON.stringify("prior_adjustment"),
  );
}

export function applyPaidUpgrade(s, adjustment) {
  if (!s.db.isTransaction) return s.ledger.tx(() => applyPaidUpgrade(s, adjustment));
  const { grantId, payment, subscription, plan, amount, tax, start, end, carryUsed = 0 } = adjustment;
  check(typeof grantId === "string" && typeof payment === "string" && /^\S{1,256}$/.test(payment) &&
    typeof subscription === "string" && subscription && Number.isSafeInteger(tax) && tax >= 0 &&
    Number.isSafeInteger(start) && Number.isSafeInteger(end) && Number.isSafeInteger(carryUsed));
  const prior = s.get(
    `SELECT g.id,g.start,coalesce(next.previousEnd,g.end) AS end,p.plan,p.tax,c.subscription,
       u.previousGrantId,u.amount,u.carryUsed
     FROM grants g JOIN ai_periods p ON p.grantId=g.id JOIN ai_contracts c ON c.orderId=g.orderId
     LEFT JOIN ai_paid_upgrades u ON u.grantId=g.id
     LEFT JOIN ai_paid_upgrades next ON next.previousGrantId=g.id WHERE g.payment=?`, payment,
  );
  if (prior) {
    check(prior.previousGrantId === grantId && prior.subscription === subscription && prior.plan === plan &&
      prior.start === start && prior.end === end && prior.amount === amount && prior.tax === tax &&
      prior.carryUsed === carryUsed);
    return prior.id;
  }

  const now = Date.now();
  check(start <= now && now < end);
  const previous = s.get("SELECT owner,end FROM grants WHERE id=?", grantId);
  // A verified hosted charge can settle after the original period has
  // elapsed. Preserve that boundary, never bridge the gap with free usage.
  if (previous && start >= previous.end) {
    check(s.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hosted_upgrades'") &&
      s.get(`SELECT 1 FROM hosted_upgrades WHERE grantId=? AND state='paid' AND payment=? AND plan=?
        AND amount=? AND tax=? AND linkPayment<>'' AND 'dodo:'||linkPayment=payment AND quotedAt<?`,
        grantId, payment, plan, amount, tax, previous.end));
  }
  const g = previous && s.current(previous.owner, Math.min(start, previous.end - 1));
  check(g?.id === grantId && g.start < start && g.state === "active" && !g.pending);
  if (g.frozen) {
    check(s.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hosted_upgrades'") &&
      s.get(`SELECT 1 FROM hosted_upgrades WHERE state='paid' AND payment=? AND orderId=?
        AND grantId=? AND plan=? AND amount=? AND tax=? AND spent=?`,
        payment, g.orderId, grantId, plan, amount, tax, g.spent) && hasHeldFundingSource(s, g));
  }
  const c = s.contract(g.owner);
  check(c?.orderId === g.orderId && c.phase === "paid" && c.currency === "USD" &&
    c.subscription === subscription && c.renew !== 0 && !c.scheduledAction &&
    (!c.nextPlan || c.nextPlan === plan) &&
    !s.get("SELECT 1 FROM grants WHERE owner=? AND id<>? AND end>?", g.owner, grantId, Math.min(start, g.end)));
  const plans = s.catalog.read(g.revision).plans;
  const from = plans.find(p => p.id === g.plan);
  const target = plans.find(p => p.id === plan);
  const promo = s.get("SELECT * FROM ai_promo_uses WHERE payment=?", payment);
  const beforePromotion = amount + (promo?.amount ?? 0);
  const priorPaid = from?.amount - (g.promoAmount ?? 0);
  check(validAiBps(from?.aiBps) && target?.aiBps === from.aiBps && target.amount > from.amount && priorPaid > 0 &&
    Number.isSafeInteger(amount) && amount > 0 &&
    beforePromotion >= target.amount - priorPaid && beforePromotion <= target.amount &&
    carryUsed === upgradeCarryUsed(g, target, beforePromotion));

  const id = randomUUID();
  s.run(`INSERT INTO ai_paid_upgrades(grantId,previousGrantId,payment,previousEnd,amount,carryUsed)
         VALUES(?,?,?,?,?,?)`, id, grantId, payment, g.end, amount, carryUsed);
  check(s.run("UPDATE grants SET end=? WHERE id=? AND end=?", Math.min(start, g.end), grantId, g.end).changes);
  const issued = s.grant(c, { payment, subscription, plan, start, end, tax, fee: null, invoice: null });
  check(issued === id);
  if (g.frozen && (carryUsed || beforePromotion < target.amount))
    check(s.run("UPDATE ai_periods SET frozen=1 WHERE grantId=?", id).changes);
  if (g.ceiling !== null)
    s.run("UPDATE ai_periods SET ceiling=? WHERE grantId=?", Math.max(0, g.ceiling - g.spent), id);
  s.audit("paid_upgrade", id, {
    previousGrantId: grantId, previousEnd: g.end, payment, from: g.plan, plan, amount, carryUsed,
    credits: target.allowance - carryUsed - (promo && !promo.funded ? promo.amount * target.aiBps : 0),
  });
  return id;
}
