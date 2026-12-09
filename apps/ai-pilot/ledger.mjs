import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { budgetExposure, initializeManagedBudget } from "./managed-budget.mjs";

export class Fault extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}
export const digest = (value) => createHash("sha256").update(value).digest("hex");
export function catalog(file) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  const integer = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max;
  if (
    !data.version ||
    !/^[a-z]{3}$/.test(data.currency) ||
    !/^[\w.-]+\/[\w.-]+$/.test(data.model) ||
    !integer(data.maxOutput, 32768) ||
    !integer(data.keyLimitUsd, 1000) ||
    ![data.maxPromptUsdPerMillion, data.maxOutputUsdPerMillion].every(
      (n) => n > 0 && n <= 100 && Number.isFinite(n),
    ) ||
    Object.keys(data.offers).sort().join() !== "annual,monthly,topup" ||
    Object.values(data.offers).some(
      (o) => !integer(o.amountMinor, 99999999) || !integer(o.creditMicros, 1000000000),
    )
  ) {
    throw new Fault(503, "invalid_catalog");
  }
  if (data.mobileModels != null) {
    const ids = new Set([data.model]);
    if (!Array.isArray(data.mobileModels) || data.mobileModels.length > 31) throw new Fault(503,"invalid_catalog");
    for (const item of data.mobileModels) {
      if (!item || typeof item.model !== "string" || item.model.length > 160 || !/^[\w.-]+\/[\w.-]+$/.test(item.model)
        || ids.has(item.model) || !integer(item.maxOutput,32768)
        || ![item.maxPromptUsdPerMillion,item.maxOutputUsdPerMillion].every(n => Number.isFinite(n) && n > 0 && n <= 100))
        throw new Fault(503,"invalid_catalog");
      ids.add(item.model);
    }
  }
  if (data.managedLimits != null) {
    for (const field of ["monthlyMicros", "dailyMicros", "requestsPerMinute", "concurrent"]) {
      if (!integer(data.managedLimits[field], Number.MAX_SAFE_INTEGER)) throw new Fault(503, "invalid_catalog");
    }
    if (typeof data.managedLimits.enabled !== "boolean") throw new Fault(503, "invalid_catalog");
  }
  if (data.managedLimits?.trialPaused != null && typeof data.managedLimits.trialPaused !== "boolean")
    throw new Fault(503, "invalid_catalog");
  if (data.disabledMobileSkills != null && (!Array.isArray(data.disabledMobileSkills) ||
      data.disabledMobileSkills.some(id => typeof id !== "string" || !/^[a-z-]{1,48}$/.test(id))))
    throw new Fault(503, "invalid_catalog");
  if (data.mobileTrial != null && (
    !integer(data.mobileTrial.creditMicros, 1000000) || !integer(data.mobileTrial.days, 31) ||
    !integer(data.mobileTrial.maxAccounts, 10000) || !data.managedLimits
  )) throw new Fault(503, "invalid_catalog");
  return data;
}

