import { randomBytes } from "node:crypto";
import { Fault, digest } from "../ledger.mjs";
import { commercialPlans } from "./catalog.mjs";

const planIds = commercialPlans.map(p => p.id);
const actions = ["checkout", "upgrade"];
const fields = ["code", "active", "start", "end", "plans", "actions", "bps", "cents", "maxUses", "perBuyer",
  "allowReferral", "funded"];
const noPromo = Object.freeze({ promoCode: "", promoAmount: 0, funded: false, allowReferral: true });
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const subset = (values, choices) => Array.isArray(values) && values.length > 0 &&
  values.length === new Set(values).size && [...values].every(v => choices.includes(v));

function check(ok, reason = "promo_unavailable") {
  if (!ok) throw new Fault(409, reason);
}
const valid = ok => check(ok, "invalid_promotions");

export function promotionPeer(req, proxy) {
  const peer = req.socket.remoteAddress;
  if (!proxy) return peer;
  if (peer !== proxy) throw new Fault(403, "promo_proxy");
  const address = req.headers["x-real-ip"];
  if (typeof address !== "string" || !/^[a-fA-F0-9:.]{2,45}$/.test(address))
    throw new Fault(503, "promo_proxy");
  const ipv6 = address.includes(":") ? address : "::ffff:" + address;
  const canonical = URL.parse("http://[" + ipv6 + "]/")?.hostname;
  if (!canonical) throw new Fault(503, "promo_proxy");
  return canonical;
}

const issued = code => /^[A-Z0-9][A-Z0-9_-]{2,10}-[0-9A-F]{20}$/.test(code);

function normalize(input) {
  const text = typeof input === "string" && input.trim();
  return text && /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,31}$/.test(text) ? text.toUpperCase() : "";
}

function validate(items) {
  valid(Array.isArray(items));
  const codes = new Set();
  return Array.from(items, item => {
    valid(item && typeof item === "object" && !Array.isArray(item) &&
      Object.keys(item).every(field => fields.includes(field)));
    const code = normalize(item.code);
    const { active, start, end, plans, actions: scope, maxUses, perBuyer, allowReferral, funded } = item;
    valid(code && !codes.has(code) && [active, allowReferral, funded].every(flag => typeof flag === "boolean") &&
      integer(start, 0, 8640000000000000) && integer(end, start + 1, 8640000000000000) &&
      subset(plans, planIds) && subset(scope, actions) &&
      integer(maxUses, 1, 2147483647) && integer(perBuyer, 1, maxUses) &&
      Object.hasOwn(item, "bps") !== Object.hasOwn(item, "cents"));
    const percent = Object.hasOwn(item, "bps");
    valid(percent ? integer(item.bps, 1, 9999) : integer(item.cents, 1, 99999999));
    codes.add(code);
    return { code, active, start, end, plans, actions: scope,
      ...(percent ? { bps: item.bps } : { cents: item.cents }), maxUses, perBuyer, allowReferral, funded };
  });
}

