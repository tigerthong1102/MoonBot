import { randomUUID } from "node:crypto";
import { digest } from "../ledger.mjs";
import { requireState as check } from "./periods.mjs";

const positive = n => Number.isSafeInteger(n) && n > 0;
const identifier = id => typeof id === "string" && /^[a-zA-Z0-9_.:-]{1,255}$/.test(id);

// Only a provider's server-side payment readback may enter this check.
export async function readPaidSubscription(adapter, p) {
  check(identifier(p?.subscription) && identifier(p.customer) && positive(p.amount) &&
    positive(p.start) && positive(p.end) && p.end > p.start && typeof p.renewal === "boolean",
  "payment_review");
  const sub = await adapter.subscription(p.subscription);
  check(sub?.id === p.subscription && sub.customer === p.customer && sub.state === "active" &&
    sub.amount === p.amount &&
    (p.order == null || sub.order == null || p.order === sub.order) &&
    p.start === sub.previousAt && p.end === sub.nextAt, "payment_review");
  return sub;
}

function terms(offer) {
  const { id, revision, product, amount, currency, interval, seats, software = null, ai = null } = offer;
  check(identifier(id) && positive(revision) && identifier(product) && positive(amount) && Number.isSafeInteger(amount * 10000) &&
    currency === "USD" && interval === "month" && positive(seats) &&
    (software !== null || ai !== null) && (software === null || identifier(software)), "invalid_bundle");
  if (ai !== null)
    check(["member", "organization"].includes(ai.scope) && positive(ai.allowance) &&
      ai.allowance <= amount * 10000 && (ai.scope !== "member" || ai.allowance >= seats), "invalid_bundle");
  return JSON.stringify({ amount, seats, software, ai: ai && { scope: ai.scope, allowance: ai.allowance } });
}

function keyIntent(grant, ai, members, index) {
  if (!ai) return null;
  const { scope, allowance } = ai;
  const shared = scope === "organization";
  const credits = shared ? allowance :
    Math.floor(allowance / members.length) + Number(index < allowance % members.length);
  const keyRef = digest(JSON.stringify([grant, scope, shared ? null : members[index]]));
  return { scope, keyRef, credits };
}

