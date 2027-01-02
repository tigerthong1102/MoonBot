import { Fault } from "../ledger.mjs";

const publicCode = value => typeof value === "string" && /^(?:[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24})$/.test(value);
export const firstFriendWithdrawalCents = 20_000;

function hasSettledFriendWithdrawal(get, owner) {
  return Boolean(get(`SELECT 1 FROM ai_commissions c JOIN ai_friend_rewards r ON r.payment=c.payment
    LEFT JOIN ai_payout_items i ON i.payment=c.payment LEFT JOIN ai_payouts p ON p.reference=i.reference
    WHERE c.affiliate=? AND c.state IN ('paid','recover') AND (
      (p.affiliate=c.affiliate AND p.policy=c.policy AND p.amount>0 AND i.amount>0) OR
      (i.payment IS NULL AND (c.amount>0 OR c.state='recover')
        AND typeof(c.payout)='text' AND length(c.payout) BETWEEN 6 AND 80
        AND instr(c.payout,char(0))=0 AND c.payout NOT GLOB '*[^A-Za-z0-9_-]*')
    ) LIMIT 1`, owner));
}

export function friendMinimum(get, owner) {
  return owner && hasSettledFriendWithdrawal(get, owner) ? 0 : firstFriendWithdrawalCents;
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
    CREATE TABLE IF NOT EXISTS ai_retired_friend_codes(code TEXT PRIMARY KEY NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_friend_sources(code TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS ai_unconfirmed_sources(code TEXT PRIMARY KEY NOT NULL);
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
    CREATE VIEW IF NOT EXISTS ai_unconfirmed_rewards AS
      SELECT r.payment FROM ai_friend_rewards r JOIN grants g ON g.payment=r.payment
      JOIN ai_friend_profiles f ON f.owner=g.owner JOIN ai_unconfirmed_sources u ON u.code=f.invitedBy;
    CREATE VIEW IF NOT EXISTS ai_confirmed_rewards AS
      SELECT r.payment FROM ai_friend_rewards r WHERE NOT EXISTS (
        SELECT 1 FROM ai_unconfirmed_rewards u WHERE u.payment=r.payment);
    CREATE VIEW IF NOT EXISTS ai_closed_commissions AS
      SELECT c.payment FROM ai_commissions c JOIN grants g ON g.payment=c.payment
      LEFT JOIN ai_friend_profiles f ON f.owner=g.owner AND f.policy=c.policy
      WHERE EXISTS(SELECT 1 FROM account_deletions WHERE owner IN (c.affiliate,g.owner))
         OR (f.invitedBy IN (SELECT code FROM ai_retired_friend_codes)
             AND c.payment IN (SELECT payment FROM ai_friend_rewards));
    CREATE TRIGGER IF NOT EXISTS ai_friend_source_closed AFTER INSERT ON account_deletions
      WHEN EXISTS(SELECT 1 FROM ai_friend_sources WHERE owner=NEW.owner) BEGIN
      INSERT OR IGNORE INTO ai_retired_friend_codes SELECT code FROM ai_friend_sources WHERE owner=NEW.owner;
      DELETE FROM ai_friend_sources WHERE owner=NEW.owner;
      UPDATE ai_commissions SET state='withheld' WHERE payout IS NULL AND state IN ('approved','pending')
        AND payment IN (SELECT payment FROM ai_closed_commissions);
    END;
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

  function withholdClosed() {
    run(`UPDATE ai_commissions SET state='withheld'
      WHERE payout IS NULL AND state IN ('approved','pending')
        AND payment IN (SELECT payment FROM ai_closed_commissions)`);
  }

  function creditConfirmed() {
    run(`UPDATE ai_commissions SET state='approved',releaseAt=?
      WHERE state='pending' AND payout IS NULL AND amount>0 AND payment IN (
        SELECT r.payment FROM ai_confirmed_rewards r JOIN grants g ON g.payment=r.payment
        JOIN ai_periods p ON p.grantId=g.id WHERE p.frozen=0)`, Date.now());
  }

  ledger.tx(() => {
    run("INSERT OR IGNORE INTO ai_friend_rewards SELECT payment FROM ai_friend_conversions WHERE state IS NOT NULL");
    // A checkout affiliate alone never proves friend attribution.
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
    run(`INSERT OR IGNORE INTO ai_retired_friend_codes
      SELECT f.invitedBy FROM ai_friend_rewards r JOIN ai_commissions c ON c.payment=r.payment
      JOIN account_deletions d ON d.owner=c.affiliate JOIN grants g ON g.payment=c.payment
      JOIN ai_friend_profiles f ON f.owner=g.owner AND f.policy=c.policy WHERE f.invitedBy IS NOT NULL`);
    withholdClosed();
    run(`INSERT OR IGNORE INTO ai_unconfirmed_sources
      SELECT invitedBy FROM ai_friend_profiles WHERE policy IS NOT NULL AND invitedBy IS NOT NULL
        AND invitedBy NOT IN (SELECT code FROM ai_friend_sources)
        AND invitedBy NOT IN (SELECT code FROM ai_retired_friend_codes)
        AND invitedBy NOT IN (SELECT code FROM ai_friend_profiles)`);
    run(`UPDATE ai_commissions SET state='pending' WHERE state='approved' AND payout IS NULL
      AND payment IN (SELECT payment FROM ai_unconfirmed_rewards)`);
    creditConfirmed();
  });

  function invitationPolicy() {
    const terms = policy();
    const eligible = terms.fraudReview ? terms.holdDays >= 30 : terms.holdDays === 0;
    return eligible && terms.basisPoints === 1000 && !terms.renewals && terms.periods === 1 &&
      terms.eligiblePlans.length ? terms : null;
  }

  function bindSource(code, owner) {
    if (!publicCode(code) || (owner !== null && (typeof owner !== "string" || !owner || owner.length > 256)))
      throw new Fault(503, "identity_unavailable");
    const pending = run("DELETE FROM ai_unconfirmed_sources WHERE code=?", code).changes;
    if (owner === null || get("SELECT 1 FROM account_deletions WHERE owner=?", owner)) {
      run("DELETE FROM ai_friend_sources WHERE code=?", code);
      return run("INSERT OR IGNORE INTO ai_retired_friend_codes VALUES(?)", code).changes ? "retired" : null;
    }
    if (!get("SELECT 1 FROM ai_retired_friend_codes WHERE code=?", code)) {
      run("INSERT OR IGNORE INTO ai_friend_sources VALUES(?,?)", code, owner);
      if (!get("SELECT 1 FROM ai_friend_sources WHERE code=? AND owner=?", code, owner))
        throw new Fault(409, "referral_identity_changed");
    }
    return pending ? "confirmed" : null;
  }

  function reconcileSources(rows) {
    ledger.tx(() => {
      const changes = new Set(rows.map(({code,owner})=>bindSource(code,owner)));
      if (changes.has("retired")) withholdClosed();
      if (changes.has("confirmed")) creditConfirmed();
    });
  }

  function sync(owner, profile, enabled) {
    if (!profile) return;
    const { code, invitedBy, joined, review, inviterRetired = false } = profile;
    if (!publicCode(code) || typeof review !== "boolean" || typeof inviterRetired !== "boolean" ||
        (inviterRetired && !invitedBy) ||
        (profile.inviterOwner !== undefined && (inviterRetired || !invitedBy || !profile.inviterOwner || profile.inviterOwner === owner)) ||
        (invitedBy === null ? joined !== null : !publicCode(invitedBy) || invitedBy === code ||
          !Number.isSafeInteger(joined) || joined <= 0)) throw new Fault(503, "identity_unavailable");
    ledger.tx(() => {
      ledger.requireOpen(owner);
      const saved = get("SELECT * FROM ai_friend_profiles WHERE owner=?", owner);
      if (saved && (saved.code !== code || saved.invitedBy !== invitedBy || saved.joined !== joined))
        throw new Fault(409, "referral_identity_changed");
      if (get("SELECT 1 FROM ai_retired_friend_codes WHERE code=?", code)) throw new Fault(409, "referral_identity_changed");
      if (!saved) {
        if (get("SELECT 1 FROM ai_unconfirmed_sources WHERE code=?", code) && bindSource(code, owner) === "confirmed")
          creditConfirmed();
        run("INSERT INTO ai_friend_profiles VALUES(?,?,?,?,?,NULL)", owner, code, invitedBy, joined, +review);
        run(`UPDATE ai_commissions SET affiliate=? WHERE affiliate IS NULL AND payment IN (
          SELECT g.payment FROM grants g JOIN ai_friend_profiles f ON g.owner=f.owner
          WHERE f.invitedBy=? AND f.policy IS NOT NULL AND f.owner<>?)`, owner, code, owner);
      }
      if (inviterRetired || profile.inviterOwner) {
        const change = bindSource(invitedBy, inviterRetired ? null : profile.inviterOwner);
        if (change === "retired") withholdClosed();
        if (change === "confirmed") creditConfirmed();
      }
      if (!enabled || !invitedBy || saved?.policy || get("SELECT 1 FROM ai_retired_friend_codes WHERE code=?", invitedBy) ||
          get("SELECT 1 FROM opc_referrals WHERE buyer=?", owner) ||
          get("SELECT 1 FROM orders WHERE owner=? AND sku<>'mobile_trial'", owner)) return;
      const terms = invitationPolicy();
      if (!terms) return;
      run("INSERT INTO opc_referrals VALUES(?,NULL,?,'ai-v1',?,?)", owner, joined, terms.version, terms.basisPoints);
      run("UPDATE ai_friend_profiles SET policy=? WHERE owner=?", terms.version, owner);
      if (!profile.inviterOwner && !get("SELECT 1 FROM ai_friend_profiles WHERE code=?", invitedBy) &&
          !get("SELECT 1 FROM ai_friend_sources WHERE code=?", invitedBy))
        run("INSERT OR IGNORE INTO ai_unconfirmed_sources VALUES(?)", invitedBy);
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

  return { sync, reconcileSources, checkPayment, progress, invitationPolicy };
}

export async function refreshFriendSources(s, origin, headers, signal, http = fetch, after = "", pendingOnly = false) {
  const query = pendingOnly
    ? `SELECT code FROM ai_unconfirmed_sources u WHERE code>?
         AND EXISTS(SELECT 1 FROM ai_friend_profiles f WHERE f.invitedBy=u.code AND f.policy IS NOT NULL)
       ORDER BY code LIMIT 50`
    : `SELECT DISTINCT f.invitedBy code FROM ai_friend_profiles f
         WHERE f.invitedBy > ? AND f.policy IS NOT NULL
           AND f.invitedBy NOT IN (SELECT code FROM ai_retired_friend_codes)
         ORDER BY f.invitedBy LIMIT 50`;
  const codes = s.all(query, after).map(row => row.code);
  if (!codes.length) return "";
  const response = await http(origin + "/v1/referral-sources", {
    method: "POST", redirect: "error", signal, headers, body: JSON.stringify(codes),
  });
  if (!response.ok) throw new Fault(503, "identity_unavailable");
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length > codes.length || rows.some(row => !row || !codes.includes(row.code)) ||
      new Set(rows.map(row => row.code)).size !== rows.length) throw new Fault(503, "identity_unavailable");
  signal.throwIfAborted();
  s.referrals.friends.reconcileSources(rows);
  return codes.length === 50 ? codes.at(-1) : "";
}

export function reconcileOnStart(server, s, origin, env) {
  const profile = env.STARTUPBOT_REFERRAL_SERVICE_KEY, report = env.STARTUPBOT_FRIEND_REPORT_KEY;
  if (!profile || profile.length < 32 || !report || report.length < 32) return;
  const headers = { "content-type":"application/json", "x-startupbot-referral":profile, "x-startupbot-friend-report":report };
  const stop = new AbortController();
  let timer, after = "", pendingOnly = true, nextSweep = 0;
  async function tick() {
    try {
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
      after = await refreshFriendSources(s, origin, headers, signal, fetch, after, pendingOnly);
      if (!after) {
        if (!pendingOnly) nextSweep = Date.now() + 3600000;
        pendingOnly = Date.now() < nextSweep;
      }
    } catch {
      after = "";
      pendingOnly = true;
      if (!stop.signal.aborted) console.warn("Referral reconciliation deferred");
    }
    if (!stop.signal.aborted) timer = setTimeout(tick, after || !pendingOnly ? 1000 : 300000).unref();
  }
  server.once("listening", tick);
  server.once("close", () => { stop.abort(); clearTimeout(timer); });
}