export function promotions({ db, get, run, ledger, audit }) {
  const atomic = work => db.isTransaction ? work() : ledger.tx(work);
  atomic(() => db.exec(`
    CREATE TABLE IF NOT EXISTS ai_promo_attempts(
      bucket TEXT PRIMARY KEY NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS ai_promo_expiry ON ai_promo_attempts(expires);
    CREATE TABLE IF NOT EXISTS ai_promo_revisions(revision INTEGER PRIMARY KEY, campaigns TEXT NOT NULL);
    INSERT OR IGNORE INTO ai_promo_revisions VALUES(1,'[]');
    CREATE TABLE IF NOT EXISTS ai_promo_uses(
      request TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL CHECK(action IN ('checkout','upgrade')), plan TEXT NOT NULL, subtotal INTEGER NOT NULL,
      code TEXT NOT NULL, revision INTEGER NOT NULL REFERENCES ai_promo_revisions(revision),
      amount INTEGER NOT NULL CHECK(amount>0 AND subtotal-amount>=100),
      funded INTEGER NOT NULL CHECK(funded IN (0,1)), allowReferral INTEGER NOT NULL CHECK(allowReferral IN (0,1)),
      payment TEXT UNIQUE, released INTEGER NOT NULL DEFAULT 0 CHECK(released IN (0,1)),
      CHECK(released=0 OR payment IS NULL));
    CREATE INDEX IF NOT EXISTS ai_promo_caps ON ai_promo_uses(code,owner) WHERE released=0;
  `));

  function read() {
    const row = get("SELECT * FROM ai_promo_revisions ORDER BY revision DESC LIMIT 1");
    const campaigns = JSON.parse(row.campaigns);
    for (const c of campaigns) if (!issued(c.code)) c.active = false;
    return { revision: row.revision, campaigns };
  }

  function attempt(owner, address) {
    ledger.tx(() => {
      const now = Date.now();
      run("DELETE FROM ai_promo_attempts WHERE expires<=?", now);
      const count = (key, limit) => {
        const result = run(`INSERT INTO ai_promo_attempts VALUES(?,?,1)
          ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 WHERE attempts<?`,
        digest(key), now + 600000, limit);
        if (!result.changes) throw new Fault(429, "promo_limited");
      };
      count("buyer:" + owner, 12);
      count("peer:" + (address || "unknown"), 120);
    });
  }

  function publishFromAdmin(actor, expected, items) {
    const existing = new Set(read().campaigns.map(c => c.code));
    const campaigns = validate(items).map(c => {
      if (existing.has(c.code)) return c;
      valid(c.code.length <= 11);
      return { ...c, code: c.code + "-" + randomBytes(10).toString("hex").toUpperCase() };
    });
    return publish(actor, expected, campaigns);
  }

  function publish(actor, expected, items) {
    const campaigns = validate(items);
    return atomic(() => {
      check(read().revision === expected, "stale_promotions");
      const prior = new Set(read().campaigns.map(c => c.code));
      valid(campaigns.every(c => issued(c.code) || (!c.active && prior.has(c.code))));
      const codes = new Set(campaigns.map(c => c.code));
      for (const { code } of db.prepare("SELECT DISTINCT code FROM ai_promo_uses WHERE released=0").all())
        valid(codes.has(code));
      const revision = expected + 1;
      run("INSERT INTO ai_promo_revisions VALUES(?,?)", revision, JSON.stringify(campaigns));
      audit("promotions", String(revision), { actor, previous: expected, count: campaigns.length });
      return revision;
    });
  }

  function eligible(owner) {
    check(typeof owner === "string" && get(`SELECT 1 FROM users WHERE id=?
      AND NOT EXISTS(SELECT 1 FROM account_deletions WHERE owner=users.id)`, owner));
    const attributed = get("SELECT 1 FROM opc_referrals WHERE buyer=? AND catalog='ai-v1'", owner);
    const now = Date.now();
    return c => {
      if (!c.active || !issued(c.code) || now < c.start || now >= c.end || (attributed && !c.allowReferral)) return false;
      const counts = get(`SELECT count(*) AS total, count(*) FILTER (WHERE owner=?) AS buyer
        FROM ai_promo_uses WHERE code=? AND released=0`, owner, c.code);
      return counts.total < c.maxUses && counts.buyer < c.perBuyer;
    };
  }

  function available(owner) {
    const { campaigns } = read();
    const result = { checkout: false, upgrade: false };
    if (!campaigns.length) return result;
    const canUse = eligible(owner);
    for (const c of campaigns) {
      if (canUse(c)) for (const action of c.actions) result[action] = true;
      if (result.checkout && result.upgrade) break;
    }
    return result;
  }

  function price(policy, owner, action, plan, subtotal, promo) {
    if (promo === undefined || promo === null || promo === "") return noPromo;
    const code = normalize(promo);
    const campaign = policy.campaigns.find(c => c.code === code);
    check(campaign && campaign.actions.includes(action) && campaign.plans.includes(plan) &&
      integer(subtotal, 1, 99999999) && eligible(owner)(campaign));
    const { cents, bps, funded, allowReferral } = campaign;
    const promoAmount = cents ?? Math.floor(subtotal * bps / 10000);
    check(promoAmount > 0 && subtotal - promoAmount >= 100);
    return { promoCode: code, promoAmount, funded, allowReferral };
  }

  const quote = (owner, action, plan, subtotal, promo) => price(read(), owner, action, plan, subtotal, promo);
  const usage = request => get("SELECT * FROM ai_promo_uses WHERE request=?", request);
  const discount = row => ({ promoCode: row.code, promoAmount: row.amount,
    funded: !!row.funded, allowReferral: !!row.allowReferral });

  function reserve(owner, action, plan, subtotal, promo, expectedAmount, request) {
    return atomic(() => {
      check(typeof request === "string" && /^[a-zA-Z0-9_:-]{1,200}$/.test(request));
      const row = usage(request);
      if (row) {
        check(!row.released && !row.payment && row.owner === owner && row.action === action &&
          row.plan === plan && row.subtotal === subtotal && row.code === normalize(promo) && row.amount === expectedAmount);
        return discount(row);
      }
      const policy = read();
      const offer = price(policy, owner, action, plan, subtotal, promo);
      check(offer.promoAmount === expectedAmount);
      if (offer.promoCode) run(`INSERT INTO ai_promo_uses
        (request,owner,action,plan,subtotal,code,revision,amount,funded,allowReferral) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      request, owner, action, plan, subtotal, offer.promoCode, policy.revision, offer.promoAmount,
      Number(offer.funded), Number(offer.allowReferral));
      return offer;
    });
  }

  function redeem(request, payment) {
    return atomic(() => {
      const row = usage(request);
      check(row && !row.released && typeof payment === "string" && /^[a-z][a-z0-9_-]{0,31}:[a-zA-Z0-9_-]{1,255}$/.test(payment));
      if (row.payment) check(row.payment === payment);
      else {
        check(!get("SELECT 1 FROM ai_promo_uses WHERE payment=?", payment));
        run("UPDATE ai_promo_uses SET payment=? WHERE request=?", payment, request);
      }
      return discount(row);
    });
  }

  function release(request) {
    return atomic(() => !!run(`UPDATE ai_promo_uses SET released=1
      WHERE request=? AND released=0 AND payment IS NULL`, request).changes);
  }

  function lookup(request) {
    const row = usage(request);
    return row && !row.released ? discount(row) : undefined;
  }

  return { read, publish, publishFromAdmin, attempt, available, quote, reserve, redeem, release, get: lookup };
}
