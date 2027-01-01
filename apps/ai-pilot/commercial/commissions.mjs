import { Fault } from "../ledger.mjs";
import { friendMinimum, friendReferrals } from "./friend-referrals.mjs";
import { opcReferrals } from "../opc-commercial.mjs";
import { commercialPlans, plans } from "./catalog.mjs";

const initial = {
  periods: 1,
  renewals: false,
  holdDays: 30,
  minimumCents: 0,
  methods: [],
  fraudReview: true,
  eligiblePlans: plans.map((p) => p.id),
};
function requireValid(ok, code = "commission_review") {
  if (!ok) throw new Fault(409, code);
}
function validate(input) {
  const { periods, renewals, holdDays, minimumCents, methods, fraudReview, eligiblePlans, basisPoints = 1000 } = input ?? {};
  const allowed = (items, choices) =>
    Array.isArray(items) && items.length === new Set(items).size && items.every((v) => choices.includes(v));
  requireValid(
    Number.isSafeInteger(basisPoints) && basisPoints >= 1 && basisPoints <= 10000 &&
    Number.isSafeInteger(periods) &&
      periods >= 1 &&
      periods <= 120 &&
      typeof renewals === "boolean" &&
      (renewals ? periods > 1 : periods === 1) &&
      Number.isSafeInteger(holdDays) &&
      holdDays >= 0 &&
      holdDays <= 365 &&
      Number.isSafeInteger(minimumCents) &&
      minimumCents >= 0 &&
      minimumCents <= 100000000 &&
      typeof fraudReview === "boolean" &&
      allowed(methods, ["bank_transfer", "paypal"]) &&
      allowed(
        eligiblePlans,
        commercialPlans.map((p) => p.id),
      ),
    "invalid_referral_policy",
  );
  return { periods, renewals, holdDays, minimumCents, methods, fraudReview, eligiblePlans, basisPoints };
}

export function commissionAmount(eligible, basisPoints) {
  requireValid(Number.isSafeInteger(eligible) && eligible >= 0 &&
    Number.isSafeInteger(basisPoints) && basisPoints > 0 && basisPoints <= 10000);
  return Number(BigInt(eligible) * BigInt(basisPoints) / 10000n);
}

