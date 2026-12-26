import { Fault } from "../ledger.mjs";

const publicCode = value => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
export const friendGiftPreview = Object.freeze({ enabled: false, members: 10, creditCents: 1000 });

// Import only the verified issuer's /v1/me response for THIS session. No user IDs
// from share links, checkout forms, query parameters, or webhook metadata.
export function friendReferrals({ ledger, get, run, audit }, policy) {
  const { db } = ledger;
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_friend_profiles(
      owner TEXT PRIMARY KEY NOT NULL REFERENCES users(id), code TEXT NOT NULL UNIQUE,
      invitedBy TEXT, joined INTEGER, review INTEGER NOT NULL,
      policy INTEGER REFERENCES ai_referral_terms(version),
      CHECK (invitedBy IS NULL OR invitedBy<>code));
    CREATE INDEX IF NOT EXISTS ai_friend_source ON ai_friend_profiles(invitedBy);
    CREATE TRIGGER IF NOT EXISTS ai_friend_retire AFTER INSERT ON account_deletions BEGIN
      UPDATE ai_commissions SET state='withheld'
        WHERE state IN ('pending','approved') AND payout IS NULL
          AND (affiliate=NEW.owner OR payment IN (SELECT payment FROM grants WHERE owner=NEW.owner));
      DELETE FROM ai_friend_profiles WHERE owner=NEW.owner;
    END;
    CREATE VIEW IF NOT EXISTS ai_friend_conversions AS
      SELECT f.invitedBy, a.owner AS inviter, f.owner AS buyer, f.joined, f.review,
        g.payment, c.eligible, c.amount, c.state, c.releaseAt, c.policy
      FROM ai_friend_profiles f LEFT JOIN ai_friend_profiles a ON a.code=f.invitedBy
      LEFT JOIN grants g ON g.owner=f.owner
        AND EXISTS (SELECT 1 FROM ai_periods p WHERE p.grantId=g.id)
      LEFT JOIN ai_commissions c ON c.payment=g.payment AND c.policy=f.policy
      WHERE f.invitedBy IS NOT NULL;
  `);

  function invitationPolicy() {
    const terms = policy();
    return terms.basisPoints === 1000 && !terms.renewals && terms.periods === 1 &&
      terms.fraudReview && terms.holdDays >= 30 && terms.eligiblePlans.length ? terms : null;
  }

  function sync(owner, profile, enabled) {
    if (!profile) return;
    const { code, invitedBy, joined, review } = profile;
    if (!publicCode(code) || typeof review !== "boolean" ||
        (invitedBy === null ? joined !== null : !publicCode(invitedBy) || invitedBy === code ||
          !Number.isSafeInteger(joined) || joined <= 0)) throw new Fault(503, "identity_unavailable");
    ledger.tx(() => {
      ledger.requireOpen(owner);
      const saved = get("SELECT * FROM ai_friend_profiles WHERE owner=?", owner);
      if (saved && (saved.code !== code || saved.invitedBy !== invitedBy || saved.joined !== joined))
        throw new Fault(409, "referral_identity_changed");
      if (!saved) {
        run("INSERT INTO ai_friend_profiles VALUES(?,?,?,?,?,NULL)", owner, code, invitedBy, joined, +review);
        // A buyer can pay before the inviter ever signs in to Billing. Until a
        // verified owner appears, a NULL payee cannot be approved or paid.
        run(`UPDATE ai_commissions SET affiliate=? WHERE affiliate IS NULL AND payment IN (
          SELECT g.payment FROM grants g JOIN ai_friend_profiles f ON g.owner=f.owner
          WHERE f.invitedBy=? AND f.policy IS NOT NULL AND f.owner<>?)`, owner, code, owner);
      }
      if (!enabled || !invitedBy || saved?.policy || get("SELECT 1 FROM opc_referrals WHERE buyer=?", owner) ||
          get("SELECT 1 FROM orders WHERE owner=? AND sku<>'mobile_trial'", owner)) return;
      const terms = invitationPolicy();
      if (!terms) return;
      // Reserve the single attribution slot shared with older checkout referrals.
      run("INSERT INTO opc_referrals VALUES(?,NULL,?,'ai-v1',?,?)", owner, joined, terms.version, terms.basisPoints);
      run("UPDATE ai_friend_profiles SET policy=? WHERE owner=?", terms.version, owner);
      audit("friend_attributed", owner, { policy: terms.version, review });
    });
  }

  function checkPayment(payment, actor) {
    const buyer = get("SELECT owner FROM grants WHERE payment=?", payment)?.owner;
    if (!buyer) return;
    ledger.requireOpen(buyer);
    if (actor === buyer) throw new Fault(409, "commission_review");
  }

  // Count distinct buyers only after independent review. A refund, dispute or
  // retirement removes that conversion. This preview cannot issue a reward.
  function progress(owner) {
    const { members } = get(`SELECT count(DISTINCT buyer) AS members FROM ai_friend_conversions
      WHERE inviter=? AND state IN ('approved','paid') AND amount>0`, owner);
    return { ...friendGiftPreview, qualified: members, reached: members >= friendGiftPreview.members };
  }

  return { sync, checkPayment, progress, invitationPolicy };
}
