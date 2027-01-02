import { createHmac, timingSafeEqual } from "node:crypto";
import { friendMinimum } from "./friend-referrals.mjs";
import { Fault } from "../ledger.mjs";

const valid = value => typeof value === "string" && /^(?:[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24})$/.test(value);

export function checkReportKey(headers, key) {
  const token = headers["x-startupbot-friend-report"];
  if (headers.origin || headers.cookie || headers["content-type"] !== "application/json" ||
      !key || key.length < 32 || typeof token !== "string" || Buffer.byteLength(token) !== Buffer.byteLength(key) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(key))) throw new Fault(403, "denied");
}

const earnedRewards = `WITH awards AS (
  SELECT a.code AS source, c.state, c.amount
    FROM ai_friend_rewards r JOIN ai_commissions c ON c.payment=r.payment
    JOIN ai_friend_profiles a ON a.owner=c.affiliate
    WHERE c.state IN ('approved','paid') AND c.amount>0
      AND a.code NOT IN (SELECT code FROM ai_retired_friend_codes)
  UNION ALL
  SELECT f.invitedBy, c.state, c.amount
    FROM ai_friend_rewards r JOIN ai_commissions c ON c.payment=r.payment
    JOIN grants g ON g.payment=c.payment JOIN ai_friend_profiles f ON f.owner=g.owner AND f.policy=c.policy
    WHERE c.affiliate IS NULL AND c.state IN ('approved','paid') AND c.amount>0
      AND f.invitedBy IS NOT NULL AND f.invitedBy NOT IN (SELECT code FROM ai_retired_friend_codes)
)`;

// Viewer-specific markers and aliases must never enter the shared cache.
const snapshots = new WeakMap();
function leaders(s, code, now, key, forOwner, candidates, after) {
  if (!valid(code) || typeof key !== "string" || key.length < 32) throw new Fault(400, "invalid_request");
  let snapshot = snapshots.get(s.db);
  if (after) {
    if (!forOwner || !candidates || !valid(after.source) || !Number.isSafeInteger(after.cents) || after.cents <= 0)
      throw new Fault(400, "invalid_request");
    const totals = s.all(`${earnedRewards}
      SELECT source, sum(amount) AS cents FROM awards GROUP BY source
      HAVING sum(amount) < ? OR (sum(amount) = ? AND source > ?)
      ORDER BY cents DESC, source LIMIT 50`, after.cents, after.cents, after.source);
    snapshot = {at:now, totals};
  } else if (!snapshot || now < snapshot.at || now - snapshot.at >= 15000) {
    const totals = s.all(`${earnedRewards}
      SELECT source, sum(amount) AS cents FROM awards
      GROUP BY source ORDER BY cents DESC, source LIMIT 50`);
    snapshot = {at:now, totals};
    snapshots.set(s.db, snapshot);
  }
  const month = new Date(now).toISOString().slice(0, 7);
  let rank = 0;
  return { leaders: snapshot.totals.slice(0, forOwner && candidates ? 50 : 10).map(({source, cents}, index) => {
    if (cents !== snapshot.totals[index-1]?.cents) rank = index+1;
    const alias = createHmac("sha256",key).update("friend-rank/"+month+"/"+source)
      .digest("hex").slice(0,8).toUpperCase();
    return {rank, alias, cents, mine:source===code, ...(forOwner && {source})};
  }) };
}

export function referralReport(s, body, now = Date.now(), reportKey) {
  if (body?.action === "leaders" || body?.action === "ownerLeaders")
    return leaders(s, body.code, now, reportKey, body.action === "ownerLeaders", body.candidates === true, body.after);
  const { code, members } = body ?? {};
  if (!valid(code) || !Array.isArray(members) || members.length > 20 || !members.every(valid))
    throw new Fault(400, "invalid_request");
  const { paid } = s.get(`SELECT count(DISTINCT f.owner) paid FROM ai_friend_profiles f
    JOIN grants g ON g.owner=f.owner JOIN ai_periods p ON p.grantId=g.id
    JOIN ai_contracts c ON c.orderId=g.orderId
    WHERE f.invitedBy=? AND c.retired=0 AND g.start<=? AND g.end>? AND p.frozen=0 AND c.state='active'`,
    code, now, now);
  const rows = members.map(member => {
    const buyer = s.get("SELECT owner FROM ai_friend_profiles WHERE code=? AND invitedBy=?", member, code);
    if (!buyer) return { plan:"free", commission:"noCommission", amountCents:0 };
    const current = s.current(buyer.owner, now);
    const plan = current && !current.frozen && current.state === "active" ? current.plan : "free";
    const awards = s.get(`SELECT
      coalesce(sum(CASE WHEN state IN ('approved','paid') THEN amount ELSE 0 END),0) AS amountCents,
      max(state='approved' AND amount>0) AS outstanding,
      max(state IN ('withheld','recover')) AS held, max(state='pending') AS pending
      FROM ai_friend_conversions WHERE buyer=? AND invitedBy=?`, buyer.owner, code);
    const { amountCents, outstanding, held, pending } = awards;
    const commission = amountCents ? (outstanding ? "approved" : "settled")
      : held ? "held" : pending ? "unavailable" : "noCommission";
    return { plan, commission, amountCents };
  });
  const owner = s.get("SELECT owner FROM ai_friend_profiles WHERE code=?", code)?.owner;
  const { earnedCents, balanceCents } = s.get(`${earnedRewards} SELECT
    coalesce(sum(amount),0) earnedCents,
    coalesce(sum(CASE WHEN state='approved' THEN amount ELSE 0 END),0) balanceCents
    FROM awards WHERE source=?`, code);
  return { paid, rows, rewards:{ earnedCents, balanceCents, minimumCents:friendMinimum(s.get, owner) } };
}