export function commissions({ ledger, get, run, audit }) {
  const { db } = ledger;
  const opc = (version, basisPoints = 1000) =>
    opcReferrals(ledger, { opcSandboxCatalogVersion: "ai-v1", opcReferralPolicy: { version, basisPoints } });
  const { code } = opc(1);
  ledger.tx(() => {
    db.exec(`
      CREATE INDEX IF NOT EXISTS ai_commission_review ON ai_commissions(state, releaseAt, payment);
      CREATE TABLE IF NOT EXISTS ai_referral_terms(
        version INTEGER PRIMARY KEY REFERENCES opc_referral_policies(version), settings TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ai_payouts(
        reference TEXT PRIMARY KEY, affiliate TEXT NOT NULL, policy INTEGER NOT NULL,
        amount INTEGER NOT NULL, method TEXT NOT NULL, operator TEXT NOT NULL, recorded INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ai_payout_items(
        payment TEXT PRIMARY KEY REFERENCES ai_commissions(payment), reference TEXT NOT NULL REFERENCES ai_payouts(reference),
        amount INTEGER NOT NULL);
    `);
    run("INSERT OR IGNORE INTO ai_referral_terms VALUES(1,?)", JSON.stringify(initial));
  });
  function policy(version) {
    const row =
      version === undefined
        ? get("SELECT * FROM ai_referral_terms ORDER BY version DESC LIMIT 1")
        : get("SELECT * FROM ai_referral_terms WHERE version=?", version);
    requireValid(row, "unknown_referral_policy");
    return { version: row.version, ...validate(JSON.parse(row.settings)) };
  }
  const friends = friendReferrals({ ledger, get, run, audit }, policy);
  function publish(actor, expected, input) {
    const terms = validate(input);
    return ledger.tx(() => {
      requireValid(policy().version === expected, "stale_referral_policy");
      const next = expected + 1;
      run("INSERT INTO opc_referral_policies VALUES(?,?)", next, terms.basisPoints);
      run("INSERT INTO ai_referral_terms VALUES(?,?)", next, JSON.stringify(terms));
      audit("referral_policy", actor, { version: next, ...terms });
      return next;
    });
  }
  function attribute(buyer, referralCode, expected = policy().version) {
    const current = policy();
    requireValid(current.version === expected, "stale_referral_policy");
    opc(current.version, current.basisPoints).attribute(buyer, referralCode);
  }
  function accrue(buyer, payment, plan) {
    requireValid(db.isTransaction);
    const row = get(
      `SELECT r.policy,r.basisPoints,coalesce(k.owner,a.owner) AS owner,r.code IS NULL AS friend,
        f.invitedBy IN (SELECT code FROM ai_unconfirmed_sources) AS unconfirmed FROM opc_referrals r
      LEFT JOIN opc_referral_codes k ON k.code=r.code
      LEFT JOIN ai_friend_profiles f ON f.owner=r.buyer AND f.policy=r.policy AND r.code IS NULL
      LEFT JOIN ai_friend_profiles a ON a.code=f.invitedBy
      WHERE r.buyer=? AND r.catalog='ai-v1' AND (k.owner IS NOT NULL OR
        (f.invitedBy IS NOT NULL AND f.invitedBy NOT IN (SELECT code FROM ai_retired_friend_codes)))`,
      buyer,
    );
    if (!row) return;
    const terms = policy(row.policy);
    requireValid(row.owner !== buyer && row.basisPoints === terms.basisPoints);
    const ordinal = row.friend
      ? get("SELECT count(*) AS n FROM grants g JOIN ai_periods p ON p.grantId=g.id WHERE g.owner=?", buyer).n
      : get("SELECT count(*) AS n FROM grants WHERE owner=?", buyer).n;
    const exceedsCheckoutLimit = !row.friend &&
      (ordinal > terms.periods || (!terms.renewals && ordinal !== 1));
    if (!terms.eligiblePlans.includes(plan.id) || exceedsCheckoutLimit) return;
    const amount = commissionAmount(plan.amount, terms.basisPoints);
    if (!amount) return;
    run(
      "INSERT INTO ai_commissions VALUES(?,?,?,?,?,?,?,NULL)",
      payment,
      row.owner,
      row.policy,
      plan.amount,
      amount,
      row.friend && !row.unconfirmed ? "approved" : "pending",
      Date.now() + (row.friend ? 0 : terms.holdDays * 86400000),
    );
    if (row.friend) run("INSERT INTO ai_friend_rewards VALUES(?)", payment);
    audit("commission", payment, { amount, ordinal, policy: row.policy });
  }
  function queue({ state, cursor }) {
    requireValid(["pending", "recover", "approved", "withheld", "paid"].includes(state));
    if (cursor !== undefined)
      requireValid(cursor?.state === state && Number.isSafeInteger(cursor.releaseAt) &&
        typeof cursor.payment === "string" && cursor.payment.length > 0 && cursor.payment.length <= 100);
    const now = Date.now();
    const rows = db.prepare(
      `SELECT c.payment,c.affiliate,c.policy,c.eligible,c.amount,c.releaseAt,
       coalesce(i.reference,c.payout) AS reference,i.amount AS recorded,
       f.review AS reviewFlag, f.invitedBy AS friendCode
       FROM ai_commissions c LEFT JOIN ai_payout_items i ON i.payment=c.payment
       LEFT JOIN grants g ON g.payment=c.payment
       LEFT JOIN ai_friend_profiles f ON f.owner=g.owner AND f.policy=c.policy
       WHERE c.state=? ${cursor ? "AND (c.releaseAt,c.payment)>(?,?)" : ""}
       ORDER BY c.releaseAt,c.payment LIMIT 26`,
    ).all(state, ...(cursor ? [cursor.releaseAt, cursor.payment] : []));
    const more = rows.length > 25;
    if (more) rows.pop();
    const last = rows.at(-1);
    return { rows, now, next: more ? { state, releaseAt: last.releaseAt, payment: last.payment } : null };
  }
  function approve(actor, payment, reviewed, expected) {
    ledger.tx(() => {
      const row = get("SELECT * FROM ai_commissions WHERE payment=?", payment);
      requireValid(
        row?.state === "pending" && !!row.affiliate && row.amount > 0 && row.releaseAt <= Date.now() && row.affiliate !== actor,
      );
      if (expected !== undefined)
        requireValid(expected?.amount === row.amount && expected.eligible === row.eligible &&
          expected.policy === row.policy && expected.affiliate === row.affiliate, "commission_changed");
      ledger.requireOpen(row.affiliate);
      friends.checkPayment(payment, actor);
      requireValid(!policy(row.policy).fraudReview || reviewed === true, "fraud_review_required");
      run("UPDATE ai_commissions SET state='approved' WHERE payment=?", payment);
      audit("approve", payment, { actor, reviewed: reviewed === true, amount: row.amount });
    });
  }
  function effectiveMethods(terms, current) {
    return current.methods.filter((method) => !terms.methods.length || terms.methods.includes(method));
  }
  function statement(affiliate) {
    const current = policy();
    const groups = db
      .prepare(
        `SELECT c.policy,c.state,count(*) n,sum(c.amount) amount,
           sum(CASE WHEN c.state='paid' AND r.payment IS NOT NULL THEN coalesce(i.amount,c.amount) ELSE i.amount END) recorded,
           t.settings,r.payment IS NOT NULL AS friend
         FROM ai_commissions c LEFT JOIN ai_payout_items i ON i.payment=c.payment
         LEFT JOIN ai_friend_rewards r ON r.payment=c.payment
         LEFT JOIN ai_referral_terms t ON t.version=c.policy
         WHERE c.affiliate=? GROUP BY c.policy,c.state,friend ORDER BY c.policy DESC,c.state,friend`,
      )
      .all(affiliate);
    const minimum = friendMinimum(get, affiliate);
    const referrals = groups.map(({ settings, friend, ...row }) => {
      if (!settings) return row;
      const terms = validate(JSON.parse(settings));
      return { ...row, ...(friend && { friend: true }), minimumCents: friend ? minimum : terms.minimumCents, methods: effectiveMethods(terms, current) };
    });
    const balances = new Map();
    for (const row of referrals) {
      if (!row.friend) continue;
      const state = ["approved", "paid"].includes(row.state) ? row.state : "held";
      const total = balances.get(state) ?? { friend: true, state, amount: 0, recorded: null, minimumCents: minimum };
      total.amount += row.amount;
      if (row.recorded != null) total.recorded = (total.recorded ?? 0) + row.recorded;
      balances.set(state, total);
    }
    const commissionSummary = [...balances.values(), ...referrals.filter(row => !row.friend)];
    return { referrals, commissionSummary, referralTerms: current };
  }
  function record(actor, { payments, method, reference, amount }) {
    requireValid(
      Array.isArray(payments) &&
        payments.length > 0 &&
        payments.length <= 500 &&
        new Set(payments).size === payments.length &&
        payments.every((p) => typeof p === "string" && p.length <= 100) &&
        typeof reference === "string" &&
        /^[A-Za-z0-9_-]{6,80}$/.test(reference) &&
        Number.isSafeInteger(amount),
    );
    ledger.tx(() => {
      const rows = payments.map((p) => get(`SELECT c.*,r.payment IS NOT NULL AS friend FROM ai_commissions c
        LEFT JOIN ai_friend_rewards r ON r.payment=c.payment WHERE c.payment=?`, p));
      const first = rows[0];
      requireValid(
        first &&
          !!first.affiliate && first.affiliate !== actor &&
          rows.every(
            (r) =>
              r?.state === "approved" &&
              !r.payout &&
              r.affiliate === first.affiliate &&
              r.policy === first.policy &&
              r.friend === first.friend &&
              r.releaseAt <= Date.now() &&
              r.amount > 0,
          ),
      );
      ledger.requireOpen(first.affiliate);
      for (const payment of payments) friends.checkPayment(payment, actor);
      const terms = policy(first.policy);
      requireValid(effectiveMethods(terms, policy()).includes(method), "payout_method");
      const minimum = first.friend ? friendMinimum(get, first.affiliate) : terms.minimumCents;
      if (first.friend) requireValid(!get("SELECT 1 FROM ai_commissions WHERE affiliate=? AND state='recover'", first.affiliate),
        "commission_recovery");
      requireValid(
        rows.reduce((sum, r) => sum + r.amount, 0) === amount && amount >= minimum,
        "payout_amount",
      );
      // Client-supplied verification flags cannot authorize a payout.
      requireValid(!first.friend, "payout_verification_required");
      requireValid(
        !get("SELECT 1 FROM ai_payouts WHERE reference=?", reference) &&
          !get("SELECT 1 FROM ai_commissions WHERE payout=?", reference),
        "duplicate_payout",
      );
      run(
        "INSERT INTO ai_payouts VALUES(?,?,?,?,?,?,?)",
        reference,
        first.affiliate,
        first.policy,
        amount,
        method,
        actor,
        Date.now(),
      );
      for (const row of rows) {
        run("INSERT INTO ai_payout_items VALUES(?,?,?)", row.payment, reference, row.amount);
        run("UPDATE ai_commissions SET state='paid' WHERE payment=?", row.payment);
      }
      audit("paid", reference, { actor, amount, method, count: rows.length });
    });
  }
  return { code, attribute, policy, publish, accrue, approve, queue, statement, record, friends };
}
