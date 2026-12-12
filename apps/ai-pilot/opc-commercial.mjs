import { randomUUID } from "node:crypto";
import { Fault } from "./ledger.mjs";

const subscriptionRows = `
  FROM grants g JOIN orders o ON o.id=g.orderId AND o.owner=g.owner
  JOIN subscriptions s ON s.orderId=o.id`;
const paidSubscription = `WHERE g.owner=? AND o.version=? AND o.state='paid'
    AND typeof(o.amount)='integer' AND o.amount BETWEEN 1 AND 99999999
    AND o.currency GLOB '[a-z][a-z][a-z]' AND g.payment<>'' AND s.stripeId<>''
    AND o.sku IN ('monthly','annual') AND g.end>g.start
    AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE owner=g.owner)`;
const disputed = `EXISTS (SELECT 1 FROM disputes d WHERE d.payment=g.payment AND (d.held<>0 OR d.final<>1))`;

function mapped(version) {
  return typeof version === "string" && version.trim().length > 0;
}

export function opcEntitled(db, owner, settings, now = Date.now()) {
  if (typeof owner !== "string" || !owner) return false;
  if (Array.isArray(settings.opcOwners) && settings.opcOwners.includes(owner)) {
    return !db.prepare("SELECT 1 FROM account_deletions WHERE owner=?").get(owner);
  }
  const version = settings.opcSandboxCatalogVersion;
  if (!mapped(version) || !Number.isSafeInteger(now)) return false;
  return !!db.prepare(`SELECT 1 ${subscriptionRows} ${paidSubscription}
    AND s.ended=0 AND g.start<=? AND g.end>?
    AND NOT EXISTS (SELECT 1 FROM reversals r WHERE r.payment=g.payment)
    AND NOT ${disputed} LIMIT 1`).get(owner, version, now, now);
}

export function opcReferrals(ledger, settings) {
  const { db } = ledger;
  const version = settings.opcSandboxCatalogVersion;
  if (!mapped(version)) throw new Fault(403, "opc_referral_disabled");
  const { version: policy, basisPoints } = settings.opcReferralPolicy ?? { version: 1, basisPoints: 1000 };
  if (!Number.isSafeInteger(policy) || policy < 1 || !Number.isSafeInteger(basisPoints) ||
      basisPoints < 0 || basisPoints > 10000 || (policy === 1 && basisPoints !== 1000)) {
    throw new Fault(400, "opc_referral_policy");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS opc_referral_policies(
      version INTEGER PRIMARY KEY, basisPoints INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS opc_referral_codes(
      owner TEXT PRIMARY KEY REFERENCES users(id), code TEXT UNIQUE NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS opc_referrals(
      buyer TEXT PRIMARY KEY REFERENCES users(id), code TEXT REFERENCES opc_referral_codes(code) ON DELETE SET NULL,
      attributed INTEGER NOT NULL, catalog TEXT NOT NULL, policy INTEGER NOT NULL, basisPoints INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS opc_referral_retire AFTER INSERT ON account_deletions BEGIN
      DELETE FROM opc_referrals WHERE buyer=NEW.owner;
      DELETE FROM opc_referral_codes WHERE owner=NEW.owner;
    END;
  `);

  ledger.tx(() => {
    db.prepare("INSERT INTO opc_referral_policies VALUES(?,?) ON CONFLICT(version) DO NOTHING").run(policy,basisPoints);
    if (db.prepare("SELECT basisPoints FROM opc_referral_policies WHERE version=?").get(policy).basisPoints !== basisPoints)
      throw new Fault(409,"opc_referral_policy");
  });

  function requireAccount(owner) {
    if (typeof owner !== "string" || !db.prepare("SELECT 1 FROM users WHERE id=?").get(owner))
      throw new Fault(400, "invalid_account");
    ledger.requireOpen(owner);
  }

  function code(owner) {
    return ledger.tx(() => {
      requireAccount(owner);
      db.prepare("INSERT INTO opc_referral_codes VALUES (?,?,?) ON CONFLICT(owner) DO NOTHING")
        .run(owner, randomUUID(), Date.now());
      return db.prepare("SELECT code FROM opc_referral_codes WHERE owner=?").get(owner).code;
    });
  }

  function attribute(buyer, referralCode) {
    return ledger.tx(() => {
      requireAccount(buyer);
      const referrer = typeof referralCode === "string" &&
        db.prepare("SELECT owner FROM opc_referral_codes WHERE code=?").get(referralCode);
      if (!referrer || referrer.owner === buyer ||
          db.prepare("SELECT 1 FROM orders WHERE owner=? AND sku<>'mobile_trial'").get(buyer) ||
          db.prepare("SELECT 1 FROM opc_referrals WHERE buyer=?").get(buyer)) {
        throw new Fault(409, "opc_referral_ineligible");
      }
      requireAccount(referrer.owner);
      db.prepare("INSERT INTO opc_referrals VALUES (?,?,?,?,?,?)")
        .run(buyer, referralCode, Date.now(), version, policy, basisPoints);
    });
  }

  // Operator-only projection. Tax evidence is the retained tax after cumulative refunds on this payment.
  function estimate(buyer, grantId, evidence) {
    const row = db.prepare(`SELECT a.attributed, a.code, a.policy, a.basisPoints, g.id AS grantId,
        g.payment, o.currency, o.amount, o.version, ${disputed} AS disputed,
        COALESCE((SELECT max(r.amount) FROM reversals r WHERE r.payment=g.payment),0) AS refunded
      ${subscriptionRows} JOIN opc_referrals a ON a.buyer=g.owner
      ${paidSubscription}
      AND g.id=? AND a.code IS NOT NULL AND a.catalog=o.version AND a.attributed<=o.created
      AND NOT EXISTS (SELECT 1 FROM reversals r WHERE r.payment=g.payment AND
        (typeof(r.amount)<>'integer' OR r.amount NOT BETWEEN 1 AND o.amount))`)
      .get(buyer, version, grantId);
    if (!row) return null;
    const retained = row.amount - row.refunded;
    if (row.disputed || retained <= 0) return { ...row, status: "withheld", pendingMinor: 0 };
    if (evidence?.payment !== row.payment || evidence.currency !== row.currency ||
        evidence.amount !== row.amount || evidence.refunded !== row.refunded ||
        !Number.isSafeInteger(evidence.retainedTax) || evidence.retainedTax < 0 || evidence.retainedTax > retained) {
      return { ...row, status: "unknown", pendingMinor: null };
    }
    const eligible = retained - evidence.retainedTax;
    return { ...row, status: "pending", eligible, pendingMinor: Number(BigInt(eligible) * BigInt(row.basisPoints) / 10000n) };
  }

  return { code, attribute, estimate };
}
