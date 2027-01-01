import { Fault } from "../ledger.mjs";

const publicCode = value => typeof value === "string" && /^(?:[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24})$/.test(value);
export const firstFriendWithdrawalCents = 20_000;

export function friendMinimum(get, owner) {
  // Only an actual recorded friend payout unlocks later withdrawals. A legacy
  // affiliate payout, an approval or a refunded payment cannot unlock them.
  return owner && get(`SELECT 1 FROM ai_payouts p JOIN ai_payout_items i ON i.reference=p.reference
    JOIN ai_friend_rewards r ON r.payment=i.payment JOIN ai_commissions c ON c.payment=r.payment
    WHERE p.affiliate=? AND c.state='paid' AND c.amount>0 LIMIT 1`, owner) ? 0 : firstFriendWithdrawalCents;
}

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
    -- Missing inviters may sync later. Only tombstone a known retirement.
    CREATE TABLE IF NOT EXISTS ai_retired_friend_codes(code TEXT PRIMARY KEY NOT NULL);
    CREATE TRIGGER IF NOT EXISTS ai_friend_stop_renewals BEFORE DELETE ON ai_friend_profiles
      WHEN EXISTS(SELECT 1 FROM account_deletions WHERE owner=OLD.owner) BEGIN
      INSERT OR IGNORE INTO ai_retired_friend_codes VALUES(OLD.code);
    END;
    CREATE TRIGGER IF NOT EXISTS ai_friend_retire AFTER INSERT ON account_deletions BEGIN
      UPDATE ai_commissions SET state='withheld'
        WHERE state IN ('pending','approved') AND payout IS NULL
          AND (affiliate=NEW.owner OR payment IN (SELECT payment FROM grants WHERE owner=NEW.owner));
      DELETE FROM ai_friend_profiles WHERE owner=NEW.owner;
    END;
    CREATE TABLE IF NOT EXISTS ai_friend_rewards(
      payment TEXT PRIMARY KEY NOT NULL REFERENCES ai_commissions(payment));
    CREATE VIEW IF NOT EXISTS ai_closed_commissions AS
      SELECT c.payment FROM ai_commissions c JOIN grants g ON g.payment=c.payment
      LEFT JOIN ai_friend_profiles f ON f.owner=g.owner AND f.policy=c.policy
      WHERE EXISTS(SELECT 1 FROM account_deletions WHERE owner IN (c.affiliate,g.owner))
         OR (f.invitedBy IN (SELECT code FROM ai_retired_friend_codes)
             AND c.payment IN (SELECT payment FROM ai_friend_rewards));
    CREATE INDEX IF NOT EXISTS ai_payout_owner ON ai_payouts(affiliate);
    CREATE VIEW IF NOT EXISTS ai_friend_conversions AS
      SELECT f.invitedBy, a.owner AS inviter, f.owner AS buyer, f.joined, f.review,
        g.payment, c.eligible, c.amount, c.state, c.releaseAt, c.policy
      FROM ai_friend_profiles f LEFT JOIN ai_friend_profiles a ON a.code=f.invitedBy
      LEFT JOIN grants g ON g.owner=f.owner
        AND EXISTS (SELECT 1 FROM ai_periods p WHERE p.grantId=g.id)
      LEFT JOIN ai_commissions c ON c.payment=g.payment AND c.policy=f.policy
      WHERE f.invitedBy IS NOT NULL;
  `);

  // Persist the source separately from deletable profiles. Existing friend
  // awards follow the same rules, without reviving a frozen or reversed sale.
  ledger.tx(() => {
    run("INSERT OR IGNORE INTO ai_friend_rewards SELECT payment FROM ai_friend_conversions WHERE state IS NOT NULL");
    // Before reward markers existed a buyer deletion removed both attribution
    // rows. Match the original friend event to a recorded payout, never infer
    // the source from a checkout affiliate or the commission rate alone.
    run(`INSERT OR IGNORE INTO ai_friend_rewards(payment)
      SELECT c.payment FROM ai_payout_items i JOIN ai_commissions c ON c.payment=i.payment
      JOIN ai_payouts b ON b.reference=i.reference AND b.affiliate=c.affiliate AND b.policy=c.policy
      JOIN grants g ON g.payment=c.payment JOIN ai_periods p ON p.grantId=g.id
      JOIN account_deletions d ON d.owner=g.owner
      JOIN ai_history h ON h.action='friend_attributed' AND h.subject=g.owner
      WHERE NOT EXISTS (SELECT 1 FROM ai_friend_rewards r WHERE r.payment=c.payment)
        AND CASE WHEN json_valid(h.detail) THEN
          json_type(h.detail,'$.policy')='integer' AND json_extract(h.detail,'$.policy')=c.policy
        ELSE 0 END`);
    // Older deletions may still be traceable through a recorded award.
    run(`INSERT OR IGNORE INTO ai_retired_friend_codes
      SELECT f.invitedBy FROM ai_friend_rewards r JOIN ai_commissions c ON c.payment=r.payment
      JOIN account_deletions d ON d.owner=c.affiliate JOIN grants g ON g.payment=c.payment
      JOIN ai_friend_profiles f ON f.owner=g.owner AND f.policy=c.policy WHERE f.invitedBy IS NOT NULL`);
    run(`UPDATE ai_commissions SET state='withheld'
      WHERE payout IS NULL AND state IN ('approved','pending')
        AND payment IN (SELECT payment FROM ai_closed_commissions)`);
    run(`UPDATE ai_commissions SET state='approved',releaseAt=?
      WHERE state='pending' AND payout IS NULL AND amount>0 AND payment IN (
        SELECT r.payment FROM ai_friend_rewards r JOIN grants g ON g.payment=r.payment
        JOIN ai_periods p ON p.grantId=g.id WHERE p.frozen=0)`, Date.now());
  });

  function invitationPolicy() {
    const terms = policy();
    // Keep legacy enrollment boundaries. The checkout affiliate rules do
    // not impose a delay on earned friend commissions.
    const eligible = terms.fraudReview ? terms.holdDays >= 30 : terms.holdDays === 0;
    return eligible && terms.basisPoints === 1000 && !terms.renewals && terms.periods === 1 &&
      terms.eligiblePlans.length ? terms : null;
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
      if (get("SELECT 1 FROM ai_retired_friend_codes WHERE code=?", code)) throw new Fault(409, "referral_identity_changed");
      if (!saved) {
        run("INSERT INTO ai_friend_profiles VALUES(?,?,?,?,?,NULL)", owner, code, invitedBy, joined, +review);
        run(`UPDATE ai_commissions SET affiliate=? WHERE affiliate IS NULL AND payment IN (
          SELECT g.payment FROM grants g JOIN ai_friend_profiles f ON g.owner=f.owner
          WHERE f.invitedBy=? AND f.policy IS NOT NULL AND f.owner<>?)`, owner, code, owner);
      }
      if (!enabled || !invitedBy || saved?.policy || get("SELECT 1 FROM opc_referrals WHERE buyer=?", owner) ||
          get("SELECT 1 FROM orders WHERE owner=? AND sku<>'mobile_trial'", owner)) return;
      const terms = invitationPolicy();
      if (!terms) return;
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

  function progress(owner) {
    const { members } = get(`SELECT count(DISTINCT buyer) AS members FROM ai_friend_conversions
      WHERE inviter=? AND state IN ('approved','paid') AND amount>0`, owner);
    return { ...friendGiftPreview, qualified: members, reached: members >= friendGiftPreview.members };
  }

  return { sync, checkPayment, progress, invitationPolicy };
}
