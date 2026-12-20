import { initializeRisk } from "./cost-risk.mjs";
import { offers } from "./offers.mjs";
import { randomUUID } from "node:crypto";
import { Fault } from "../ledger.mjs";
import { commissions } from "./commissions.mjs";
import { planFor } from "./catalog.mjs";

export function requestDelay(get, owner, now) {
  const row = get(
    "SELECT created FROM requests WHERE owner=? AND created>? ORDER BY created DESC LIMIT 1 OFFSET 9",
    owner, now - 60000,
  );
  return row ? Math.min(60000, row.created + 60000 - now) : 0;
}

export function requireState(ok, code = "review_required") {
  if (!ok) throw new Fault(409, code);
}

const contractsSchema = `CREATE TABLE IF NOT EXISTS ai_contracts(orderId TEXT PRIMARY KEY REFERENCES orders(id), owner TEXT NOT NULL, retired INTEGER NOT NULL DEFAULT 0,
        subscription TEXT UNIQUE, updated INTEGER DEFAULT 0, state TEXT NOT NULL, nextPlan TEXT, renew INTEGER, nextAt INTEGER,revision INTEGER NOT NULL DEFAULT 1);`;

export function periods(ledger, environment, { followWorkspace = false, commercial = false } = {}) {
  const { db } = ledger;
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  requireState(["sandbox", "live"].includes(environment));
  const requireIndividualLedger = () =>
    requireState(!get("SELECT 1 FROM sqlite_master WHERE name='bundle_authority'"), "separate_ledger_required");
  requireIndividualLedger();
  db.exec("PRAGMA synchronous=FULL");
  const audit = (action, subject, detail) =>
    run(
      "INSERT INTO ai_history(at,action,subject,detail) VALUES(?,?,?,?)",
      Date.now(),
      action,
      subject,
      JSON.stringify(detail),
    );
  ledger.tx(() => {
    // A competing initializer can claim a fresh database before BEGIN IMMEDIATE.
    requireIndividualLedger();
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_authority(singleton INTEGER PRIMARY KEY CHECK(singleton=1), environment TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ai_usage_notices(version INTEGER PRIMARY KEY, first INTEGER NOT NULL,
        second INTEGER NOT NULL, third INTEGER NOT NULL,
        CHECK(first>0 AND first<second AND second<third AND third<100));
      INSERT OR IGNORE INTO ai_usage_notices VALUES(1,50,80,95);
      CREATE TABLE IF NOT EXISTS ai_controls(scope TEXT PRIMARY KEY, paused INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ai_history(id INTEGER PRIMARY KEY, at INTEGER, action TEXT, subject TEXT, detail TEXT);
      CREATE TABLE IF NOT EXISTS ai_customers(owner TEXT PRIMARY KEY REFERENCES users(id), customer TEXT UNIQUE);
      ${contractsSchema}
      CREATE TABLE IF NOT EXISTS ai_periods(grantId TEXT PRIMARY KEY REFERENCES grants(id), plan TEXT NOT NULL,
        ceiling INTEGER, frozen INTEGER DEFAULT 0, fee INTEGER, tax INTEGER, invoice TEXT);
      CREATE TABLE IF NOT EXISTS ai_commissions(payment TEXT PRIMARY KEY, affiliate TEXT, policy INTEGER,
        eligible INTEGER, amount INTEGER, state TEXT, releaseAt INTEGER, payout TEXT UNIQUE);

  CREATE TABLE IF NOT EXISTS ai_adjustments(id TEXT PRIMARY KEY,payment TEXT NOT NULL,action TEXT NOT NULL,
    status TEXT NOT NULL,updated TEXT NOT NULL,subtotal INTEGER NOT NULL,tax INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS adjustment_payment ON ai_adjustments(payment);
  CREATE TABLE IF NOT EXISTS ai_retained(payment TEXT PRIMARY KEY,subtotal INTEGER NOT NULL,tax INTEGER NOT NULL,
    resolution TEXT NOT NULL,evidence TEXT NOT NULL,reviewedBy TEXT);

      CREATE TABLE IF NOT EXISTS ai_adjustment_notifications(event TEXT PRIMARY KEY,status TEXT,updated TEXT);
      CREATE TABLE IF NOT EXISTS ai_adjustment_holds(payment TEXT, event TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS ai_events(id TEXT PRIMARY KEY, kind TEXT, resource TEXT, occurred TEXT,
        hash TEXT, state TEXT, attempts INTEGER DEFAULT 0, nextAt INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS ai_event_payment ON ai_events(resource)
        WHERE kind IN ('transaction.paid','transaction.completed');
    `);
    if (!all("PRAGMA table_info(ai_contracts)").some((column) => column.name === "updated"))
      db.exec("ALTER TABLE ai_contracts ADD COLUMN updated INTEGER DEFAULT 0");
    const columns = all("PRAGMA table_info(ai_contracts)");
    if (!columns.some((col) => col.name === "retired")) {
      if (!columns.some((col) => col.name === "revision"))
        db.exec("ALTER TABLE ai_contracts ADD COLUMN revision INTEGER NOT NULL DEFAULT 1");
      db.exec(`ALTER TABLE ai_contracts RENAME TO ai_contracts_previous;
      ${contractsSchema}

      INSERT INTO ai_contracts(orderId,owner,subscription,updated,state,nextPlan,renew,nextAt,revision)
      SELECT orderId,owner,subscription,updated,state,nextPlan,renew,nextAt,revision FROM ai_contracts_previous;
      DROP TABLE ai_contracts_previous;`);
    }
    if (!all("PRAGMA table_info(ai_contracts)").some((col) => col.name === "scheduledAction"))
      db.exec("ALTER TABLE ai_contracts ADD COLUMN scheduledAction TEXT");
    initializeRisk({ db, get, all, run, audit });
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS current_contract ON ai_contracts(owner) WHERE retired=0");
    if (!get("SELECT 1 FROM ai_authority")) {
      requireState(
        !get("SELECT 1 FROM users LIMIT 1") && !get("SELECT 1 FROM orders LIMIT 1"),
        "pilot_data_refused",
      );
      run("INSERT INTO ai_authority VALUES(1,?)", environment);
      for (const control of ["checkout", "inference", "provision"])
        run("INSERT INTO ai_controls VALUES(?,1)", control);
    }
    requireState(get("SELECT environment FROM ai_authority").environment === environment, "wrong_environment");
    if (!get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_payment_observations'")) {
      db.exec(`
        CREATE TABLE ai_payment_observations(payment TEXT PRIMARY KEY, status TEXT, observed INTEGER);
        UPDATE ai_events SET state='review'
          WHERE state='processed' AND kind IN ('transaction.paid','transaction.completed')
            AND resource IN (
              SELECT o.session FROM orders o JOIN ai_contracts c ON c.orderId=o.id
              WHERE o.currency='USD' AND c.state='pending' AND c.retired=0 AND c.subscription IS NULL
                AND o.state='dispatching' AND o.session IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.orderId=o.id OR g.payment=o.session)
            );
      `);
    }
  });

  const catalog = offers({ ledger, get, run, audit, followWorkspace, commercial });
  const referrals = commissions({ ledger, get, run, audit });
  const contract = (owner, orderId = null) =>
    get(
      "SELECT c.*,o.currency,o.state AS phase,o.sku,o.session,o.url,u.customer FROM ai_contracts c JOIN orders o ON o.id=c.orderId JOIN ai_customers u ON u.owner=c.owner WHERE c.owner=? AND ((? IS NULL AND c.retired=0) OR c.orderId=?)",
      owner,
      orderId,
      orderId,
    );
  function enabled(scope, owner) {
    ledger.requireOpen(owner);
    requireState(
      get("SELECT paused FROM ai_controls WHERE scope=?", scope)?.paused === 0 &&
        !get("SELECT 1 FROM ai_controls WHERE scope=? AND paused=1", "owner:" + owner),
      "service_paused",
    );
  }
  function restartable(c) {
    return !!(
      c?.subscription &&
      !c.retired &&
      c.state === "canceled" &&
      !c.renew &&
      !get("SELECT 1 FROM grants WHERE owner=? AND end>?", c.owner, Date.now())
    );
  }
  const atomic = (work) => (db.isTransaction ? work() : ledger.tx(work));
  function coverage(action, funds = store.funding) {
    if (environment === "live") requireState(funds && funds === store.funding, "funding_unknown");
    funds?.requireCoverage(action);
  }
  function order(owner, planId, expected = 1, restart = null, vndAmount = null) {
    planFor(planId);
    return atomic(() => {
      enabled("checkout", owner);
      const revision = catalog.sale(planId, expected);
      const p = catalog.read(revision).plans.find((x) => x.id === planId);
      const current = contract(owner);
      if (vndAmount !== null)
        requireState(!current && !restart && Number.isSafeInteger(vndAmount) && vndAmount > 0, "invalid_order");
      if (restart) {
        requireState(current?.orderId === restart && restartable(current), "subscription_changed");
        run("UPDATE ai_contracts SET retired=1 WHERE orderId=?", restart);
        audit("retire", restart, { owner });
      } else if (current) {
        requireState(
          current.currency === "USD" &&
            current.sku === p.id &&
            current.state === "pending" &&
            (current.url || current.phase === "pending"),
          "checkout_in_review",
        );
        coverage(environment === "live" && current.url ? "resume" : "checkout");
        return current;
      }
      const id = randomUUID();
      run("INSERT INTO ai_customers(owner) VALUES(?) ON CONFLICT DO NOTHING", owner);
      run(
        "INSERT INTO orders(id,owner,sku,version,amount,currency,credits,created) VALUES(?,?,?,?,?,?,?,?)",
        id,
        owner,
        p.id,
        p.version,
        vndAmount ?? p.amount,
        vndAmount === null ? p.currency : "VND",
        p.allowance,
        Date.now(),
      );
      run("INSERT INTO ai_contracts(orderId,owner,state,revision) VALUES(?,?,'pending',?)", id, owner, revision);
      coverage("checkout");
      audit("order", id, p.id);
      return contract(owner);
    });
  }
  function verifiedVndOrder(order, payment) {
    return get(
      "SELECT 1 FROM vn_payments v JOIN orders o ON v.orderId=o.id WHERE v.orderId=? AND v.status='paid' AND v.amount=o.amount AND 'payos:'||v.link=? AND v.verified IS NOT NULL",
      order,
      payment,
    );
  }
  function grant(c, { payment, subscription, plan, start, end, fee, tax, invoice, confirmedInitialWindow = false }) {
    planFor(plan);
    return atomic(() => {
      ledger.requireOpen(c.owner);
      const current = contract(c.owner, c.orderId);
      const p = catalog.read(current?.revision).plans.find((x) => x.id === plan);
      requireState(p, "unknown_plan");
      const domestic = current?.currency === "VND";
      requireState(
        current?.orderId === c.orderId &&
          subscription &&
          payment &&
          (domestic
            ? subscription === payment && verifiedVndOrder(current.orderId, payment)
            : current?.currency === "USD" && current.customer === c.customer && c.customer),
      );
      requireState(
        Number.isSafeInteger(start) &&
          Number.isSafeInteger(end) &&
          end - start >= 28 * 86400000 &&
          // Dodo starts the first period when charging begins but calculates the
          // next billing date on success. Keep both provider timestamps intact.
          end - start <= 31 * 86400000 + (confirmedInitialWindow && !domestic ? 300000 : 0),
      );
      const existing = get(
        "SELECT g.*,p.plan FROM grants g JOIN ai_periods p ON p.grantId=g.id WHERE g.payment=?",
        payment,
      );
      if (existing) {
        requireState(
          existing.orderId === c.orderId &&
            existing.start === start &&
            existing.end === end &&
            existing.plan === plan &&
            current.subscription === subscription,
        );
        return existing.id;
      }
      requireState(!current.retired, "historical_payment_review");
      const last = get("SELECT max(end) AS boundary FROM grants WHERE orderId=?", c.orderId).boundary;
      if (last === null) {
        requireState(current.session === payment && current.sku === p.id && !current.subscription);
        requireState(!get("SELECT 1 FROM grants WHERE owner=? AND end>?", c.owner, start), "overlapping_payment");
      } else
        requireState(
          !domestic &&
            last === start &&
            current.subscription === subscription &&
            (current.nextPlan === plan ||
              get(
                "SELECT plan FROM ai_periods JOIN grants ON grants.id=grantId WHERE owner=? AND end=?",
                c.owner,
                start,
              ).plan === plan),
          "renewal_review",
        );
      const id = randomUUID();
      run(
        "UPDATE ai_contracts SET subscription=?,nextPlan=CASE WHEN nextPlan=? THEN NULL ELSE nextPlan END WHERE orderId=?",
        subscription,
        plan,
        c.orderId,
      );
      run("UPDATE orders SET state='paid' WHERE id=?", c.orderId);
      run(
        "INSERT INTO grants(id,payment,owner,orderId,start,end,credits) VALUES(?,?,?,?,?,?,?)",
        id,
        payment,
        c.owner,
        c.orderId,
        start,
        end,
        p.allowance,
      );
      run("INSERT INTO ai_periods(grantId,plan,fee,tax,invoice) VALUES(?,?,?,?,?)", id, p.id, fee, tax, invoice);
      if (!domestic) referrals.accrue(c.owner, payment, p);
      if (get("SELECT 1 FROM ai_adjustment_holds WHERE payment=?", payment))
        freezeInTransaction(payment, "prior_adjustment");
      audit("grant", id, { payment, plan, start, end });
      return id;
    });
  }
  function freezeInTransaction(payment, reason) {
    run("UPDATE ai_periods SET frozen=1 WHERE grantId IN (SELECT id FROM grants WHERE payment=?)", payment);
    run(
      "UPDATE ai_commissions SET state=CASE WHEN payout IS NOT NULL OR state IN ('paid','recover') THEN 'recover' ELSE 'withheld' END WHERE payment=?",
      payment,
    );
    audit("hold", payment, reason);
  }
  const freeze = (payment, reason) => ledger.tx(() => freezeInTransaction(payment, reason));
  function current(owner, now = Date.now()) {
    return get(
      `SELECT g.*,c.revision,p.plan,p.frozen,p.ceiling,c.state,c.renew,c.nextAt,c.nextPlan,
      COALESCE((SELECT sum(a.held) FROM allocations a JOIN requests r ON r.owner=a.owner AND r.id=a.request
       WHERE a.grantId=g.id AND r.state='held'),0) pending
      FROM grants g JOIN ai_periods p ON p.grantId=g.id JOIN ai_contracts c ON c.orderId=g.orderId
      WHERE c.retired=0 AND g.owner=? AND g.start<=? AND g.end>?`,
      owner,
      now,
      now,
    );
  }
  function active(owner, now = Date.now()) {
    enabled("inference", owner);
    const g = current(owner, now);
    requireState(g && !g.frozen && g.state === "active", "no_active_period");
    return g;
  }
  function requireAllowance(owner, grantId, amount, ceiling, now = Date.now()) {
    const g = active(owner, now);
    requireState(
      g.id === grantId &&
        Number.isSafeInteger(amount) &&
        amount > 0 &&
        Number.isSafeInteger(ceiling) &&
        g.spent + amount <= Math.min(ceiling, g.credits, g.ceiling ?? g.credits),
      "allowance_exhausted",
    );
    return g;
  }
  function reserve(owner, grantId, id, model, amount, ceiling, record, funds = store.funding) {
    return ledger.tx(() => {
      const now = Date.now();
      const g = requireAllowance(owner, grantId, amount, ceiling, now);
      requireState(!get("SELECT 1 FROM ai_controls WHERE scope=? AND paused=1", "model:" + model), "model_paused");
      catalog.admit(g, model, amount, now);
      requireState(!requestDelay(get, owner, now), "rate_limit");
      coverage("dispatch", funds);
      ledger.assertRequestPayer(owner, id, "managed");
      run(
        "INSERT INTO requests(id,owner,fingerprint,state,created) VALUES(?,?,?,'held',?)",
        id,
        owner,
        grantId,
        now,
      );
      run("INSERT INTO usage_details(owner,requestId,model) VALUES(?,?,?)", owner, id, model);
      run("INSERT INTO allocations VALUES(?,?,?,?)", owner, id, g.id, amount);
      record?.(amount);
      run("UPDATE grants SET spent=spent+? WHERE id=?", amount, g.id);
    });
  }
  function noticePolicy() {
    const { version, first, second, third } = get("SELECT * FROM ai_usage_notices ORDER BY version DESC LIMIT 1");
    return { version, thresholds: [first, second, third] };
  }
  function publishNotices(actor, expected, thresholds) {
    ledger.tx(() => {
      const previous = noticePolicy();
      requireState(previous.version === expected, "stale_notices");
      requireState(
        Array.isArray(thresholds) && thresholds.length === 3 &&
          thresholds.every((n, i) => Number.isInteger(n) && n > (i ? thresholds[i - 1] : 0) && n < 100),
        "invalid_notices",
      );
      if (previous.thresholds.every((n, i) => n === thresholds[i])) return;
      const version = expected + 1;
      run("INSERT INTO ai_usage_notices VALUES(?,?,?,?)", version, ...thresholds);
      audit("notices", String(version), { actor, previous: previous.thresholds, thresholds });
    });
  }
  function noticeAt(g) {
    const { thresholds } = noticePolicy();
    if (thresholds[0] === 50 && thresholds[1] === 80 && thresholds[2] === 95) return undefined;
    if (g.spent >= g.credits) return 100;
    return thresholds.findLast((n) => BigInt(g.spent) * 100n >= BigInt(g.credits) * BigInt(n)) ?? 0;
  }
  const store = {
    noticePolicy,
    publishNotices,
    noticeAt,
    ledger,
    db,
    get,
    run,
    all,
    audit,
    catalog,
    referrals,
    contract,
    restartable,
    enabled,
    order,
    grant,
    freeze,
    freezeInTransaction,
    current,
    active,
    requireAllowance,
    reserve,
    environment,
  };
  return store;
}
