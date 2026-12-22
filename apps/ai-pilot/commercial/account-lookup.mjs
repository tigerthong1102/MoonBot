import { Fault } from "../ledger.mjs";

const fields = new Map([
  ["owner", "c.owner"],
  ["providerName", "k.name"],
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

// Even an administrator must never receive raw ledger rows, checkout URLs, sessions, keys or prompts.
export function lookupAccounts(s, { field, value, cursor }) {
  const column = fields.get(field);
  const current = field === "current" && value === undefined;
  const now = Date.now();
  if (
    (!current && (!column || !valid(value))) ||
    (cursor !== undefined && (!Number.isSafeInteger(cursor?.at) || !valid(cursor?.order)))
  )
    throw new Fault(400, "invalid_lookup");

  const rows = s.all(
    `SELECT c.owner,c.orderId,c.subscription,c.retired,c.state,c.revision,c.renew,c.scheduledAction,
      o.currency,CASE WHEN o.currency='USD' THEN coalesce(u.amount,m.subtotal-m.amount) ELSE o.amount END amount,o.created,COALESCE(p.plan,o.sku) plan,
      g.start,g.end,g.payment,g.credits,g.spent,p.tax,p.fee,p.invoice,p.frozen,
      k.state provisioning,k.hash,k.name providerName,k.cap providerLimit,r.resolution,r.subtotal,r.tax retainedTax,
      EXISTS(SELECT 1 FROM opc_referrals WHERE buyer=c.owner) attributed,
      EXISTS(SELECT 1 FROM ai_controls WHERE scope='owner:'||c.owner AND paused=1) paused,
      COALESCE((SELECT sum(a.held) FROM allocations a JOIN requests q
        ON q.owner=a.owner AND q.id=a.request
        WHERE a.grantId=g.id AND q.state='held'),0) pending
     FROM ai_contracts c JOIN orders o ON o.id=c.orderId AND o.owner=c.owner
     LEFT JOIN grants g ON g.orderId=c.orderId AND g.owner=c.owner
     LEFT JOIN ai_periods p ON p.grantId=g.id
     LEFT JOIN ai_paid_upgrades u ON u.grantId=g.id
     LEFT JOIN ai_promo_uses m ON m.payment=g.payment
     LEFT JOIN ai_keys k ON k.grantId=g.id
     LEFT JOIN ai_retained r ON r.payment=g.payment
     WHERE ${current ? "c.retired=0 AND g.start<=? AND g.end>?" : column + "=?"}
       ${cursor ? "AND (COALESCE(g.start,o.created),c.orderId)<(?,?)" : ""}
     ORDER BY COALESCE(g.start,o.created) DESC,c.orderId DESC LIMIT ?`,
    ...(current ? [now, now] : [value]),
    ...(cursor ? [cursor.at, cursor.order] : []),
    pageSize + 1,
  );
  const more = rows.length > pageSize;
  if (more) rows.pop();
  const last = rows.at(-1);
  const revisions = new Map();
  for (const row of rows) {
    if (!revisions.has(row.revision)) revisions.set(row.revision, s.catalog.read(row.revision).plans);
    const plan = revisions.get(row.revision).find((p) => p.id === row.plan);
    row.name = plan?.name ?? row.plan;
    if (row.currency === "USD") row.amount ??= plan?.amount ?? null;
    row.current = !row.retired && row.start != null && row.start <= now && now < row.end;
    if (row.current && plan?.weekReset === "period") {
      const grant = s.current(row.owner, now);
      if (grant?.payment === row.payment)
        row.week = s.catalog.windowBalances(grant, plan, now).find((w) => w.fixed);
    }
    row.used = row.spent == null ? null : row.spent - row.pending;
    row.remaining = row.credits == null ? null : Math.max(0, row.credits - row.spent);
  }
  return { rows, next: more ? { at: last.start ?? last.created, order: last.orderId } : null };
}