// Creating a bundle authority is explicit. Imports by the individual AI service must never create bundle data.
export function bundleGrants(ledger, adapter) {
  const { db } = ledger;
  const { provider, merchant, environment } = adapter;
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  ledger.tx(() => {
    check(identifier(provider) && identifier(merchant) && ["sandbox", "live"].includes(environment), "wrong_merchant");
    check(!get("SELECT 1 FROM sqlite_master WHERE name='ai_authority'") &&
      !get("SELECT 1 FROM orders LIMIT 1") && !get("SELECT 1 FROM users LIMIT 1"), "separate_ledger_required");
    db.exec(`
      CREATE TABLE IF NOT EXISTS bundle_authority(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        provider TEXT NOT NULL, merchant TEXT NOT NULL, environment TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bundle_offers(plan TEXT NOT NULL, revision INTEGER NOT NULL,
        product TEXT UNIQUE NOT NULL, terms TEXT NOT NULL, PRIMARY KEY(plan,revision));
      CREATE TABLE IF NOT EXISTS bundle_orders(orderId TEXT PRIMARY KEY, organization TEXT NOT NULL,
        customer TEXT NOT NULL, session TEXT UNIQUE NOT NULL, product TEXT NOT NULL REFERENCES bundle_offers(product),
        members TEXT NOT NULL, subscription TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS bundle_periods(payment TEXT PRIMARY KEY, grantId TEXT UNIQUE NOT NULL,
        orderId TEXT NOT NULL REFERENCES bundle_orders(orderId), start INTEGER NOT NULL, end INTEGER NOT NULL,
        UNIQUE(orderId,start));
      CREATE TABLE IF NOT EXISTS bundle_holds(event TEXT PRIMARY KEY, payment TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS bundle_held_payment ON bundle_holds(payment);
    `);
    run("INSERT OR IGNORE INTO bundle_authority VALUES(1,?,?,?)", provider, merchant, environment);
    check(get("SELECT 1 FROM bundle_authority WHERE provider=? AND merchant=? AND environment=?",
      provider, merchant, environment), "wrong_merchant");
  });

  function pin({ order, organization, customer, session, members }, offer) {
    const policy = terms(offer);
    const { id, revision, product, seats } = offer;
    check([order, organization, customer, session].every(identifier) && Array.isArray(members) &&
      members.length === seats && new Set(members).size === seats && [...members].every(identifier), "invalid_assignment");
    const assignment = [order, organization, customer, session, product, JSON.stringify([...members].sort())];
    ledger.tx(() => {
      run("INSERT OR IGNORE INTO bundle_offers VALUES(?,?,?,?)", id, revision, product, policy);
      check(get("SELECT 1 FROM bundle_offers WHERE plan=? AND revision=? AND product=? AND terms=?",
        id, revision, product, policy), "bundle_changed");
      run(`INSERT OR IGNORE INTO bundle_orders(orderId,organization,customer,session,product,members)
        VALUES(?,?,?,?,?,?)`, ...assignment);
      check(get(`SELECT 1 FROM bundle_orders WHERE orderId=? AND organization=? AND customer=?
        AND session=? AND product=? AND members=?`, ...assignment), "assignment_changed");
    });
  }

  async function reconcile(payment) {
    check(identifier(payment), "payment_review");
    const recorded = () => get("SELECT grantId FROM bundle_periods WHERE payment=?", payment)?.grantId;
    const prior = recorded();
    if (prior) return prior;
    const p = await adapter.payment(payment);
    check(p?.id === payment && p.currency === "USD", "payment_review");
    const sub = await readPaidSubscription(adapter, p);
    const duration = p.end - p.start;
    check(!p.planChange && !sub.scheduled && identifier(sub.order) &&
      duration >= 28 * 86400000 && duration <= 31 * 86400000 + (p.renewal ? 0 : 300000), "payment_review");
    return ledger.tx(() => {
      const duplicate = recorded();
      if (duplicate) return duplicate;
      const c = get(`SELECT o.*,f.terms FROM bundle_orders o JOIN bundle_offers f USING(product)
        WHERE orderId=?`, sub.order);
      check(c && c.product === sub.product && c.customer === p.customer &&
        JSON.parse(c.terms).amount === p.amount, "payment_review");
      if (p.renewal) {
        const last = get("SELECT max(end) AS boundary FROM bundle_periods WHERE orderId=?", c.orderId);
        check(c.subscription === sub.id && (p.session == null || p.session === c.session) &&
          last.boundary === p.start, "renewal_review");
      } else {
        check(!c.subscription && p.order === c.orderId && p.session === c.session &&
          !get("SELECT 1 FROM bundle_orders WHERE subscription=?", sub.id), "payment_review");
        run("UPDATE bundle_orders SET subscription=? WHERE orderId=?", sub.id, c.orderId);
      }
      const grant = randomUUID();
      run("INSERT INTO bundle_periods VALUES(?,?,?,?,?)", payment, grant, c.orderId, p.start, p.end);
      return grant;
    });
  }

  function hold(raw, headers) {
    const event = adapter.delivery(raw, headers);
    check(event?.kind === "hold" && identifier(event.id) && identifier(event.resource), "invalid_hold");
    ledger.tx(() => {
      run("INSERT OR IGNORE INTO bundle_holds VALUES(?,?)", event.id, event.resource);
      check(get("SELECT 1 FROM bundle_holds WHERE event=? AND payment=?", event.id, event.resource), "event_conflict");
    });
  }

  function current(order, organization, member) {
    const now = Date.now();
    const row = get(`SELECT f.plan,f.revision,f.terms,o.members,p.grantId,p.start,p.end FROM bundle_periods p
      JOIN bundle_orders o USING(orderId) JOIN bundle_offers f USING(product)
      WHERE o.orderId=? AND o.organization=? AND p.start<=? AND p.end>?
      AND NOT EXISTS(SELECT 1 FROM bundle_holds h WHERE h.payment=p.payment)`, order, organization, now, now);
    if (!row) return null;
    const members = JSON.parse(row.members);
    const index = members.indexOf(member);
    if (index < 0) return null;
    ledger.requireOpen(member);
    const { plan, revision, grantId, start, end } = row;
    const { software, ai } = JSON.parse(row.terms);
    return { plan, revision, grantId, start, end, software, ai: keyIntent(grantId, ai, members, index) };
  }

  return { pin, reconcile, hold, current };
}
