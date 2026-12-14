import { Fault } from "../ledger.mjs";

const fields = new Map([
  ["owner", "c.owner"],
  ["payment", "g.payment"],
  ["invoice", "p.invoice"],
  ["order", "c.orderId"],
  ["subscription", "c.subscription"],
]);
const pageSize = 20;
const valid = (value) =>
  typeof value === "string" &&
  value.length <= 256 &&
  value.trim().length > 0 &&
  !/\p{Cc}/u.test(value);

// Called after the issuer, account view and admin checks. Never return raw
// ledger rows: checkout URLs, sessions, key material and prompts stay private.
export function lookupAccounts(s, { field, value, cursor }) {
  const column = fields.get(field);
  if (
    !column ||
    !valid(value) ||
    (cursor !== undefined && (!Number.isSafeInteger(cursor?.at) || !valid(cursor?.order)))
  )
    throw new Fault(400, "invalid_lookup");

  // Each paid period has a unique (orderId, start). An unpaid order has one
  // null grant here. Page by this pair so a new arrival cannot shift offsets.
  const rows = s.all(
    `SELECT c.owner,c.orderId,c.subscription,c.retired,c.state,c.revision,c.renew,c.scheduledAction,
      o.currency,o.amount,o.created,COALESCE(p.plan,o.sku) plan,
      g.start,g.end,g.payment,g.credits,g.spent,p.tax,p.fee,p.invoice,p.frozen,
      k.state provisioning,k.hash,r.resolution,r.subtotal,r.tax retainedTax,
      EXISTS(SELECT 1 FROM opc_referrals WHERE buyer=c.owner) attributed,
      EXISTS(SELECT 1 FROM ai_controls WHERE scope='owner:'||c.owner AND paused=1) paused,
      COALESCE((SELECT sum(a.held) FROM allocations a JOIN requests q
        ON q.owner=a.owner AND q.id=a.request
        WHERE a.grantId=g.id AND q.state='held'),0) pending
     FROM ai_contracts c JOIN orders o ON o.id=c.orderId AND o.owner=c.owner
     LEFT JOIN grants g ON g.orderId=c.orderId AND g.owner=c.owner
     LEFT JOIN ai_periods p ON p.grantId=g.id
     LEFT JOIN ai_keys k ON k.grantId=g.id
     LEFT JOIN ai_retained r ON r.payment=g.payment
     WHERE ${column}=?
       ${cursor ? "AND (COALESCE(g.start,o.created),c.orderId)<(?,?)" : ""}
     ORDER BY COALESCE(g.start,o.created) DESC,c.orderId DESC LIMIT ?`,
    value,
    ...(cursor ? [cursor.at, cursor.order] : []),
    pageSize + 1,
  );
  const more = rows.length > pageSize;
  if (more) rows.pop();
  const last = rows.at(-1);
  const now = Date.now();
  const revisions = new Map();
  for (const row of rows) {
    if (!revisions.has(row.revision)) revisions.set(row.revision, s.catalog.read(row.revision).plans);
    const plan = revisions.get(row.revision).find((p) => p.id === row.plan);
    row.name = plan?.name ?? row.plan;
    // The first order amount may no longer apply after a plan change.
    if (row.currency === "USD") row.amount = plan?.amount ?? null;
    row.current = !row.retired && row.start != null && row.start <= now && now < row.end;
    row.used = row.spent == null ? null : row.spent - row.pending;
    row.remaining = row.credits == null ? null : Math.max(0, row.credits - row.spent);
  }
  return { rows, next: more ? { at: last.start ?? last.created, order: last.orderId } : null };
}