export class Ledger {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS account_deletions(owner TEXT PRIMARY KEY,id TEXT UNIQUE NOT NULL,proof TEXT UNIQUE NOT NULL,requested INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, spendExtras INTEGER DEFAULT 1,
        engineToken TEXT UNIQUE, keyState TEXT, keyName TEXT, keyHash TEXT, secret TEXT);
      CREATE TABLE IF NOT EXISTS invites(owner TEXT PRIMARY KEY REFERENCES users(id),email TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS wallet_session_generations(owner TEXT PRIMARY KEY REFERENCES users(id),generation INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS wallet_sessions(token TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS wallet_issuer_sessions(wallet TEXT PRIMARY KEY REFERENCES wallet_sessions(token) ON DELETE CASCADE,
        issuerSession TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS wallet_issuer_credentials(wallet TEXT PRIMARY KEY REFERENCES wallet_sessions(token) ON DELETE CASCADE,
        origin TEXT NOT NULL,sealed BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), sku TEXT NOT NULL,
        version TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, credits INTEGER NOT NULL, session TEXT UNIQUE,
        created INTEGER NOT NULL, url TEXT, state TEXT NOT NULL DEFAULT 'pending');
      CREATE TABLE IF NOT EXISTS subscriptions(orderId TEXT PRIMARY KEY REFERENCES orders(id), stripeId TEXT UNIQUE NOT NULL, ended INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, payment TEXT UNIQUE NOT NULL, owner TEXT NOT NULL REFERENCES users(id),
        orderId TEXT NOT NULL REFERENCES orders(id), start INTEGER NOT NULL, end INTEGER, credits INTEGER NOT NULL, spent INTEGER DEFAULT 0);
      CREATE UNIQUE INDEX IF NOT EXISTS paid_period ON grants(orderId,start) WHERE end IS NOT NULL;
      CREATE TABLE IF NOT EXISTS reversals(event TEXT PRIMARY KEY, payment TEXT NOT NULL, amount INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS disputes(id TEXT PRIMARY KEY, payment TEXT NOT NULL, held INTEGER NOT NULL, final INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS disputed_payments ON disputes(payment);
      CREATE INDEX IF NOT EXISTS by_payment ON reversals(payment);
      CREATE TABLE IF NOT EXISTS requests(id TEXT NOT NULL, owner TEXT NOT NULL REFERENCES users(id), fingerprint TEXT NOT NULL,
        state TEXT NOT NULL, generation TEXT UNIQUE, cost INTEGER, created INTEGER NOT NULL, PRIMARY KEY(owner,id));
      CREATE TABLE IF NOT EXISTS inference_attempts(owner TEXT NOT NULL,id TEXT NOT NULL,token TEXT NOT NULL,
        preparing INTEGER NOT NULL,expires INTEGER NOT NULL,mobileThread TEXT,PRIMARY KEY(owner,id),
        FOREIGN KEY(owner,id) REFERENCES requests(owner,id) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS preparing_expiry ON inference_attempts(expires) WHERE preparing=1;
      CREATE TABLE IF NOT EXISTS usage_details(owner TEXT NOT NULL, requestId TEXT NOT NULL, model TEXT, input INTEGER, output INTEGER,
        PRIMARY KEY(owner,requestId), FOREIGN KEY(owner,requestId) REFERENCES requests(owner,id));
      CREATE TABLE IF NOT EXISTS allocations(owner TEXT NOT NULL, request TEXT NOT NULL, grantId TEXT NOT NULL REFERENCES grants(id),
        held INTEGER NOT NULL, PRIMARY KEY(owner,request,grantId), FOREIGN KEY(owner,request) REFERENCES requests(owner,id));
      CREATE TABLE IF NOT EXISTS managed_routine_charges(owner TEXT NOT NULL,id TEXT NOT NULL,cap INTEGER NOT NULL,
        supplierCost INTEGER,created INTEGER NOT NULL,PRIMARY KEY(owner,id),
        FOREIGN KEY(owner,id) REFERENCES requests(owner,id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS managed_suspensions(owner TEXT PRIMARY KEY REFERENCES users(id));
      CREATE INDEX IF NOT EXISTS mobile_trial_orders ON orders(sku) WHERE sku='mobile_trial';
      CREATE TABLE IF NOT EXISTS managed_rate(owner TEXT PRIMARY KEY REFERENCES users(id),start INTEGER NOT NULL,count INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS requests_uuid_alias ON requests(owner,id COLLATE NOCASE);
      CREATE TABLE IF NOT EXISTS active_requests(owner TEXT NOT NULL,id TEXT NOT NULL,expires INTEGER NOT NULL,PRIMARY KEY(owner,id));
      CREATE INDEX IF NOT EXISTS active_expiry ON active_requests(expires);
      CREATE INDEX IF NOT EXISTS requests_created ON requests(created);
      CREATE INDEX IF NOT EXISTS requests_state ON requests(state);
      CREATE INDEX IF NOT EXISTS by_owner ON grants(owner,end);
    `);
    initializeManagedBudget(this);
  }
  tx(work) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  requireOpen(owner) {
    if (this.db.prepare("SELECT 1 FROM account_deletions WHERE owner=?").get(owner)) throw new Fault(403,"gateway_access_closed");
  }
  issue(owner) {
    if (!this.db.isTransaction) return this.tx(()=>this.issue(owner));
    this.requireOpen(owner);
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(owner)) throw new Fault(400, "invalid_account");
    const token = "sbpilot_" + randomBytes(32).toString("base64url");
    this.db
      .prepare(
        "INSERT INTO users(id,token) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token,engineToken=NULL",
      )
      .run(owner, digest(token));
    return token;
  }
  issueEngineToken(owner) {
    if (!this.db.isTransaction) return this.tx(()=>this.issueEngineToken(owner));
    this.requireOpen(owner);
    const token = "sbpilot_engine_" + randomBytes(32).toString("base64url");
    this.db.prepare("UPDATE users SET engineToken=? WHERE id=?").run(digest(token), owner);
    return token;
  }
  authenticate(token, inference = false) {
    const hash = digest(token);
    if (token.startsWith("sbpilot_session_")) {
      const session = this.db
        .prepare("SELECT owner FROM wallet_sessions WHERE token=? AND expires>?")
        .get(hash, Date.now());
      if (!session) throw new Fault(401, "invalid_pilot_token");
      this.requireOpen(session.owner);
      return session.owner;
    }
    const row = inference
      ? this.db.prepare("SELECT id FROM users WHERE token=? OR engineToken=?").get(hash, hash)
      : this.db.prepare("SELECT id FROM users WHERE token=?").get(hash);
    if (!row) throw new Fault(401, "invalid_pilot_token");
    this.requireOpen(row.id);
    return row.id;
  }
  claimMobileTrialInTransaction(owner, config) {
    if (!config.mobileTrial || !config.managedLimits?.enabled || config.managedLimits.trialPaused) return;
    const { creditMicros, days, maxAccounts } = config.mobileTrial;
    if (!this.db.isTransaction) throw new Error("transaction_required");
    if (this.db.prepare("SELECT 1 FROM grants WHERE owner=? LIMIT 1").get(owner) ||
        this.db.prepare("SELECT 1 FROM managed_suspensions WHERE owner=?").get(owner)) return;
    if (this.db.prepare("SELECT count(*) n FROM orders WHERE sku='mobile_trial'").get().n >= maxAccounts) return;
    if (!this.db.prepare("SELECT id FROM users WHERE id=?").get(owner)) this.issue(owner);
    const id = "mobile-trial-" + digest(owner), now = Date.now();
    this.db.prepare(`INSERT INTO orders(id,owner,sku,version,amount,currency,credits,created,state)
      VALUES (?,?,'mobile_trial',?,0,?,?,?,'granted')`).run(id, owner, config.version, config.currency, creditMicros, now);
    this.db.prepare("INSERT INTO grants(id,payment,owner,orderId,start,end,credits) VALUES (?,?,?,?,?,?,?)")
      .run(id, id, owner, id, now, now + days * 86400000, creditMicros);
  }
  recurringOrder(owner) {
    return this.db.prepare(`SELECT o.*,s.stripeId FROM orders o LEFT JOIN subscriptions s ON s.orderId=o.id
      WHERE o.owner=? AND o.sku IN ('annual','monthly') AND o.state IN ('pending','paid') AND COALESCE(s.ended,0)=0
      ORDER BY o.created DESC LIMIT 1`).get(owner);
  }
  trackSubscription(order, sub) {
    if (!["annual","monthly"].includes(order.sku) || !sub.id || sub.metadata?.order !== order.id) throw new Fault(409, "subscription_mismatch");
    const ended = Number(["canceled","incomplete_expired"].includes(sub.status));
    const update = this.db.prepare(`INSERT INTO subscriptions VALUES (?,?,?)
      ON CONFLICT(orderId) DO UPDATE SET ended=max(ended,excluded.ended) WHERE stripeId=excluded.stripeId`).run(order.id,sub.id,ended);
    if (!update.changes) throw new Fault(409, "subscription_mismatch");
    if (ended) this.db.prepare("UPDATE orders SET state='expired' WHERE id=? AND state='pending'").run(order.id);
  }
  order(owner, sku, config, id) {
    if (!Object.hasOwn(config.offers, sku)) throw new Fault(400, "unknown_offer");
    const offer = config.offers[sku];
    return this.tx(() => {
      this.requireOpen(owner);
      const query = this.db.prepare("SELECT * FROM orders WHERE id=?");
      const old = query.get(id);
      if (old && (old.owner !== owner || old.sku !== sku)) throw new Fault(409, "order_conflict");
      if (old) return old;
      if (sku !== "topup") {
        const active = this.db.prepare("SELECT 1 FROM grants g JOIN orders o ON g.orderId=o.id WHERE g.owner=? AND g.end>? AND o.sku IN ('annual','monthly')").get(owner, Date.now());
        if (active || this.recurringOrder(owner)) throw new Fault(409, "subscription_active_or_pending");
      }
      this.db
        .prepare(
          "INSERT INTO orders(id,owner,sku,version,amount,currency,credits,created) VALUES (?,?,?,?,?,?,?,?)",
        )
        .run(id, owner, sku, config.version, offer.amountMinor, config.currency, offer.creditMicros, Date.now());
      return query.get(id);
    });
  }
  grant(order, event) {
    const { id, payment, start, end } = event;
    if (
      !id ||
      !payment ||
      !Number.isSafeInteger(start) ||
      (order.sku !== "topup" && !(Number.isSafeInteger(end) && end > start))
    )
      throw new Fault(400, "invalid_payment_period");
    this.tx(() => {
      this.db
        .prepare(
          "INSERT INTO grants(id,payment,owner,orderId,start,end,credits) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
        )
        .run(id, payment, order.owner, order.id, start, end, order.credits);
      const found = this.db.prepare("SELECT * FROM grants WHERE id=?").get(id);
      if (!found || found.payment !== payment || found.orderId !== order.id)
        throw new Fault(409, "payment_conflict");
      this.db.prepare("UPDATE orders SET state='paid' WHERE id=?").run(order.id);
    });
  }
  balances(owner, now = Date.now(), trialPaused = false) {
    const rows = this.db
      .prepare(
        `SELECT g.*, o.amount, o.sku, COALESCE((SELECT max(r.amount) FROM reversals r WHERE r.payment=g.payment),0) + COALESCE((SELECT sum(d.held) FROM disputes d WHERE d.payment=g.payment),0) reversed
      FROM grants g JOIN orders o ON o.id=g.orderId WHERE g.owner=? ORDER BY g.end IS NULL,g.end,g.start,g.id`,
      )
      .all(owner);
    return rows.map((g) => {
      const revoked = g.reversed > 0 ? Math.ceil(g.credits * Math.min(1, g.reversed / g.amount)) : 0;
      const net = g.credits - revoked - g.spent;
      const valid = !(trialPaused && g.sku === "mobile_trial") && g.start <= now && (g.end === null || g.end > now);
      return { id: g.id, end: g.end, available: valid ? net : Math.min(0, net) };
    });
  }
  summary(owner, trialPaused = false) {
    this.recoverPreparing(owner);
    const buckets = this.balances(owner, Date.now(), trialPaused);
    const spendExtras = !!this.db.prepare("SELECT spendExtras FROM users WHERE id=?").get(owner).spendExtras;
    const recent = this.db
      .prepare(
        `SELECT r.id,r.state,CASE WHEN c.cap IS NULL THEN r.cost ELSE min(r.cost,c.cap) END cost,r.created,d.model,d.input,d.output FROM requests r
        LEFT JOIN managed_routine_charges c ON c.owner=r.owner AND c.id=r.id
        LEFT JOIN usage_details d ON d.owner=r.owner AND d.requestId=r.id WHERE r.owner=? ORDER BY r.created DESC LIMIT 20`,
      )
      .all(owner);
    const orders = this.db
      .prepare(
        "SELECT id,sku,state,amount,currency,created FROM orders WHERE owner=? ORDER BY created DESC LIMIT 10",
      )
      .all(owner);
    const pending = this.db
      .prepare(
        "SELECT id,sku,amount,credits,version,currency FROM orders WHERE owner=? AND state='pending' ORDER BY created DESC",
      )
      .all(owner);
    const usage = this.db
      .prepare(
        `SELECT coalesce(sum(CASE WHEN c.cap IS NULL THEN r.cost ELSE min(c.cap,r.cost) END),0) cost,sum(d.input) input,sum(d.output) output
      FROM requests r LEFT JOIN managed_routine_charges c ON c.owner=r.owner AND c.id=r.id
      LEFT JOIN usage_details d ON d.owner=r.owner AND d.requestId=r.id WHERE r.owner=? AND r.state='settled'`,
      )
      .get(owner);
    const recurring = this.recurringOrder(owner);
    return {
      canCancel: Boolean(recurring && (recurring.stripeId || recurring.state === "paid")),
      usage,
      pending,
      included: buckets.filter((b) => b.end).reduce((n, b) => n + b.available, 0),
      purchased: buckets.filter((b) => !b.end).reduce((n, b) => n + b.available, 0),
      expires: buckets.find((b) => b.end > Date.now())?.end ?? null,
      spendExtras,
      recent,
      orders,
    };
  }
  assertPersonalRetry(owner,id,provider,keyHash,fingerprint) {
    if (this.db.prepare("SELECT 1 FROM mobile_byok_rejections WHERE owner=? AND id=? AND provider=? AND (keyHash<>? OR fingerprint<>?) LIMIT 1")
      .get(owner,id,provider,keyHash,fingerprint)) throw new Fault(409,"request_conflict");
  }
  generationConflict(owner, id, provider, generation) {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_byok_usage'").get()) return false;
    const scoped = this.db.prepare("SELECT 1 FROM pragma_table_info('mobile_byok_usage') WHERE name='provider'").get();
    const personal = this.db.prepare(`SELECT 1 FROM mobile_byok_usage WHERE ${scoped ? "provider='openrouter' AND" : ""} generation=?
      AND (?='managed' OR owner<>? OR id<>?) LIMIT 1`).get(generation,provider,owner,id);
    return Boolean(personal || (provider !== "managed" && this.db.prepare("SELECT 1 FROM requests WHERE generation=?").get(generation)));
  }
  assertNoUuidAlias(owner,id) {
    if (typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return;
    const exists = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
    for (const table of ["requests","mobile_byok_usage","mobile_byok_rejections","mobile_turns"]) {
      if (exists.get(table) && this.db.prepare(`SELECT 1 FROM ${table} WHERE owner=? AND id=? COLLATE NOCASE AND id<>? COLLATE BINARY LIMIT 1`)
        .get(owner,id,id)) throw new Fault(409,"request_conflict");
    }
  }
  assertRequestPayer(owner, id, provider) {
    this.assertNoUuidAlias(owner,id);
    if (provider !== "managed" && this.db.prepare("SELECT 1 FROM requests WHERE owner=? AND id=?").get(owner,id))
      throw new Fault(409,"request_conflict");
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_byok_usage'").get()) return;
    if (this.db.prepare("SELECT 1 FROM mobile_byok_usage WHERE owner=? AND id=?").get(owner,id))
      throw new Fault(409,"request_exists");
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_byok_rejections'").get()) return;
    const conflict = provider === "managed"
      ? this.db.prepare("SELECT 1 FROM mobile_byok_rejections WHERE owner=? AND id=? LIMIT 1").get(owner,id)
      : this.db.prepare("SELECT 1 FROM mobile_byok_rejections WHERE owner=? AND id=? AND provider<>? LIMIT 1").get(owner,id,provider);
    if (conflict) throw new Fault(409,"request_conflict");
  }
  reserve(owner, id, fingerprint, amount, model = null, limits = null, attempt = null) {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Fault(400, "invalid_hold");
    this.tx(() => {
      attempt?.requireCurrentSession?.();
      this.requireOpen(owner);
      attempt?.authorize?.(amount);
      this.#allocate(owner,id,fingerprint,amount,model,limits,attempt);
    });
  }
  #allocate(owner,id,fingerprint,amount,model,limits,attempt) {
    this.assertRequestPayer(owner,id,"managed");
    const old = this.db.prepare("SELECT fingerprint,state FROM requests WHERE id=? AND owner=?").get(id, owner);
    if (old) {
      if (old.fingerprint !== fingerprint) throw new Fault(409,"request_conflict");
      if (old.state !== "retryable") throw new Fault(409,"request_"+old.state);
      this.db.prepare("DELETE FROM allocations WHERE owner=? AND request=?").run(owner,id);
      this.db.prepare("DELETE FROM usage_details WHERE owner=? AND requestId=?").run(owner,id);
      this.db.prepare("DELETE FROM requests WHERE owner=? AND id=?").run(owner,id);
    }
    if (this.db.prepare("SELECT 1 FROM managed_suspensions WHERE owner=?").get(owner)) throw new Fault(403, "managed_access_revoked");
    if (limits) {
      this.db.prepare("DELETE FROM active_requests WHERE expires<=?").run(Date.now());
      this.checkManagedLimits(owner, amount, limits);
      this.db.prepare("INSERT INTO active_requests VALUES (?,?,?)").run(owner, id, Date.now() + 5 * 60000);
    }
    const extras = this.db.prepare("SELECT spendExtras FROM users WHERE id=?").get(owner).spendExtras;
    const buckets = this.balances(owner, Date.now(), limits?.trialPaused).filter((b) => b.end || extras || b.available < 0);
    if (buckets.reduce((n, b) => n + b.available, 0) < amount) throw new Fault(402, "personal_credit_exhausted");
    this.db
      .prepare("INSERT INTO requests(id,owner,fingerprint,state,created) VALUES (?,?,?,'held',?)")
      .run(id, owner, fingerprint, Date.now());
    if (attempt?.authorize) this.db.prepare("INSERT INTO managed_routine_charges VALUES (?,?,?,NULL,?)").run(owner,id,amount,Date.now());
    if (attempt) this.db.prepare("INSERT INTO inference_attempts VALUES (?,?,?,1,?,?)")
      .run(owner, id, attempt.token, Date.now() + 5 * 60000, attempt.mobileThread);
    this.db.prepare("INSERT INTO usage_details(owner,requestId,model) VALUES (?,?,?)").run(owner, id, model);
    for (const b of buckets) {
      const held = Math.min(amount, Math.max(0, b.available));
      if (!held) continue;
      this.db.prepare("INSERT INTO allocations VALUES (?,?,?,?)").run(owner, id, b.id, held);
      this.db.prepare("UPDATE grants SET spent=spent+? WHERE id=?").run(held, b.id);
      amount -= held;
      if (!amount) break;
    }
  }
  #requireWalletAttempt({owner,id,fingerprint,amount,model,token,mobileThread}) {
    if (!this.db.isTransaction) throw new Error("transaction_required");
    if (![owner,id,fingerprint,model,token,mobileThread].every(v=>typeof v==="string" && v.trim()) ||
        !Number.isSafeInteger(amount) || amount<=0) throw new Fault(400,"invalid_hold");
    if (!this.db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND id=? AND thread=? AND state='running'")
      .get(owner,id,mobileThread)) throw new Fault(409,"request_attempt_expired");
  }
  reserveWalletInTransaction(binding,limits) {
    this.#requireWalletAttempt(binding);
    const {owner,id,fingerprint,amount,model,token,mobileThread} = binding;
    if (limits?.enabled!==true || !["monthlyMicros","dailyMicros","requestsPerMinute","concurrent"]
      .every(k=>Number.isSafeInteger(limits[k]) && limits[k]>0) ||
      (limits.trialPaused!=null && typeof limits.trialPaused!=="boolean")) throw new Fault(503,"managed_ai_paused");
    if (this.db.prepare("SELECT 1 FROM requests WHERE owner=? AND id=?").get(owner,id))
      throw new Fault(409,"request_conflict");
    this.#allocate(owner,id,fingerprint,amount,model,limits,{token,mobileThread});
    return true;
  }
  claimWalletInTransaction(binding) {
    this.#requireWalletAttempt(binding);
    const {owner,id,fingerprint,amount,model,token,mobileThread} = binding;
    const now = Date.now();
    const result = this.db.prepare(`UPDATE inference_attempts SET preparing=0
      WHERE owner=? AND id=? AND token=? AND mobileThread=? AND preparing=1 AND expires>?
        AND NOT EXISTS (SELECT 1 FROM managed_suspensions WHERE owner=?)
        AND EXISTS (SELECT 1 FROM active_requests WHERE owner=? AND id=? AND expires>?)
        AND EXISTS (SELECT 1 FROM requests WHERE owner=? AND id=? AND fingerprint=? AND state='held' AND generation IS NULL)
        AND EXISTS (SELECT 1 FROM usage_details WHERE owner=? AND requestId=? AND model=?)
        AND (SELECT sum(held) FROM allocations WHERE owner=? AND request=?)=?`)
      .run(owner,id,token,mobileThread,now,owner,owner,id,now,owner,id,fingerprint,owner,id,model,owner,id,amount);
    if (result.changes!==1) throw new Fault(409,"request_attempt_expired");
    return true;
  }
  releasePreparing(owner, id, token) {
    const attempt = this.db.prepare(`SELECT a.mobileThread FROM inference_attempts a JOIN requests r USING(owner,id)
      WHERE a.owner=? AND a.id=? AND a.token=? AND a.preparing=1 AND r.state='held' AND r.generation IS NULL`).get(owner,id,token);
    if (!attempt) return false;
    const marksExist = attempt.mobileThread != null && this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_new_thread_marks'").get();
    const createdThread = marksExist && this.db.prepare("SELECT 1 FROM mobile_new_thread_marks WHERE owner=? AND id=? AND thread=?")
      .get(owner,id,attempt.mobileThread);
    this.settleInTransaction(owner,id,"unsent-" + token,0,{},true);
    this.db.prepare("DELETE FROM inference_attempts WHERE owner=? AND id=?").run(owner,id);
    if (attempt.mobileThread != null) {
      this.db.prepare("UPDATE mobile_turns SET state='stopped' WHERE owner=? AND id=? AND thread=? AND state='stopping'")
        .run(owner,id,attempt.mobileThread);
      this.db.prepare("DELETE FROM mobile_turns WHERE owner=? AND id=? AND thread=? AND state='running'")
        .run(owner,id,attempt.mobileThread);
      const guardsExist = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_handoff_guards'").get();
      const handoff = guardsExist && this.db.prepare("SELECT 1 FROM mobile_handoff_guards WHERE owner=? AND thread=? LIMIT 1").get(owner,attempt.mobileThread);
      if (createdThread && !handoff) this.db.prepare(`DELETE FROM mobile_threads WHERE owner=? AND id=?
        AND NOT EXISTS (SELECT 1 FROM mobile_turns WHERE owner=? AND thread=?)`).run(owner,attempt.mobileThread,owner,attempt.mobileThread);
    }
    return true;
  }

  recoverPreparing(owner = null, id = null) {
    const find = this.db.prepare(`SELECT owner,id,token FROM inference_attempts WHERE preparing=1
      AND expires<=? AND (? IS NULL OR owner=?) AND (? IS NULL OR id=?)`);
    const expired = find.all(Date.now(),owner,owner,id,id);
    if (!expired.length) return false;
    return this.tx(() => {
      let released = false;
      for (const row of expired) {
        if (this.releasePreparing(row.owner,row.id,row.token)) released = true;
      }
      return released;
    });
  }

  checkManagedLimits(owner, amount, limits) {
    if (!limits.enabled) throw new Fault(503, "managed_ai_paused");
    const now = Date.now();
    const active = this.db.prepare("SELECT count(*) n FROM active_requests WHERE owner=?").get(owner).n;
    this.db.prepare(`INSERT INTO managed_rate VALUES (?,?,1) ON CONFLICT(owner) DO UPDATE SET
      count=CASE WHEN start<=excluded.start-60000 THEN 1 ELSE count+1 END,
      start=CASE WHEN start<=excluded.start-60000 THEN excluded.start ELSE start END`).run(owner, now);
    const recent = this.db.prepare("SELECT count FROM managed_rate WHERE owner=?").get(owner).count;
    if (active >= limits.concurrent || recent > limits.requestsPerMinute) throw new Fault(429, "account_rate_limit");
    const exposure = budgetExposure(this.db, now);
    if (exposure.day + amount > limits.dailyMicros || exposure.month + amount > limits.monthlyMicros)
      throw new Fault(429, "managed_budget_exhausted");
  }
  settle(owner, id, generation, cost, tokens = {}, retryable = false, expectedAttempt = undefined) {
    if (!Number.isSafeInteger(cost) || cost < 0 || !generation || (retryable && cost !== 0)) throw new Fault(503, "reconciliation_required");
    this.tx(() => {
      if (expectedAttempt !== undefined) {
        const current = this.db.prepare("SELECT token FROM inference_attempts WHERE owner=? AND id=?").get(owner,id);
        if ((current?.token ?? null) !== expectedAttempt) throw new Fault(409,"request_attempt_expired");
      }
      this.settleInTransaction(owner,id,generation,cost,tokens,retryable);
    });
  }
  settleInTransaction(owner, id, generation, cost, tokens, retryable) {
    const row = this.db.prepare("SELECT * FROM requests WHERE owner=? AND id=?").get(owner, id);
    if (!row || (row.generation && generation !== row.generation)) throw new Fault(409, "generation_conflict");
    const cap = this.db.prepare("SELECT cap,supplierCost FROM managed_routine_charges WHERE owner=? AND id=?").get(owner,id);
    if (row.state !== "held") {
      if ((cap?.supplierCost ?? row.cost) !== cost) throw new Fault(409, "cost_conflict");
      return;
    }
    if (this.generationConflict(owner,id,"managed",generation)) throw new Fault(409,"generation_conflict");
    const parts = this.db
      .prepare(
        `SELECT a.* FROM allocations a JOIN grants g ON g.id=a.grantId
      WHERE a.owner=? AND a.request=? ORDER BY g.end IS NULL,g.end,g.start,g.id`,
      )
      .all(owner, id);
    this.db.prepare("DELETE FROM active_requests WHERE owner=? AND id=?").run(owner,id);
    if (cap) {
      this.db.prepare("UPDATE managed_routine_charges SET supplierCost=? WHERE owner=? AND id=?").run(cost,owner,id);
    }
    let remaining = cap ? Math.min(cost,cap.cap) : cost;
    for (const [i, p] of parts.entries()) {
      const used = i === parts.length - 1 ? remaining : Math.min(remaining, p.held);
      this.db.prepare("UPDATE grants SET spent=spent+? WHERE id=?").run(used - p.held, p.grantId);
      remaining -= used;
    }
    const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
    this.db
      .prepare("UPDATE usage_details SET input=?,output=? WHERE owner=? AND requestId=?")
      .run(count(tokens.input), count(tokens.output), owner, id);
    this.db
      .prepare("UPDATE requests SET state=?,generation=?,cost=? WHERE owner=? AND id=?")
      .run(retryable ? "retryable" : "settled",generation, cost, owner, id);
  }
}
