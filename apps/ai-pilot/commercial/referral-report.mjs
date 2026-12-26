import { timingSafeEqual } from "node:crypto";
import { Fault } from "../ledger.mjs";

const valid = value => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const states = { approved:"approved", paid:"settled", pending:"pending", withheld:"held", recover:"held" };

// This capability is only for the account issuer. It never accepts emails or
// account IDs and returns no prices, transaction details or purchaser identity.
export function checkReportKey(headers, key) {
  const token = headers["x-startupbot-friend-report"];
  if (headers.origin || headers.cookie || headers["content-type"] !== "application/json" ||
      !key || key.length < 32 || typeof token !== "string" || Buffer.byteLength(token) !== Buffer.byteLength(key) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(key))) throw new Fault(403, "denied");
}

export function referralReport(s, body, now = Date.now()) {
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
    if (!buyer) return { plan:"free", commission:"noCommission" };
    const current = s.current(buyer.owner, now);
    const plan = current && !current.frozen && current.state === "active" ? current.plan : "free";
    // An expired plan may still have a historical commission awaiting settlement.
    const row = s.get(`SELECT state FROM ai_friend_conversions WHERE buyer=? AND invitedBy=?
      AND state IS NOT NULL ORDER BY releaseAt DESC LIMIT 1`, buyer.owner, code);
    return { plan, commission:row ? states[row.state] ?? "unavailable" : "noCommission" };
  });
  return { paid, rows };
}
