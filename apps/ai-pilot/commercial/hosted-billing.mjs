import { digest } from "../ledger.mjs";
import { requireState as check } from "./periods.mjs";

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
      CREATE TABLE IF NOT EXISTS hosted_events(id TEXT PRIMARY KEY,kind TEXT NOT NULL,resource TEXT NOT NULL,
        hash TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER DEFAULT 0,nextAt INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS hosted_queue ON hosted_events(state,nextAt);
    `);
    run("INSERT OR IGNORE INTO hosted_merchant VALUES(1,?,?)", provider, merchant);
    check(get("SELECT 1 FROM hosted_merchant WHERE provider=? AND merchant=?", provider, merchant) &&
      !get("SELECT 1 FROM orders o LEFT JOIN hosted_orders h ON h.orderId=o.id WHERE o.currency='USD' AND h.orderId IS NULL"),
    "wrong_merchant");
  });
  let listener;
  function watchPayments(next) {
    listener = next;
    return () => { listener = undefined; };
  }

  async function resume(c, authorize, revision) {
    const order = get("SELECT session FROM hosted_orders WHERE orderId=?", c.orderId);
    check(order?.session && c.session === ref(order.session), "checkout_in_review");
    const status = await adapter.session(order.session);
    await authorize();
    if (status.paid) {
      const id = "readback:" + status.paid;
      run("INSERT OR IGNORE INTO hosted_events(id,kind,resource,hash,state) VALUES(?,'payment',?,?,'queued')",
        id, status.paid, digest(id));
      listener?.queued();
    }
    check(!status.processing, "checkout_in_review");
    if (status.expired) {
      tx(() => {
        check(run(`UPDATE ai_contracts SET state='canceled',retired=1 WHERE orderId=?
          AND state='pending' AND subscription IS NULL AND retired=0`, c.orderId).changes, "subscription_changed");
        run("UPDATE orders SET state='expired',url=NULL WHERE id=?", c.orderId);
        s.audit("checkout_expired", c.orderId, { provider });
      });
      check(false, "checkout_expired");
    }
    s.enabled("checkout", c.owner);
    s.catalog.sale(c.sku, revision);
    check(s.contract(c.owner)?.state === "pending", "subscription_changed");
    return c.url;
  }

  const busy = new Set();
  async function checkout(owner, email, plan, authorize, revision = 1) {
    check(!busy.has(owner), "checkout_in_review");
    busy.add(owner);
    try {
      s.enabled("checkout", owner);
      const prior = s.contract(owner);
      const pending = prior?.state === "pending";
      if (pending) check(prior.sku === plan, "checkout_in_review");
      s.catalog.sale(plan, revision);
      if (pending && prior.url) return await resume(prior, authorize, revision);
      const restart = s.restartable(prior) ? prior.orderId : null;
      // A failed checkout POST can leave a reservation without a URL. Retry the
      // same product and idempotency key, subject to the current sale controls.
      const pinned = pending ? prior.revision : revision;
      const offer = s.catalog.read(pinned).plans.find((p) => p.id === plan);
      check(offer?.available, "sale_paused");
      const product = await adapter.offer(offer);
      await authorize();
      const c = tx(() => {
        check(s.contract(owner)?.orderId === prior?.orderId, "subscription_changed");
        const row = s.order(owner, plan, revision, restart);
        check(row.revision === pinned, "stale_catalog");
        run("INSERT OR IGNORE INTO hosted_orders(orderId,product) VALUES(?,?)", row.orderId, product);
        check(get("SELECT 1 FROM hosted_orders WHERE orderId=? AND product=?", row.orderId, product),
          "subscription_changed");
        return row;
      });
      check(!c.url && (!c.customer || c.customer.startsWith(provider + ":")), "wrong_merchant");
      const customerId = c.customer?.slice(provider.length + 1);
      const session = await adapter.start({ order: c.orderId, email, product, customerId });
      // Authorize against the pending view before attaching the new session,
      // which changes the view stamp even when the order itself is unchanged.
      await authorize();
      s.enabled("checkout", owner);
      s.catalog.sale(plan, revision);
      tx(() => {
        check(run("UPDATE hosted_orders SET session=? WHERE orderId=? AND session IS NULL",
          session.id, c.orderId).changes, "checkout_in_review");
        check(run("UPDATE orders SET session=?,url=?,state='dispatching' WHERE id=? AND state='pending'",
          ref(session.id), session.url, c.orderId).changes, "checkout_in_review");
      });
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
      if (kind === "hold") {
        run("INSERT OR IGNORE INTO ai_adjustment_holds(payment,event) VALUES(?,?)", ref(resource), ref(id));
        s.freezeInTransaction(ref(resource), "provider_adjustment");
      }
    });
    listener?.queued();
  }

  function contract(field, value) {
    return get(`SELECT c.*,o.sku,o.amount,h.product,h.session AS checkout
      FROM hosted_orders h JOIN ai_contracts c ON c.orderId=h.orderId JOIN orders o ON o.id=h.orderId
      WHERE ${field}=? AND c.retired=0`, value);
  }
  function applyState(c, sub) {
    check((c.state !== "canceled" || sub.state === "canceled") &&
      sub.product === c.product && sub.amount === c.amount &&
      get("SELECT 1 FROM ai_customers WHERE owner=? AND customer=?", c.owner, ref(sub.customer)),
    "subscription_changed");
    check(run(`UPDATE ai_contracts SET state=?,renew=?,nextAt=?,updated=?,scheduledAction=? WHERE orderId=?
      AND retired=0 AND subscription=?`, sub.state, Number(sub.renews), sub.nextAt,
    Date.now(), sub.state === "active" && !sub.renews ? "cancel" : null, c.orderId, ref(sub.id)).changes, "subscription_changed");
  }

  async function reconcile(id) {
    const p = await adapter.payment(id);
    const sub = await adapter.subscription(p.subscription);
    const grant = tx(() => {
      const c = p.renewal ? contract("c.subscription", ref(sub.id)) : contract("h.session", p.session);
      check(c && (p.renewal || c.orderId === p.order) && sub.customer === p.customer &&
        p.amount === c.amount && sub.state === "active", "payment_review");
      const payment = ref(id);
      if (!p.renewal && !c.subscription) {
        run("UPDATE ai_customers SET customer=? WHERE owner=? AND customer IS NULL", ref(sub.customer), c.owner);
        check(run("UPDATE orders SET session=? WHERE id=? AND session=? AND state='dispatching'",
          payment, c.orderId, ref(p.session)).changes, "payment_review");
      }
      const grantId = s.grant(s.contract(c.owner, c.orderId), {
        payment, subscription: ref(sub.id), plan: c.sku, start: p.start, end: p.end,
        tax: p.tax, fee: null, invoice: null,
        confirmedInitialWindow: !p.renewal && sub.previousAt === p.start && sub.nextAt === p.end,
      });
      applyState(c, sub);
      return grantId;
    });
    listener?.active(grant);
  }

  async function refresh(id) {
    const sub = await adapter.subscription(id);
    tx(() => {
      const c = contract("c.subscription", ref(id));
      if (c) applyState(c, sub);
    });
  }

  async function revokeClosedKeys(disable) {
    const keys = s.all(`SELECT k.grantId FROM ai_keys k JOIN grants g ON g.id=k.grantId
      JOIN hosted_orders h ON h.orderId=g.orderId JOIN ai_contracts c ON c.orderId=g.orderId
      JOIN ai_periods p ON p.grantId=g.id
      WHERE k.state IN ('ready','disabling') AND (p.frozen=1 OR c.state='canceled')
      ORDER BY k.rowid LIMIT 20`);
    for (const row of keys) {
      try {
        await disable(row.grantId);
      } catch {
        s.audit("disable_pending", row.grantId, { provider });
      }
    }
  }

  async function drain() {
    for (const event of s.all(`SELECT * FROM hosted_events WHERE state='queued' AND nextAt<=?
        ORDER BY rowid LIMIT 20`, Date.now())) {
      try {
        if (event.kind === "payment") await reconcile(event.resource);
        else await refresh(event.resource);
        run("UPDATE hosted_events SET state='processed' WHERE id=?", event.id);
      } catch {
        run("UPDATE hosted_events SET state=?,attempts=attempts+1,nextAt=? WHERE id=?",
          event.attempts >= 15 ? "review" : "queued",
          Date.now() + Math.min(300000, 1000 * 2 ** event.attempts), event.id);
      }
    }
  }
  const unsupported = () => check(false, "not_available");
  return { provider, checkout, accept, drain, watchPayments, revokeClosedKeys, manage: unsupported, cancelCheckout: unsupported,
    reprice: unsupported, release: unsupported };
}
