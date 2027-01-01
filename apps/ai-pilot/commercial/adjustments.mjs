import { commissionAmount } from "./commissions.mjs";
import { digest } from "../ledger.mjs";
import { requireState as check } from "./periods.mjs";

const actions = [
  "credit",
  "refund",
  "chargeback",
  "chargeback_reverse",
  "chargeback_warning",
  "chargeback_warning_reverse",
  "credit_reverse",
];
const statuses = ["pending_approval", "approved", "rejected", "reversed"];
const amount = (value) => {
  check(typeof value === "string" && /^(0|[1-9][0-9]{0,8})$/.test(value), "adjustment_total");
  return Number(value);
};

export function adjustments(s) {
  function snapshots(t, expected) {
    const records = t.adjustments
      .map((a) => {
        check(
          a.transaction_id === t.id &&
            a.customer_id === t.customer_id &&
            a.subscription_id === t.subscription_id &&
            a.currency_code === "USD" &&
            /^adj_[a-z0-9]{26}$/.test(a.id) &&
            actions.includes(a.action) &&
            statuses.includes(a.status) &&
            Number.isFinite(Date.parse(a.updated_at)),
          "adjustment_identity",
        );
        const subtotal = amount(a.totals?.subtotal),
          tax = amount(a.totals?.tax);
        check(subtotal + tax === amount(a.totals.total), "adjustment_total");
        return { id: a.id, action: a.action, status: a.status, updated: a.updated_at, subtotal, tax };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    const byId = new Map(records.map((r) => [r.id, r]));
    check(records.length === byId.size, "adjustment_duplicates");
    for (const row of s.all("SELECT * FROM ai_adjustments WHERE payment=?", t.id)) {
      const next = byId.get(row.id);
      check(
        next &&
          next.action === row.action &&
          next.subtotal === row.subtotal &&
          next.tax === row.tax &&
          (next.status === row.status ||
            (["pending_approval", "approved"].includes(row.status) &&
              (row.status === "pending_approval" || next.status === "reversed") &&
              Date.parse(next.updated) >= Date.parse(row.updated))) &&
          Date.parse(next.updated) >= Date.parse(row.updated),
        "adjustment_stale",
      );
    }
    const notified = s.all(
      `SELECT e.resource,n.status,n.updated FROM ai_adjustment_holds h JOIN ai_events e ON e.id=h.event LEFT JOIN ai_adjustment_notifications n ON n.event=e.id WHERE h.payment=?`,
      t.id,
    );

    for (const r of notified) {
      const row = byId.get(r.resource);
      check(row, "adjustment_incomplete");
      if (r.updated || r.status) {
        const delta = Date.parse(row.updated) - Date.parse(r.updated);
        check(
          delta >= 0 &&
            (row.status === r.status ||
              (delta > 0 &&
                (r.status === "pending_approval" || (r.status === "approved" && row.status === "reversed")))),
          "adjustment_stale",
        );
      }
    }
    if (expected) {
      const found = t.adjustments.find((a) => a.id === expected.id);
      check(
        found &&
          ["action", "customer_id", "subscription_id", "currency_code", "status", "updated_at"].every(
            (k) => found[k] === expected[k],
          ) &&
          ["subtotal", "tax", "total"].every((k) => found.totals?.[k] === expected.totals?.[k]),
        "adjustment_incomplete",
      );
    }
    return records;
  }
  function apply(t, plan, expected) {
    const records = snapshots(t, expected);
    check(records.length > 0, "adjustment_incomplete");
    const totals = t.details.adjusted_totals;
    const retained = amount(totals?.subtotal),
      tax = amount(totals?.tax);
    check(
      totals.currency_code === "USD" &&
        retained + tax === amount(totals.total) &&
        retained <= plan.amount &&
        tax <= amount(t.details.totals.tax),
      "adjustment_total",
    );
    const approved = records.filter((r) => r.status === "approved");
    const pending = records.some((r) => r.status === "pending_approval");
    const dispute = approved.some((r) => r.action === "chargeback" || r.action === "chargeback_warning");
    const refunds = approved.filter((r) => ["refund", "credit"].includes(r.action));
    const matched =
      refunds.reduce((n, r) => n + r.subtotal, retained) === plan.amount &&
      refunds.reduce((n, r) => n + r.tax, tax) === amount(t.details.totals.tax);
    const resolution = pending
      ? "pending"
      : dispute
        ? "disputed"
        : !matched
          ? "review"
          : retained === 0
            ? "refunded"
            : retained < plan.amount
              ? "partial"
              : "restored";
    const evidence = digest(JSON.stringify([records, retained, tax, resolution]));
    s.ledger.tx(() => {
      for (const r of records) {
        s.run(
          `INSERT INTO ai_adjustments VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
         status=excluded.status,updated=excluded.updated WHERE payment=excluded.payment`,
          r.id,
          t.id,
          r.action,
          r.status,
          r.updated,
          r.subtotal,
          r.tax,
        );
        check(s.get("SELECT payment FROM ai_adjustments WHERE id=?", r.id).payment === t.id);
      }
      const prior = s.get("SELECT * FROM ai_retained WHERE payment=?", t.id);
      const reviewed = prior?.evidence === evidence ? prior.reviewedBy : null;
      s.run(
        "INSERT OR REPLACE INTO ai_retained VALUES(?,?,?,?,?,?)",
        t.id,
        retained,
        tax,
        resolution,
        evidence,
        reviewed,
      );
      const held = resolution !== "restored" && !(resolution === "partial" && reviewed);
      s.run(
        "UPDATE ai_periods SET frozen=? WHERE grantId IN (SELECT id FROM grants WHERE payment=?)",
        +held,
        t.id,
      );
      const c = s.get("SELECT * FROM ai_commissions WHERE payment=?", t.id);
      if (c) {
        const item = s.get("SELECT * FROM ai_payout_items WHERE payment=?", t.id);
        const paid = !!c.payout || !!item;
        const eligible = retained;
        const { basisPoints } = s.referrals.policy(c.policy);
        const commission = commissionAmount(eligible, basisPoints);
        const state = paid
          ? held || commission !== (item?.amount ?? commissionAmount(plan.amount, basisPoints))
            ? "recover"
            : "paid"
          : held || commission === 0 || s.get("SELECT 1 FROM ai_closed_commissions WHERE payment=?", t.id)
            ? "withheld"
            : s.get("SELECT 1 FROM ai_confirmed_rewards WHERE payment=?", t.id) || (c.state === "approved" && c.amount === commission)
              ? "approved"
              : "pending";
        s.run(
          "UPDATE ai_commissions SET eligible=?,amount=?,state=? WHERE payment=?",
          eligible,
          commission,
          state,
          t.id,
        );
      }
      if (prior?.evidence !== evidence) s.audit("adjustment", t.id, { resolution, retained, tax, evidence });
    });
  }
  function release(payment, evidence, operator) {
    s.ledger.tx(() => {
      const row = s.get("SELECT * FROM ai_retained WHERE payment=?", payment);
      check(row?.resolution === "partial" && row.evidence === evidence && !row.reviewedBy, "adjustment_review");
      check(
        !s.get(
          `SELECT 1 FROM ai_adjustment_holds h JOIN ai_events e ON h.event=e.id
       WHERE h.payment=? AND e.state<>'processed'`,
          payment,
        ),
        "adjustment_incomplete",
      );
      s.run("UPDATE ai_retained SET reviewedBy=? WHERE payment=?", operator, payment);
      s.run("UPDATE ai_periods SET frozen=0 WHERE grantId IN (SELECT id FROM grants WHERE payment=?)", payment);
      s.run(
        `UPDATE ai_commissions SET state=CASE WHEN EXISTS(SELECT 1 FROM ai_confirmed_rewards r WHERE r.payment=ai_commissions.payment) THEN 'approved' ELSE 'pending' END
          WHERE payment=? AND state='withheld' AND amount>0
            AND NOT EXISTS(SELECT 1 FROM ai_closed_commissions closed WHERE closed.payment=ai_commissions.payment)`,
        payment,
      );
      s.audit("preserve_paid_access", payment, { operator, evidence });
    });
  }
  return { apply, release };
}
