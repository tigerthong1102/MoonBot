import { enabledModels } from "./allowance.mjs";
import { requireState as check } from "./periods.mjs";

export function periodKeys(s, config, readyKey, metadata, micros) {
  let after = "";
  async function activate(grantId) {
    const now = Date.now();
    // Private prepaid passes must be backed by the verified receipt of this exact order.
    const paidContract = s.prepaidPass === true ? `c.subscription IS NULL AND c.renew=0
      AND EXISTS (SELECT 1 FROM private_pass v
        WHERE v.orderId=c.orderId AND v.paidAt=g.start AND v.session IS NOT NULL
          AND v.payment IS NOT NULL AND 'dodo:'||v.payment=g.payment AND o.session=g.payment
          AND o.sku=p.plan AND o.sku='${s.passSku==='pro'?'pro':'plus'}' AND o.amount=50 AND o.currency='USD' AND g.credits=400000
          AND o.credits=g.credits AND g.end=g.start+2592000000
          AND NOT EXISTS(SELECT 1 FROM pass_holds h WHERE h.payment=v.payment))`
      : "c.subscription IS NOT NULL";
    const row = s.get(
      `SELECT g.owner,g.id FROM grants g
       JOIN ai_contracts c ON c.orderId=g.orderId AND c.owner=g.owner
       JOIN ai_periods p ON p.grantId=g.id
       JOIN orders o ON o.id=c.orderId AND o.owner=g.owner
       WHERE c.retired=0 AND c.state='active' AND (${paidContract})
         AND o.state='paid' AND g.payment IS NOT NULL AND p.frozen=0
         AND g.start<=? AND g.end>? AND g.spent<min(g.credits,coalesce(p.ceiling,g.credits))
         AND NOT EXISTS(SELECT 1 FROM ai_keys WHERE grantId=g.id)
         AND NOT EXISTS(SELECT 1 FROM account_deletions WHERE owner=g.owner)
         AND NOT EXISTS(SELECT 1 FROM ai_controls WHERE scope='owner:'||g.owner AND paused=1)
         AND (SELECT count(*) FROM ai_controls WHERE scope IN ('inference','provision') AND paused=0)=2
       ${grantId === undefined ? "ORDER BY g.id<=?,g.id LIMIT 1" : "AND g.id=?"}`,
      now,
      now,
      grantId === undefined ? after : grantId,
    );
    if (!row) return;
    if (grantId === undefined) after = row.id;
    if (row.owner === config.admin || (s.environment === "sandbox" && !config.owners.includes(row.owner)))
      return;
    const g = s.active(row.owner);
    if (g.id !== row.id) return;
    const plan = s.catalog.read(g.revision).plans.find((p) => p.id === g.plan);
    if (!plan || !enabledModels(s, plan.models).length) return;
    await readyKey(g, s.funding);
  }

  async function providerUsage(name) {
    check(typeof name === "string" && name.length <= 100, "invalid_lookup");
    const k = s.get("SELECT name,workspace,hash,cap FROM ai_keys WHERE name=? AND hash IS NOT NULL", name);
    check(k, "invalid_lookup");
    const detail = await metadata(k);
    check(typeof detail.disabled === "boolean" && detail.limit_reset === null, "key_review");
    const limit = micros(detail.limit);
    return {
      limit,
      used: micros(detail.usage),
      disabled: detail.disabled,
      matches: limit === k.cap,
      at: Date.now(),
    };
  }
  return { activate, providerUsage };
}
