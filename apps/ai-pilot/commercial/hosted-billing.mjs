import { hostedPromotions } from "./hosted-promotions.mjs";
import { hostedUpgrades } from "./hosted-upgrades.mjs";
import { randomUUID } from "node:crypto";
import { digest, Fault } from "../ledger.mjs";
import { readPaidSubscription } from "./bundle-grants.mjs";
import { requireState as check } from "./periods.mjs";

let activeStatusReads = 0;

export function billingStatusReads() {
  const inflight = new Map();
  return async (key, load) => {
    const current = inflight.get(key);
    if (current) return current;
    check(activeStatusReads < 8, "checkout_in_review");
    activeStatusReads++;
    const pending = Promise.resolve().then(load);
    inflight.set(key, pending);
    try {
      return await pending;
    } finally {
      inflight.delete(key);
      activeStatusReads--;
    }
  };
}

// A provider adapter owns wire formats and verification. Only normalized, read-back
// facts reach the ledger. The redirect is never evidence of payment.
export function hostedBilling(s, adapter) {
  const { provider, merchant } = adapter;
  const ref = (id) => provider + ":" + id;
  const { get, run, db } = s;
  const tx = (work) => s.ledger.tx(work);
  tx(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS hosted_merchant(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        provider TEXT NOT NULL,merchant TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hosted_orders(orderId TEXT PRIMARY KEY REFERENCES orders(id),
        product TEXT NOT NULL,session TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS hosted_open_attempts(orderId TEXT NOT NULL REFERENCES hosted_orders(orderId),
        payment TEXT NOT NULL,PRIMARY KEY(orderId,payment));
      CREATE TABLE IF NOT EXISTS hosted_checkout_windows(orderId TEXT PRIMARY KEY REFERENCES hosted_orders(orderId),
        resumeUntil INTEGER NOT NULL,retireAfter INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS hosted_close_requests(orderId TEXT PRIMARY KEY REFERENCES hosted_orders(orderId),
        session TEXT NOT NULL,requestedAt INTEGER,priorDeadline INTEGER,confirmedAt INTEGER);
      CREATE TABLE IF NOT EXISTS hosted_plan_changes(orderId TEXT PRIMARY KEY REFERENCES hosted_orders(orderId),
        grantId TEXT NOT NULL REFERENCES grants(id),plan TEXT NOT NULL,product TEXT NOT NULL,
        changeId TEXT,request TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS hosted_ending_products(orderId TEXT PRIMARY KEY REFERENCES hosted_orders(orderId),
        grantId TEXT NOT NULL REFERENCES grants(id),plan TEXT NOT NULL,product TEXT NOT NULL,changeId TEXT,request TEXT);
      CREATE TABLE IF NOT EXISTS hosted_cancellations(orderId TEXT PRIMARY KEY REFERENCES hosted_orders(orderId),
        grantId TEXT NOT NULL REFERENCES grants(id),request TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS hosted_events(id TEXT PRIMARY KEY,kind TEXT NOT NULL,resource TEXT NOT NULL,
        hash TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER DEFAULT 0,nextAt INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS hosted_terms_windows(orderId TEXT NOT NULL REFERENCES hosted_orders(orderId),
        payment TEXT PRIMARY KEY, ends INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS hosted_payment_notices(
        payment TEXT PRIMARY KEY,orderId TEXT REFERENCES hosted_orders(orderId),observed INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS hosted_notice_order ON hosted_payment_notices(orderId,observed);
      CREATE INDEX IF NOT EXISTS hosted_queue ON hosted_events(state,nextAt);
    `);
    const closeColumns = s.all("PRAGMA table_info(hosted_close_requests)");
    for (const name of ["requestedAt", "priorDeadline", "confirmedAt"])
      if (!closeColumns.some(col => col.name === name))
        db.exec(`ALTER TABLE hosted_close_requests ADD COLUMN ${name} INTEGER`);
    if (!s.all("PRAGMA table_info(hosted_ending_products)").some(col => col.name === "request")) {
      db.exec("ALTER TABLE hosted_ending_products ADD COLUMN request TEXT");
    }
    run("INSERT OR IGNORE INTO hosted_merchant VALUES(1,?,?)", provider, merchant);
    check(get("SELECT 1 FROM hosted_merchant WHERE provider=? AND merchant=?", provider, merchant) &&
      !get("SELECT 1 FROM orders o LEFT JOIN hosted_orders h ON h.orderId=o.id WHERE o.currency='USD' AND h.orderId IS NULL"),
    "wrong_merchant");
  });
  const marketing = hostedPromotions(s, adapter);
  const readStatus = billingStatusReads();
  let listener;
  function watchPayments(next) {
    listener = next;
    return () => { listener = undefined; };
  }

  // A verified renewal already assigned to settlement review cannot also
  // be an unidentified checkout. Only release the exact, unbound notice.
  function overlapInReview(id) {
    if (!get(`SELECT 1 FROM hosted_renewal_holds h JOIN hosted_upgrades q ON q.request=h.request
      WHERE h.payment=? AND q.state='paid'`, ref(id))) return false;
    run("DELETE FROM hosted_payment_notices WHERE payment=? AND orderId IS NULL", id);
    return true;
  }

  // A signed success or a positive provider read outranks an older empty
  // checkout projection. Persist the association before the next async read.
  // Never grant from this table. Only reconcile() can verify a purchase.
  function rememberNotice(payment, { order, session }) {
    if (overlapInReview(payment)) return;
    let local = get(`SELECT h.orderId FROM hosted_orders h JOIN ai_contracts c ON c.orderId=h.orderId
      WHERE c.state='pending' AND c.retired=0 AND
        (h.session=? OR (h.orderId=? AND (h.session IS NULL OR ? IS NULL)))
      ORDER BY CASE WHEN h.session=? THEN 0 ELSE 1 END LIMIT 1`,
      session ?? null, order ?? null, session ?? null, session ?? null);
    // Even an ID-only notice is attributable once the provider has returned
    // the exact upgrade payment ID. This does not authorize settlement.
    local ??= get("SELECT orderId FROM hosted_upgrades WHERE state='pending' AND linkPayment=?", payment);
    if (!local && (session || order)) {
      // An upgrade checkout can have its own session, unrelated to the
      // original subscription checkout. Keep the success until identified.
      // An order can have both a renewal and an unacknowledged upgrade.
      // Keep the notice reversible until the full receipt identifies it.
      const upgrade = get(`SELECT orderId FROM hosted_upgrades WHERE state='pending' AND linkPayment=''
        AND (? IS NULL OR orderId=?) LIMIT 1`, order ?? null, order ?? null);
      if (!upgrade) return;
      // Only the signed order ID can narrow this hold. Never guess by count.
      if (order) local = upgrade;
    }
    run(`INSERT INTO hosted_payment_notices VALUES(?,?,?) ON CONFLICT(payment) DO UPDATE
      SET orderId=excluded.orderId WHERE hosted_payment_notices.orderId IS NULL AND excluded.orderId IS NOT NULL`,
      payment, local?.orderId ?? null, Date.now());
  }

  function ensureUnpaid(order, retiring = false) {
    // An ID-only notice cannot identify the buyer yet. Defer retiring checkouts
    // that existed at delivery until the payment read identifies the session.
    // Exhausting the provider retries is not proof that a checkout is unpaid.
    // Never attach the notice or grant to a buyer by time alone.
    check(!get("SELECT 1 FROM hosted_payment_notices WHERE orderId=?", order), "checkout_in_review");
    if (retiring && get(`SELECT 1 FROM hosted_payment_notices WHERE orderId IS NULL
      AND observed >= (SELECT created FROM orders WHERE id=?) LIMIT 1`, order))
      throw Object.assign(new Fault(409, "checkout_in_review"), { unboundNotice: true });
  }

  function expireOrder(order) {
    ensureUnpaid(order, true);
    check(run(`UPDATE ai_contracts SET state='canceled',retired=1 WHERE orderId=?
      AND state='pending' AND subscription IS NULL AND retired=0`, order).changes, "subscription_changed");
    run("UPDATE orders SET state='expired',url=NULL WHERE id=?", order);
    marketing.release(order);
    s.audit("checkout_expired", order, { provider });
  }

  function rememberWindow(orderId, status, fromRead = true) {
    // Contradictory GETs veto recovery, including a GET that was in
    // flight at the start of the POST or arrived after a restart.
    if (fromRead && status.expiresAt) run(`DELETE FROM hosted_close_requests
      WHERE orderId=? AND (? > ? OR ? > requestedAt+12000 OR ? >= priorDeadline)`,
      orderId, status.expiresAt, Date.now(), status.expiresAt, status.expiresAt);
    if (status.expiresAt) run(`INSERT INTO hosted_checkout_windows VALUES(?,?,?)
      ON CONFLICT(orderId) DO UPDATE SET resumeUntil=min(resumeUntil,excluded.resumeUntil),
      retireAfter=max(retireAfter,excluded.retireAfter)`, orderId, status.expiresAt, status.expiresAt);
  }

  const closingNow = new Set();
  async function checkPending(c, authorize) {
    check(c?.state === "pending" && c.url && !c.subscription, "subscription_changed");
    const order = get("SELECT session FROM hosted_orders WHERE orderId=?", c.orderId);
    check(order?.session && c.session === ref(order.session), "checkout_in_review");
    // A restart can interrupt the POST /expire after Dodo has applied it.
    // Only a new read of this exact, buyer-authorized session can recover it.
    const closing = get("SELECT requestedAt,priorDeadline,confirmedAt FROM hosted_close_requests WHERE orderId=? AND session=?", c.orderId, order.session);
    // A read begun during POST can veto a switch, but cannot prove the POST
    // succeeded. Never share that read with recovery after a lost response.
    const duringClose = closingNow.has(c.orderId);
    const status = await readStatus((duringClose ? "during:" : closing ? "closing:" : "checkout:") + c.orderId + ":" + order.session,
      () => adapter.session(order.session));
    tx(() => {
      rememberWindow(c.orderId, status);
      if (status.terminal) run("DELETE FROM hosted_open_attempts WHERE orderId=? AND payment=?", c.orderId, status.terminal);
      else if (status.processing && !status.paid)
        run("INSERT OR IGNORE INTO hosted_open_attempts VALUES(?,?)", c.orderId, status.processing);
    });
    if (status.paid) {
      const id = "readback:" + status.paid;
      tx(() => {
        rememberNotice(status.paid, {session:order.session, order:c.orderId});
        run("INSERT OR IGNORE INTO hosted_events(id,kind,resource,hash,state) VALUES(?,'payment',?,?,'queued')",
          id, status.paid, digest(id));
      });
      listener?.queued();
    }
    await authorize();
    check(!status.paid && !status.processing &&
      !get("SELECT 1 FROM hosted_open_attempts WHERE orderId=?", c.orderId), "checkout_in_review");
    const window = get("SELECT resumeUntil,retireAfter FROM hosted_checkout_windows WHERE orderId=?", c.orderId);
    // Trust an acknowledged POST only when a fresh GET agrees. For a
    // lost response require a changed, previously known deadline that
    // falls inside the original request. Recheck after every await.
    const recovered = closing?.priorDeadline > status.expiresAt &&
      window?.resumeUntil === status.expiresAt && status.expiresAt >= closing.requestedAt - 1000 &&
      status.expiresAt <= closing.requestedAt + 12000;
    const confirmedClosed = closing?.requestedAt && status.expiresAt && status.expiresAt <= Date.now() &&
      (closing.confirmedAt ? status.expiresAt === closing.confirmedAt : recovered) &&
      get("SELECT 1 FROM hosted_close_requests WHERE orderId=? AND session=? AND requestedAt=? AND confirmedAt IS ?",
        c.orderId, order.session, closing.requestedAt, closing.confirmedAt);
    check(!duringClose && !closingNow.has(c.orderId), "checkout_in_review");
    if (confirmedClosed || (status.expired && (!window || Date.now() >= window.retireAfter))) {
      tx(() => expireOrder(c.orderId));
      check(false, "checkout_expired");
    }
    check(!window || Date.now() < window.resumeUntil, "checkout_in_review");
    ensureUnpaid(c.orderId);
    const current = s.contract(c.owner);
    check(current?.orderId === c.orderId && current.state === "pending" && current.session === c.session,
      "subscription_changed");
  }

  // Switch an abandoned cart only after the buyer has confirmed the new tier.
  // A session deadline cannot cancel an in-flight card payment. Read the
  // original session before and after expiry, and honor concurrent notices.
  async function closeUnused(c, authorize) {
    const order = get("SELECT session FROM hosted_orders WHERE orderId=?", c.orderId);
    function unchanged() {
      const current = s.contract(c.owner);
      check(order?.session && ref(order.session) === c.session && current?.orderId === c.orderId &&
        current.session === c.session && current.state === "pending" && !current.subscription &&
        !get("SELECT 1 FROM hosted_open_attempts WHERE orderId=?", c.orderId), "checkout_in_review");
      ensureUnpaid(c.orderId, true);
    }
    function forgetClose() {
      run("DELETE FROM hosted_close_requests WHERE orderId=? AND session=?", c.orderId, order.session);
    }
    async function read(expire = false, allowRecovery = true) {
      await authorize();
      unchanged();
      if (expire) {
        // Pin the last consistent pre-POST observations only. Natural
        // expiry of that same deadline is not an acknowledgement.
        forgetClose();
        run(`INSERT INTO hosted_close_requests(orderId,session,requestedAt,priorDeadline)
          VALUES(?,?,?,(SELECT retireAfter FROM hosted_checkout_windows
          WHERE orderId=? AND resumeUntil=retireAfter AND retireAfter>? AND ?=1))`,
          c.orderId, order.session, Date.now(), c.orderId, Date.now(), Number(allowRecovery));
      }
      let status;
      try {
        if (expire) closingNow.add(c.orderId);
        status = await adapter.session(order.session, expire ? "expire-" + c.orderId : undefined);
      } catch (error) {
        if (expire && (error?.status === 429 || error?.message === "change_rejected" ||
          !get("SELECT 1 FROM hosted_close_requests WHERE orderId=? AND priorDeadline IS NOT NULL", c.orderId)))
          forgetClose();
        throw error;
      } finally {
        if (expire) closingNow.delete(c.orderId);
      }
      rememberWindow(c.orderId, status, !expire);
      if (status.paid) {
        const id = "readback:" + status.paid;
        tx(() => {
          rememberNotice(status.paid, {session:order.session,order:c.orderId});
          run("INSERT OR IGNORE INTO hosted_events(id,kind,resource,hash,state) VALUES(?,'payment',?,?,'queued')",
            id, status.paid, digest(id));
        });
        listener?.queued();
      }
      if (status.processing && !status.paid)
        run("INSERT OR IGNORE INTO hosted_open_attempts VALUES(?,?)", c.orderId, status.processing);
      // Failed/cancelled attempts cannot settle. The session itself must
      // still be closed, with no open attempt, before issuing another URL.
      check(!status.paid && !status.processing, "checkout_in_review");
      if (expire && status.expiresAt && status.expiresAt <= Date.now())
        check(run(`UPDATE hosted_close_requests SET confirmedAt=?,priorDeadline=NULL
          WHERE orderId=? AND session=? AND confirmedAt IS NULL`,
          status.expiresAt, c.orderId, order.session).changes, "checkout_in_review");
      return status.expiresAt;
    }
    const deadline = await read();
    const recorded = get("SELECT resumeUntil,retireAfter FROM hosted_checkout_windows WHERE orderId=?", c.orderId);
    const now = Date.now();
    // Conflicting GETs require a positive POST acknowledgement. A timeout
    // followed by a cached GET must not override the longest known deadline.
    let acknowledged;
    if (!deadline || deadline > now || recorded?.retireAfter > now) {
      const consistent = !recorded || recorded.resumeUntil === recorded.retireAfter;
      acknowledged = await read(true, consistent);
      check(acknowledged && acknowledged <= Date.now(), "checkout_in_review");
    }
    const verified = await read();
    check(verified && verified <= Date.now(), "checkout_in_review");
    await authorize();
    tx(() => {
      unchanged();
      // A concurrent read may have invalidated the POST while our last GET
      // or authorization was outstanding. Check the durable proof at commit.
      const proof = acknowledged
        ? verified === acknowledged && get(`SELECT 1 FROM hosted_close_requests
            WHERE orderId=? AND session=? AND confirmedAt=?`, c.orderId, order.session, verified)
        : get("SELECT 1 FROM hosted_checkout_windows WHERE orderId=? AND retireAfter<=?", c.orderId, Date.now());
      check(proof, "checkout_in_review");
      expireOrder(c.orderId);
    });
  }

  const busy = new Set();
  async function checkout(owner, email, plan, authorize, revision = 1, selection) {
    check(!busy.has(owner), "checkout_in_review");
    busy.add(owner);
    try {
      const prior = s.contract(owner);
      const pending = prior?.state === "pending";
      if (pending) check(prior.sku === plan, "checkout_in_review");
      if (pending && prior.url) await checkPending(prior, authorize);
      s.enabled("checkout", owner);
      s.catalog.sale(plan, revision);

      const restart = s.restartable(prior) ? prior.orderId : null;
      const pinned = pending ? prior.revision : revision;
      const offer = s.catalog.read(pinned).plans.find((p) => p.id === plan);
      if (pending) marketing.matches(prior.orderId, offer, selection);
      if (pending && prior.url) {
        ensureUnpaid(prior.orderId);
        return prior.url;
      }
      check(offer?.available, "sale_paused");
      const original = pending && get("SELECT product FROM hosted_orders WHERE orderId=?", prior.orderId);
      const product = await adapter.offer(original ? { ...offer, price: original.product } : offer, owner);
      await authorize();
      const c = tx(() => {
        check(s.contract(owner)?.orderId === prior?.orderId, "subscription_changed");
        const row = s.order(owner, plan, revision, restart);
        check(row.revision === pinned, "stale_catalog");
        run("INSERT OR IGNORE INTO hosted_orders(orderId,product) VALUES(?,?)", row.orderId, product);
        check(get("SELECT 1 FROM hosted_orders WHERE orderId=? AND product=?", row.orderId, product),
          "subscription_changed");
        if (!pending && selection) {
          marketing.reserve(row.orderId, owner, offer, selection);
          const id = "promotion:" + row.orderId;
          run(`INSERT INTO hosted_events(id,kind,resource,hash,state,nextAt)
            SELECT ?, 'reservation', id, ?, 'queued', created + ? FROM orders WHERE id=?`,
          id, digest(id), 25 * 3600000, row.orderId);
        }
        return row;
      });
      check(!c.url && (!c.customer || c.customer.startsWith(provider + ":")), "wrong_merchant");
      const customerId = c.customer?.slice(provider.length + 1);
      const discountCode = await marketing.issue(c.orderId, offer, customerId, product);
      if (discountCode) check(run(`UPDATE hosted_events SET kind='promotion' WHERE id=?
        AND kind IN ('reservation','promotion') AND state='queued'
        AND EXISTS (SELECT 1 FROM orders WHERE id=? AND state='pending' AND created+?>?)`,
      "promotion:" + c.orderId, c.orderId, 25 * 3600000, Date.now()).changes, "checkout_in_review");
      const session = await adapter.start({ order: c.orderId, email, product, customerId, discountCode });
      try {
        await authorize();
        s.enabled("checkout", owner);
        s.catalog.sale(plan, revision);
      } finally {
        tx(() => {
          check(run("UPDATE hosted_orders SET session=? WHERE orderId=? AND session IS NULL",
            session.id, c.orderId).changes, "checkout_in_review");
          check(run("UPDATE orders SET session=?,url=?,state='dispatching' WHERE id=? AND state='pending'",
            ref(session.id), session.url, c.orderId).changes, "checkout_in_review");
        });
      }
      const current = s.contract(owner);
      check(current?.orderId === c.orderId && current.state === "pending", "subscription_changed");
      return session.url;
    } finally {
      busy.delete(owner);
    }
  }

  function accept(raw, headers) {
    const event = adapter.delivery(raw, headers);
    if (!event) return;
    const { id, kind, resource } = event;
    const hash = digest(raw);
    tx(() => {
      const added = run("INSERT OR IGNORE INTO hosted_events(id,kind,resource,hash,state) VALUES(?,?,?,?,?)",
        id, kind, resource, hash, kind === "hold" ? "processed" : "queued");
      if (!added.changes) {
        check(get("SELECT 1 FROM hosted_events WHERE id=? AND hash=?", id, hash), "event_conflict");
        return;
      }
      if (kind === "payment" && !get("SELECT 1 FROM grants WHERE payment=?",ref(resource))) {
        rememberNotice(resource,event);
        // An upgrade notice can veto releasing a pending link. It is never
        // evidence to bind a payment ID, grant access or debit the customer.
        run(`UPDATE hosted_upgrades SET linkNotice=1 WHERE state='pending' AND
          linkPayment=?`, resource);
      }
      // Invalidate an in-flight decision to show an upgrade link. Only a
      // fresh provider read may clear it, not the contents of the webhook.
      if (kind === "subscription") run(`UPDATE hosted_upgrades SET linkProcessing=1,
          linkHoldVersion=linkHoldVersion+1 WHERE state='pending' AND linkPayment IS NOT NULL
          AND orderId IN (SELECT orderId FROM ai_contracts WHERE subscription=?)`, ref(resource));
      if (kind === "hold") {
        run("INSERT OR IGNORE INTO ai_adjustment_holds(payment,event) VALUES(?,?)", ref(resource), ref(id));
        s.freezeInTransaction(ref(resource), "provider_adjustment");
      }
    });
    listener?.queued();
  }

  function contract(field, value) {
    return get(`SELECT c.*,o.sku,o.amount,h.product,h.session AS checkout,u.customer
      FROM hosted_orders h JOIN ai_contracts c ON c.orderId=h.orderId JOIN orders o ON o.id=h.orderId
      JOIN ai_customers u ON u.owner=c.owner WHERE ${field}=? AND c.retired=0`, value);
  }
  const currentContract = owner => contract("c.owner", owner);
  const pendingChange = c => get("SELECT * FROM hosted_plan_changes WHERE orderId=?", c.orderId);
  const endingProduct = (c, g) => get(
    "SELECT * FROM hosted_ending_products WHERE orderId=? AND grantId=?", c.orderId, g.id,
  );
  const pendingCancellation = c => get("SELECT * FROM hosted_cancellations WHERE orderId=?", c.orderId);
  const latest = c => get(`SELECT g.*,p.plan FROM grants g JOIN ai_periods p ON p.grantId=g.id
    WHERE g.orderId=? ORDER BY g.start DESC LIMIT 1`, c.orderId);
  function terms(c, id) {
    const offer = s.catalog.read(c.revision).plans.find(p => p.id === id);
    check(offer, "subscription_changed");
    return offer;
  }
  function holdReadback(payment) {
    run("INSERT OR IGNORE INTO ai_adjustment_holds(payment,event) VALUES(?,?)", payment, "readback:" + payment);
  }
  const upgrades = hostedUpgrades(s, adapter, {
    tx, ref, busy, currentContract, terms, latest, matchesPeriod, pendingChange, pendingCancellation,
    reconcile, applyState, readStatus, holdReadback, notify: () => listener?.queued(),
  });
  function matchesPeriod(c, g, sub) {
    check(c.subscription === ref(sub.id) && c.customer === ref(sub.customer) && c.orderId === sub.order,
      "subscription_changed");
    if (sub.state !== "active" && c.product !== sub.product) {
      // A terminal notice may still identify the product from the retired schedule.
      const change = pendingChange(c) ?? (sub.state === "canceled" && endingProduct(c, g));
      check(change?.grantId === g.id && change.product === sub.product &&
        terms(c, change.plan).amount === sub.amount, "subscription_changed");
      return;
    }
    check(c.product === sub.product && terms(c, g.plan).amount === sub.amount &&
      (sub.state !== "active" || (g.start === sub.previousAt && g.end === sub.nextAt)), "subscription_changed");
  }
  function applyState(c, sub) {
    check(c.state !== "canceled" || sub.state === "canceled", "subscription_changed");
    const scheduledAction = sub.state === "active" && !sub.renews ? "cancel" : null;
    const intent = pendingCancellation(c);
    const change = pendingChange(c);
    const ending = scheduledAction || sub.state === "canceled";
    if (ending && c.nextPlan) {
      // A verified cancellation can arrive after a delayed downgrade was confirmed.
      // Only retire the matching local schedule once Dodo reports it is gone.
      check(!sub.scheduled && change?.changeId && change.plan === c.nextPlan &&
        change.grantId === latest(c)?.id, "subscription_changed");
      retireChange(change);
    } else if ((intent || ending) && change?.request && !change.changeId && !c.nextPlan) {
      // Portal cancellations have no local intent. Bind the uncertain request to this period too.
      check(change.grantId === latest(c)?.id && (!intent || change.grantId === intent.grantId), "subscription_changed");
      if (ending) {
        check(!sub.scheduled, "subscription_changed");
        retireChange(change);
      } else if (sub.state === "active" && sub.renews && sub.scheduled) {
        syncChange(c, latest(c), sub);
        finishCancellation(intent, "late_schedule_before_cancellation");
      }
    }
    if (scheduledAction) check(!sub.scheduled && !pendingChange(c), "subscription_changed");
    if (intent && ending) finishCancellation(intent, "cancellation_confirmed");
    if (c.state === sub.state && c.renew === Number(sub.renews) && c.nextAt === sub.nextAt &&
        c.scheduledAction === scheduledAction) return;
    check(run(`UPDATE ai_contracts SET state=?,renew=?,nextAt=?,updated=max(updated+1,?),scheduledAction=? WHERE orderId=?
      AND retired=0 AND subscription=?`, sub.state, Number(sub.renews), sub.nextAt,
    Date.now(), scheduledAction, c.orderId, ref(sub.id)).changes, "subscription_changed");
  }
  function finishCancellation(intent, outcome) {
    run("UPDATE hosted_events SET state='processed' WHERE id=?", "cancel:" + intent.request);
    run("DELETE FROM hosted_cancellations WHERE orderId=? AND request=?", intent.orderId, intent.request);
    s.audit(outcome, intent.orderId, { grant: intent.grantId });
  }
  async function cancellation(owner, authorize, selection) {
    check(!busy.has(owner), "checkout_in_review");
    busy.add(owner);
    try {
      const c = currentContract(owner);
      const g = s.current(owner);
      const intent = c && pendingCancellation(c);
      const abandoned = selection && g?.frozen && c && pendingChange(c)?.request;
      function validate(snapshot) {
        const now = currentContract(owner);
        const paid = s.current(owner);
        check(g && snapshot?.subscription?.startsWith(provider + ":") && now?.orderId === snapshot.orderId &&
          now.subscription === snapshot.subscription && now.customer === snapshot.customer &&
          now.product === snapshot.product && now.updated === snapshot.updated && now.revision === snapshot.revision &&
          now.state === "active" && now.renew === 1 && !now.scheduledAction && now.nextAt === g.end &&
          paid?.id === g.id && paid.frozen === g.frozen && paid.plan === g.plan && paid.start === g.start && paid.end === g.end &&
          paid.orderId === now.orderId && latest(now)?.id === g.id, "subscription_changed");
        check(!now.nextPlan, "keep_plan_first");
        const change = pendingChange(now);
        if (change) {
          check(abandoned && change.request === abandoned && !change.changeId && change.grantId === g.id &&
            get("SELECT 1 FROM hosted_events WHERE id=? AND state='review' AND kind='subscription' AND resource=?",
              "change:" + abandoned, c.subscription.slice(provider.length + 1)), "checkout_in_review");
        }
        check(!upgrades.pending(now), "checkout_in_review");
      }
      validate(c);
      check(selection ? selection.plan === g.plan : intent, "subscription_changed");
      check(!intent || intent.grantId === g.id, "subscription_changed");
      if (selection) check(s.catalog.read().revision === selection.revision, "stale_catalog");
      const id = c.subscription.slice(provider.length + 1);
      const before = await adapter.subscription(id);
      matchesPeriod(c, g, before);
      check(before.state === "active" && (!before.scheduled || abandoned), "subscription_changed");
      const confirmation = await authorize();
      if (g.frozen) check(confirmation?.confirmedFrozenGrant === g.id, "subscription_changed");
      if (abandoned) check(confirmation?.confirmedChange === abandoned, "subscription_changed");
      if (before.scheduled) {
        tx(() => {
          validate(c);
          check(before.renews && pendingChange(c)?.request === abandoned, "subscription_changed");
          syncChange(c, g, before);
          if (intent) finishCancellation(intent, "late_schedule_before_cancellation");
        });
        check(false, "subscription_changed");
      }
      const key = intent?.request ?? randomUUID();
      const event = "cancel:" + key;
      const staged = tx(() => {
        validate(c);
        check(pendingCancellation(c)?.request === intent?.request, "subscription_changed");
        if (abandoned && !before.renews && !intent) {
          const change = pendingChange(c);
          check(change?.request === abandoned, "subscription_changed");
          retireChange(change);
          s.audit("plan_change_superseded_by_cancel", c.orderId, { grant: g.id });
        }
        if (!before.renews) return applyState(c, before);
        if (!selection) return;
        check(s.catalog.read().revision === selection.revision, "stale_catalog");
        const checkAt = Math.min(Date.now() + 30000, Math.max(Date.now() + 500, g.end - 60000));
        if (intent) {
          check(run("UPDATE hosted_events SET state='queued',attempts=0,nextAt=? WHERE id=?",
            checkAt, event).changes, "subscription_changed");
        } else {
          run("INSERT INTO hosted_cancellations(orderId,grantId,request) VALUES(?,?,?)", c.orderId, g.id, key);
          run(`INSERT INTO hosted_events(id,kind,resource,hash,state,nextAt)
            VALUES(?,'subscription',?,?,'queued',?)`, event, id, digest(event), checkAt);
        }
        run("UPDATE ai_contracts SET updated=max(updated+1,?) WHERE orderId=?", Date.now(), c.orderId);
        s.audit("cancellation_requested", c.orderId, { grant: g.id, end: g.end });
        return currentContract(owner);
      });
      if (!staged) return before.renews;
      try {
        await adapter.cancelAtPeriodEnd(id, key);
      } catch (error) {
        if (error.message === "change_rejected" && !intent) {
          tx(() => {
            const pending = pendingCancellation(c);
            if (pending?.request !== key) return;
            finishCancellation(pending, "cancellation_rejected");
            run("UPDATE ai_contracts SET updated=max(updated+1,?) WHERE orderId=?", Date.now(), c.orderId);
          });
          throw error;
        }
        // A lost response or a rejected retry cannot settle the original request.
      }
      try {
        const after = await adapter.subscription(id);
        tx(() => {
          validate(staged);
          check(pendingCancellation(staged)?.request === key && after.state === "active" &&
            !after.renews && !after.scheduled, "subscription_changed");
          matchesPeriod(staged, g, after);
          applyState(staged, after);
        });
      } catch {
        check(false, pendingCancellation(c)?.request === key ? "cancellation_pending" : "subscription_changed");
      }
      return false;
    } finally {
      busy.delete(owner);
    }
  }
  function verifyChange(c, g, change, scheduled) {
    check(change?.grantId === g.id && change.product === scheduled.product &&
      terms(c, change.plan).amount === scheduled.amount && (!change.changeId || change.changeId === scheduled.id),
    "subscription_changed");
  }
  function closeRequest(change) {
    if (change.request) run("UPDATE hosted_events SET state='processed' WHERE id=?", "change:" + change.request);
  }
  function retireChange(change) {
    run(`INSERT OR REPLACE INTO hosted_ending_products(orderId,grantId,plan,product,changeId,request)
      VALUES(?,?,?,?,?,?)`, change.orderId, change.grantId, change.plan, change.product, change.changeId, change.request);
    clearChange(change);
  }
  function clearChange(change) {
    closeRequest(change);
    run("DELETE FROM hosted_plan_changes WHERE orderId=?", change.orderId);
    run("UPDATE ai_contracts SET nextPlan=NULL,updated=max(updated+1,?) WHERE orderId=?", Date.now(), change.orderId);
  }
  function syncChange(c, g, sub) {
    const change = pendingChange(c);
    if (sub.scheduled) {
      verifyChange(c, g, change, sub.scheduled);
      if (change.changeId) {
        check(!change.request, "checkout_in_review");
        return;
      }
      closeRequest(change);
      run("UPDATE hosted_plan_changes SET changeId=?,request=NULL WHERE orderId=?", sub.scheduled.id, c.orderId);
      run("UPDATE ai_contracts SET nextPlan=?,updated=max(updated+1,?) WHERE orderId=?", change.plan, Date.now(), c.orderId);
      s.audit("plan_scheduled", c.orderId, { from: g.plan, to: change.plan, at: g.end });
    } else if (change && sub.state === "active") {
      check(change.changeId && change.request && Date.now() < g.end, "checkout_in_review");
      clearChange(change);
      s.audit("plan_kept", c.orderId, { plan: g.plan });
    }
  }

  async function manage(owner, action, plan, authorize, revision, selection) {
    if (action === "upgrade") return upgrades.confirm(owner, plan, authorize, revision, selection);
    if (action === "cancel") {
      await cancellation(owner, authorize, { plan, revision });
      return;
    }
    const keep = action === "keep";
    check(keep || action === "change", "not_available");
    check(!busy.has(owner), "checkout_in_review");
    busy.add(owner);
    try {
      const c = currentContract(owner);
      const g = s.current(owner);
      function validate() {
        const now = currentContract(owner);
        const paid = s.current(owner);
        check(!now || !upgrades.pending(now), "upgrade_pending");
        check(!now || !pendingCancellation(now), "cancellation_pending");
        check(g && c?.subscription?.startsWith(provider + ":") && now?.subscription === c.subscription &&
          now.updated === c.updated && now.customer === c.customer && now.product === c.product &&
          now.state === "active" && now.renew && now.nextAt === g.end &&
          paid?.id === g.id && (!paid.frozen || keep) && paid.frozen === g.frozen && paid.orderId === c.orderId &&
          (keep ? now.nextPlan && plan === g.plan : !now.nextPlan && plan !== g.plan), "subscription_changed");
        if (keep) check(s.catalog.read().revision === revision, "stale_catalog");
        else {
          s.enabled("checkout", owner);
          s.catalog.sale(plan, revision);
        }
      }
      validate();
      const target = terms(c, plan);
      check(keep || target.amount < terms(c, g.plan).amount, "upgrade_quote_required");
      check(keep || (target.available && (adapter.canSchedule?.(target) ?? true)), "sale_paused");
      const change = pendingChange(c);
      const retry = change?.request;
      check(keep ? change?.changeId && change.grantId === g.id && change.plan === c.nextPlan :
        !change || (retry && !change.changeId && change.grantId === g.id && change.plan === plan), "checkout_in_review");
      const product = keep ? c.product : await adapter.offer(target);
      check(keep || (product !== c.product && (!retry || product === change.product)), "subscription_changed");
      const upgrade = !keep && target.allowance > g.credits;
      const funding = s.funding;
      if (upgrade) {
        check(funding, "funding_unknown");
        await funding.refresh();
      }
      const id = c.subscription.slice(provider.length + 1);
      const before = await adapter.subscription(id);
      matchesPeriod(c, g, before);
      check(before.state === "active" && before.renews && (Boolean(before.scheduled) === keep || retry), "subscription_changed");
      if (before.scheduled) verifyChange(c, g, change, before.scheduled);
      const confirmation = await authorize();
      if (g.frozen) check(confirmation?.confirmedFrozenGrant === g.id, "subscription_changed");
      if (retry && !keep) check(confirmation?.confirmedChange === retry, "checkout_in_review");
      const key = retry || randomUUID();
      const event = "change:" + key;
      const applied = retry && Boolean(before.scheduled) !== keep;
      const checkAt = Math.min(Date.now() + 30000, Math.max(Date.now() + 500, g.end - 60000));
      tx(() => {
        validate();
        if (retry) {
          check(pendingChange(c)?.request === key, "subscription_changed");
          if (applied) return syncChange(c, g, before);
          if (upgrade) {
            check(funding === s.funding, "funding_unknown");
            funding.requireCoverage("upgrade");
          }
          check(run("UPDATE hosted_events SET state='queued',attempts=0,nextAt=? WHERE id=?",
            checkAt, event).changes, "subscription_changed");
          return;
        }
        if (keep) {
          check(run(`UPDATE hosted_plan_changes SET request=? WHERE orderId=? AND changeId=? AND request IS NULL`,
            key, c.orderId, change.changeId).changes, "subscription_changed");
        } else {
          check(run(`INSERT OR IGNORE INTO hosted_plan_changes(orderId,grantId,plan,product,request)
            VALUES(?,?,?,?,?)`, c.orderId, g.id, plan, product, key).changes, "checkout_in_review");
          if (upgrade) {
            check(funding === s.funding, "funding_unknown");
            funding.requireCoverage("upgrade");
          }
        }
        run(`INSERT INTO hosted_events(id,kind,resource,hash,state,nextAt)
          VALUES(?,'subscription',?,?,'queued',?)`, event, id, digest(event), checkAt);
      });
      if (applied) return;
      try {
        if (keep) await adapter.keep(id, key);
        else await adapter.schedule(id, product, key);
      } catch (error) {
        if (error.message === "change_rejected" && !retry) {
          tx(() => {
            const pending = pendingChange(c);
            if (pending?.request !== key) return;
            closeRequest(pending);
            if (keep) run("UPDATE hosted_plan_changes SET request=NULL WHERE orderId=?", c.orderId);
            else run("DELETE FROM hosted_plan_changes WHERE orderId=?", c.orderId);
          });
          throw error;
        }
        if (error.message !== provider + "_unavailable") throw error;
      }
      const after = await adapter.subscription(id);
      tx(() => {
        const active = currentContract(owner);
        check(active?.orderId === c.orderId && active.updated === c.updated && pendingChange(c)?.request === key &&
          after.renews && Boolean(after.scheduled) !== keep, "subscription_changed");
        matchesPeriod(active, g, after);
        syncChange(active, g, after);
      });
    } finally {
      busy.delete(owner);
    }
  }

  async function reconcile(id) {
    const payment = ref(id);
    check(!overlapInReview(id), "paid_renewal_overlap_review");
    // A replay can describe an earlier product and billing window on this same subscription.
    const recorded = () => get("SELECT 1 FROM grants WHERE payment=?", payment);
    if (recorded()) {
      run("DELETE FROM hosted_payment_notices WHERE payment=?",id);
      return;
    }
    const p = await adapter.payment(id);
    if (p.oneTime) {
      // A verified receipt for another ledger can clear only its own unbound notice.
      tx(() => {
        check(p.id === id && p.order && p.session &&
          !get("SELECT 1 FROM hosted_orders WHERE orderId=? OR session=?", p.order, p.session) &&
          !get("SELECT 1 FROM hosted_payment_notices WHERE payment=? AND orderId IS NOT NULL", id), "payment_review");
        run("DELETE FROM hosted_payment_notices WHERE payment=? AND orderId IS NULL", id);
      });
      return;
    }
    tx(() => {
      if (!p.upgrade && !p.renewal && (p.order || p.session)) rememberNotice(id,p);
      // An ID-only success becomes attributable here. Keep the release veto
      // across retries even when the list or subscription still lags the receipt.
      // The receipt can identify the subscription before Dodo returns
      // metadata.upgrade. Scope the veto to this contract across restarts,
      // without guessing which quote the payment will eventually settle.
      if (p.planChange && (!p.upgrade || !p.order)) {
        const pending = get(`SELECT q.orderId FROM hosted_upgrades q
          JOIN ai_contracts c ON c.orderId=q.orderId WHERE c.subscription=?
          AND q.state='pending' AND q.linkPayment IN ('',?)`, ref(p.subscription), id);
        if (pending) {
          run(`INSERT INTO hosted_payment_notices VALUES(?,?,?) ON CONFLICT(payment)
            DO UPDATE SET orderId=excluded.orderId WHERE hosted_payment_notices.orderId IS NULL`,
            id, pending.orderId, Date.now());
          return;
        }
      }
      if (p.upgrade && p.planChange && p.order)
        run(`UPDATE hosted_upgrades SET linkNotice=1 WHERE request=? AND orderId=?
          AND state='pending' AND linkPayment IN ('',?)`, p.upgrade, p.order, id);
      // An ordinary renewal is not the missing upgrade charge. Remove only
      // the matching subscription's hold, after a typed provider read.
      if (p.renewal && !p.planChange)
        run(`DELETE FROM hosted_payment_notices WHERE payment=? AND orderId IN
          (SELECT orderId FROM ai_contracts WHERE subscription=?)`, id, ref(p.subscription));
      run("DELETE FROM hosted_payment_notices WHERE payment=? AND orderId IS NULL",id);
    });
    const held = p.heldPeriod || p.heldRenewal;
    function notifyActive(grant) {
      if (grant && !held && get("SELECT 1 FROM ai_periods WHERE grantId=? AND frozen=0", grant)) listener?.active(grant);
    }
    // Dodo may carry a paid upgrade's metadata into later receipts. Only
    // a verified past reference can continue to the normal period checks.
    if (p.upgrade && !upgrades.historical(p)) {
      notifyActive(await upgrades.settle(p));
      if (recorded()) run("DELETE FROM hosted_payment_notices WHERE payment=?", id);
      return;
    }
    if (p.renewal && !p.planChange) {
      const hold = tx(() => recorded() ? null : upgrades.renewalHold(p));
      check(hold !== "paid", "paid_renewal_overlap_review");
      check(!hold, "hosted_upgrade_pending");
    }
    const sub = await readPaidSubscription(adapter, marketing.fullPricePayment(p));
    const blockedRenewal = Symbol();
    const grant = tx(() => {
      if (recorded()) return;
      const c = p.renewal ? contract("c.subscription", ref(sub.id)) : contract("h.session", p.session);
      check(c && !sub.scheduled && c.orderId === sub.order && (p.order === c.orderId || (p.renewal && p.order == null)) &&
        (!p.renewal || p.session == null || p.session === c.checkout), "payment_review");
      const prior = latest(c);
      if (upgrades.supersede(c, prior, p, sub)) return blockedRenewal;
      let change = pendingChange(c);
      let plan = prior?.plan ?? c.sku;
      if (p.renewal) {
        check(prior && prior.end === p.start && c.customer === ref(sub.customer), "renewal_review");
        if (sub.product !== c.product) {
          // Only a verified, contiguous payment can recover a retired downgrade.
          const retired = !change && c.nextPlan === null && c.state !== "canceled" &&
            endingProduct(c, prior);
          if (retired?.changeId || retired?.request) change = retired;
          check(change?.grantId === prior.id && change.product === sub.product &&
            terms(c, change.plan).amount === p.amount, "renewal_review");
          if (change.changeId && !retired) check(change.plan === c.nextPlan, "renewal_review");
          else {
            // The switch may also have settled before the first successful GET.
            check((retired?.changeId || change.request) && c.nextPlan === null && run(
              "UPDATE ai_contracts SET nextPlan=? WHERE orderId=? AND nextPlan IS NULL AND retired=0",
              change.plan, c.orderId,
            ).changes, "renewal_review");
            s.audit("plan_recovered", c.orderId, { from: prior.plan, to: change.plan, at: prior.end });
          }
          plan = change.plan;
        } else check(!p.planChange, "renewal_review");
      } else {
        check(!prior && !c.subscription && sub.amount === c.amount && c.product === sub.product, "payment_review");
        s.confirmHostedTerms?.(c, p);
        run("UPDATE ai_customers SET customer=? WHERE owner=? AND customer IS NULL", ref(sub.customer), c.owner);
        check(run("UPDATE orders SET session=? WHERE id=? AND session=? AND state='dispatching'",
          payment, c.orderId, ref(p.session)).changes, "payment_review");
      }
      marketing.redeem(c.orderId, payment, p, terms(c, plan).amount);
      if (held || adapter.adjustmentSeen?.(id)) {
        // Only a known downgrade at the verified renewal boundary can change
        // products under a hold. The hold and period commit atomically.
        check(!p.planChange || (p.renewal && change?.plan === plan &&
          terms(c, prior.plan).amount > p.amount), "renewal_review");
        holdReadback(payment);
      }
      const grantId = s.grant(s.contract(c.owner, c.orderId), {
        payment, subscription: ref(sub.id), plan, start: p.start, end: p.end,
        tax: p.tax, fee: null, invoice: null, confirmedInitialWindow: !p.renewal,
      });
      if (change) {
        // With prevent_change a failed switch can be followed by a paid renewal on the original product.
        clearChange(change);
        run("UPDATE hosted_orders SET product=? WHERE orderId=?", sub.product, c.orderId);
      }
      if (p.renewal) run("DELETE FROM hosted_ending_products WHERE orderId=? AND grantId=?", c.orderId, prior.id);
      const intent = pendingCancellation(c);
      if (intent) {
        check(intent.grantId === prior?.id, "renewal_review");
        finishCancellation(intent, "renewal_before_cancellation");
      }
      const active = currentContract(c.owner);
      matchesPeriod(active, latest(c), sub);
      applyState(active, sub);
      return grantId;
    });
    run("DELETE FROM hosted_payment_notices WHERE payment=?",id);
    check(grant !== blockedRenewal, "hosted_upgrade_pending");
    notifyActive(grant);
  }

  async function refresh(id, event) {
    const before = contract("c.subscription", ref(id));
    if (!before) return;
    const sub = await adapter.subscription(id);
    return tx(() => {
      const c = contract("c.subscription", ref(id));
      if (!c) return;
      check(!upgrades.pending(c), "upgrade_pending");
      check(c.updated === before.updated && !busy.has(c.owner), "subscription_changed");
      const g = latest(c);
      matchesPeriod(c, g, sub);
      applyState(c, sub);
      const intent = pendingCancellation(c);
      const change = pendingChange(c);
      const unchanged = change?.request && sub.state === "active" && sub.renews &&
        Boolean(change.changeId) === Boolean(sub.scheduled);
      // A paused subscription hides its schedule, so neither write is confirmed.
      if (intent || unchanged || (change?.request && sub.state === "paused")) {
        if (event.id !== (intent ? "cancel:" + intent.request : "change:" + change.request)) return;
        if (unchanged && sub.scheduled) verifyChange(c, g, change, sub.scheduled);
        // Seeing the old state does not prove a write failed. Bound the GETs
        // and keep the intent for explicit recovery, never replay a write.
        const now = Date.now();
        const review = event.attempts >= 2 || g.end <= now + 300000;
        const changed = run(`UPDATE hosted_events SET state=?,attempts=attempts+1,nextAt=?
          WHERE id=? AND state='queued' AND attempts=? AND nextAt<=?`,
          review ? "review" : "queued", now + 30000, event.id, event.attempts, now);
        if (changed.changes && review) s.audit(intent ? "cancellation_review" : "plan_change_review",
          c.orderId, { grant: (intent ?? change).grantId });
        return event.id;
      }
      if (sub.state === "active" && sub.renews) syncChange(c, g, sub);
    });
  }

  async function revokeClosedKeys(disable) {
    const keys = s.all(`SELECT k.grantId FROM ai_keys k JOIN grants g ON g.id=k.grantId
      JOIN hosted_orders h ON h.orderId=g.orderId JOIN ai_contracts c ON c.orderId=g.orderId
      JOIN ai_periods p ON p.grantId=g.id
      WHERE k.state IN ('ready','disabling') AND (p.frozen=1 OR c.state='canceled' OR
        (c.scheduledAction='cancel' AND g.end<=?) OR
        EXISTS(SELECT 1 FROM ai_paid_upgrades u WHERE u.previousGrantId=g.id))
      ORDER BY k.rowid LIMIT 20`, Date.now());
    for (const row of keys) {
      try {
        await disable(row.grantId);
      } catch {
        s.audit("disable_pending", row.grantId, { provider });
      }
    }
  }

  // Elapsed time alone cannot release a reservation or prove non-payment.
  async function checkPromotion(order) {
    const row = get("SELECT owner FROM ai_contracts WHERE orderId=? AND retired=0 AND state='pending'", order);
    if (!row) return;
    const c = s.contract(row.owner);
    check(c?.orderId === order, "subscription_changed");
    try {
      await checkPending(c, async () => {});
    } catch (error) {
      if (error.message === "checkout_expired") return;
      throw error;
    }
    check(false, "checkout_in_review");
  }

  function resumeAttributedUpgrades() {
    // Release only the polling hold. A fresh provider read is still required
    // before changing any subscription, reservation or grant.
    run(`UPDATE hosted_events SET state='queued',attempts=0,nextAt=?
      WHERE state='waiting_notice' AND kind='upgrade' AND EXISTS (
        SELECT 1 FROM hosted_upgrades q WHERE q.request=hosted_events.resource AND q.state='pending'
          AND (hosted_events.nextAt<=? OR q.linkNotice=1 OR NOT EXISTS (SELECT 1 FROM hosted_payment_notices n
            WHERE (n.orderId IS NULL OR n.orderId=q.orderId) AND n.observed>=q.quotedAt)))`, Date.now(), Date.now());
  }

  async function drain() {
    resumeAttributedUpgrades();
    for (const event of s.all(`SELECT * FROM hosted_events WHERE state='queued' AND nextAt<=?
        ORDER BY rowid LIMIT 20`, Date.now())) {
      try {
        if (event.kind === "payment") await reconcile(event.resource);
        else if (event.kind === "reservation") {
          tx(() => {
            check(get("SELECT 1 FROM hosted_events WHERE id=? AND kind='reservation' AND state='queued' AND nextAt<=?",
              event.id, Date.now()), "checkout_in_review");
            expireOrder(event.resource);
          });
        } else if (event.kind === "promotion") await checkPromotion(event.resource);
        else if (event.kind === "upgrade") check(!await upgrades.poll(event.resource), "upgrade_pending");
        else if (await refresh(event.resource, event) === event.id) continue;
        run("UPDATE hosted_events SET state='processed' WHERE id=?", event.id);
      } catch (error) {
        if (event.kind === "payment" && error?.message === "hosted_terms_changed" &&
            error.orderId && Number.isSafeInteger(error.ends)) {
          // Persist the originally verified window. A later renewal must not
          // turn an old receipt into a new entitlement while consent is pending.
          tx(() => {
            run("INSERT OR IGNORE INTO hosted_terms_windows VALUES(?,?,?)",error.orderId,ref(event.resource),error.ends);
            run("UPDATE hosted_events SET state='waiting_terms' WHERE id=? AND state='queued'", event.id);
          });
          continue;
        }
        if (event.kind === "payment" && ["paid_renewal_overlap_review", "hosted_receipt_review"].includes(error?.message)) {
          run("UPDATE hosted_events SET state='review' WHERE id=? AND state='queued'", event.id);
          continue;
        }
        if (event.kind === "payment" && error?.message === "hosted_upgrade_pending") {
          // This renewal is verified but waiting for another payment. Do
          // not spend the provider retry budget on a local ordering barrier.
          run(`UPDATE hosted_events SET state='waiting_upgrade' WHERE id=? AND state='queued'
            AND EXISTS (SELECT 1 FROM hosted_renewal_holds h JOIN hosted_upgrades u ON u.request=h.request
              WHERE h.payment=? AND u.state='pending')`,event.id,ref(event.resource));
          continue;
        }
        const retryAt = error?.status === 429 && Number.isSafeInteger(error.retryAt) ? error.retryAt : 0;
        // A processing card may settle or fail silently after the link expires.
        // Keep a slow read-only check for hosted authorizations, never resubmit.
        const watch = event.attempts >= 15 && event.kind === "upgrade" &&
          get("SELECT 1 FROM hosted_upgrades WHERE request=? AND state='pending' AND linkPayment IS NOT NULL",event.resource);
        const delay = watch ? 900000 : Math.min(300000, 1000 * 2 ** Math.min(10,event.attempts));
        run("UPDATE hosted_events SET state=?,attempts=attempts+1,nextAt=? WHERE id=? AND state='queued'",
          event.attempts >= 15 && !watch ? "review" : "queued",Math.max(retryAt,Date.now()+delay),event.id);
        if (retryAt > Date.now()) break;
      }
    }
    resumeAttributedUpgrades();
  }
  const unsupported = () => check(false, "not_available");
  return { provider, checkout, checkoutQuote: marketing.quote, checkPending, closeUnused, accept, drain, watchPayments, revokeClosedKeys, manage,
    upgradeBreakdown: upgrades.breakdown, upgradeQuote: upgrades.quote, checkUpgrade: upgrades.status, resumableUpgrade: upgrades.resumable, upgradePending: c => !!upgrades.pending(c),
    checkCancellation: (owner, authorize) => cancellation(owner, authorize),
    cancellationPending: c => !!pendingCancellation(c),
    changePending: c => !!pendingChange(c)?.request, canSchedule: adapter.canSchedule, cancelCheckout: unsupported,
    reprice: unsupported, release: unsupported };
}
