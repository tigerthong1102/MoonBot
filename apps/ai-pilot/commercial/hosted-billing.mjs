import { hostedPromotions } from "./hosted-promotions.mjs";
import { hostedUpgrades } from "./hosted-upgrades.mjs";
import { randomUUID } from "node:crypto";
import { digest } from "../ledger.mjs";
import { readPaidSubscription } from "./bundle-grants.mjs";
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
      CREATE TABLE IF NOT EXISTS hosted_plan_changes(orderId TEXT PRIMARY KEY REFERENCES hosted_orders(orderId),
        grantId TEXT NOT NULL REFERENCES grants(id),plan TEXT NOT NULL,product TEXT NOT NULL,
        changeId TEXT,request TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS hosted_cancellations(orderId TEXT PRIMARY KEY REFERENCES hosted_orders(orderId),
        grantId TEXT NOT NULL REFERENCES grants(id),request TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS hosted_events(id TEXT PRIMARY KEY,kind TEXT NOT NULL,resource TEXT NOT NULL,
        hash TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER DEFAULT 0,nextAt INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS hosted_queue ON hosted_events(state,nextAt);
    `);
    run("INSERT OR IGNORE INTO hosted_merchant VALUES(1,?,?)", provider, merchant);
    check(get("SELECT 1 FROM hosted_merchant WHERE provider=? AND merchant=?", provider, merchant) &&
      !get("SELECT 1 FROM orders o LEFT JOIN hosted_orders h ON h.orderId=o.id WHERE o.currency='USD' AND h.orderId IS NULL"),
    "wrong_merchant");
  });
  const marketing = hostedPromotions(s, adapter);
  let listener;
  function watchPayments(next) {
    listener = next;
    return () => { listener = undefined; };
  }

  function expireOrder(order) {
    check(run(`UPDATE ai_contracts SET state='canceled',retired=1 WHERE orderId=?
      AND state='pending' AND subscription IS NULL AND retired=0`, order).changes, "subscription_changed");
    run("UPDATE orders SET state='expired',url=NULL WHERE id=?", order);
    marketing.release(order);
    s.audit("checkout_expired", order, { provider });
  }

  async function checkPending(c, authorize) {
    check(c?.state === "pending" && c.url && !c.subscription, "subscription_changed");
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
    check(!status.paid && !status.processing, "checkout_in_review");
    if (status.expired) {
      tx(() => expireOrder(c.orderId));
      check(false, "checkout_expired");
    }
    const current = s.contract(c.owner);
    check(current?.orderId === c.orderId && current.state === "pending" && current.session === c.session,
      "subscription_changed");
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
      if (pending && prior.url) return prior.url;
      check(offer?.available, "sale_paused");
      const original = pending && get("SELECT product FROM hosted_orders WHERE orderId=?", prior.orderId);
      const product = await adapter.offer(original ? { ...offer, price: original.product } : offer);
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
      // Mark the dispatch before network I/O. From here on, only provider
      // readback can release the slot, even after a lost HTTP response.
      if (discountCode) check(run(`UPDATE hosted_events SET kind='promotion' WHERE id=?
        AND kind IN ('reservation','promotion') AND state='queued'
        AND EXISTS (SELECT 1 FROM orders WHERE id=? AND state='pending' AND created+?>?)`,
      "promotion:" + c.orderId, c.orderId, 25 * 3600000, Date.now()).changes, "checkout_in_review");
      const session = await adapter.start({ order: c.orderId, email, product, customerId, discountCode });
      // Validate the caller against the pre-dispatch view. A logout or sale
      // pause must not orphan a session that the processor already issued.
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
  const pendingCancellation = c => get("SELECT * FROM hosted_cancellations WHERE orderId=?", c.orderId);
  const latest = c => get(`SELECT g.*,p.plan FROM grants g JOIN ai_periods p ON p.grantId=g.id
    WHERE g.orderId=? ORDER BY g.start DESC LIMIT 1`, c.orderId);
  function terms(c, id) {
    const offer = s.catalog.read(c.revision).plans.find(p => p.id === id);
    check(offer, "subscription_changed");
    return offer;
  }
  const upgrades = hostedUpgrades(s, adapter, {
    tx, ref, busy, currentContract, terms, latest, matchesPeriod, pendingChange, pendingCancellation,
    reconcile, applyState, notify: () => listener?.queued(),
  });
  function matchesPeriod(c, g, sub) {
    check(c.subscription === ref(sub.id) && c.customer === ref(sub.customer) && c.orderId === sub.order,
      "subscription_changed");
    if (sub.state !== "active" && c.product !== sub.product) {
      const change = pendingChange(c);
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
    if (scheduledAction) check(!sub.scheduled && !c.nextPlan && !pendingChange(c), "subscription_changed");
    const intent = pendingCancellation(c);
    if (intent && (scheduledAction || sub.state === "canceled")) finishCancellation(intent, "cancellation_confirmed");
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
      function validate(snapshot) {
        const now = currentContract(owner);
        const paid = s.current(owner);
        check(g && snapshot?.subscription?.startsWith(provider + ":") && now?.orderId === snapshot.orderId &&
          now.subscription === snapshot.subscription && now.customer === snapshot.customer &&
          now.product === snapshot.product && now.updated === snapshot.updated && now.revision === snapshot.revision &&
          now.state === "active" && now.renew === 1 && !now.scheduledAction && now.nextAt === g.end &&
          paid?.id === g.id && !paid.frozen && paid.plan === g.plan && paid.start === g.start && paid.end === g.end &&
          paid.orderId === now.orderId && latest(now)?.id === g.id, "subscription_changed");
        check(!now.nextPlan, "keep_plan_first");
        check(!pendingChange(now) && !upgrades.pending(now), "checkout_in_review");
      }
      validate(c);
      check(selection ? selection.plan === g.plan : intent, "subscription_changed");
      check(!intent || intent.grantId === g.id, "subscription_changed");
      if (selection) check(s.catalog.read().revision === selection.revision, "stale_catalog");
      const id = c.subscription.slice(provider.length + 1);
      const before = await adapter.subscription(id);
      matchesPeriod(c, g, before);
      check(before.state === "active" && !before.scheduled, "subscription_changed");
      await authorize();
      const key = intent?.request ?? randomUUID();
      const event = "cancel:" + key;
      const staged = tx(() => {
        validate(c);
        check(pendingCancellation(c)?.request === intent?.request, "subscription_changed");
        if (!before.renews) return applyState(c, before);
        if (!selection) return;
        check(s.catalog.read().revision === selection.revision, "stale_catalog");
        if (intent) {
          check(run("UPDATE hosted_events SET state='queued',attempts=0,nextAt=? WHERE id=?",
            Date.now() + 30000, event).changes, "subscription_changed");
        } else {
          run("INSERT INTO hosted_cancellations(orderId,grantId,request) VALUES(?,?,?)", c.orderId, g.id, key);
          run(`INSERT INTO hosted_events(id,kind,resource,hash,state,nextAt)
            VALUES(?,'subscription',?,?,'queued',?)`, event, id, digest(event), Date.now() + 30000);
        }
        // Consume this confirmation before sending. A retry requires a fresh account view.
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
      // A missing schedule on its own may be a stale read. Keep the intent and
      // reserve until an explicit Keep is confirmed or the next payment settles.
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
          paid?.id === g.id && !paid.frozen && paid.orderId === c.orderId &&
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
      check(keep ? change?.changeId : !change, "checkout_in_review");
      const product = keep ? c.product : await adapter.offer(target);
      check(keep || product !== c.product, "subscription_changed");
      const upgrade = !keep && target.allowance > g.credits;
      const funding = s.funding;
      if (upgrade) {
        check(funding, "funding_unknown");
        await funding.refresh();
      }
      const id = c.subscription.slice(provider.length + 1);
      const before = await adapter.subscription(id);
      matchesPeriod(c, g, before);
      const retry = keep && change.request;
      check(before.renews && (Boolean(before.scheduled) === keep || retry), "subscription_changed");
      if (keep && before.scheduled) verifyChange(c, g, change, before.scheduled);
      await authorize();
      const key = retry || randomUUID();
      const event = "change:" + key;
      tx(() => {
        validate();
        if (retry) {
          // Only another explicit Keep can retry this exact cancellation.
          check(pendingChange(c)?.request === key, "subscription_changed");
          if (!before.scheduled) return syncChange(c, g, before);
          check(run("UPDATE hosted_events SET state='queued',attempts=0,nextAt=? WHERE id=?",
            Date.now() + 30000, event).changes, "subscription_changed");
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
        // Recover a lost response by reading the subscription. Never resend a mutation from a worker.
        run(`INSERT INTO hosted_events(id,kind,resource,hash,state,nextAt)
          VALUES(?,'subscription',?,?,'queued',?)`, event, id, digest(event), Date.now() + 30000);
      });
      if (retry && !before.scheduled) return;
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
    // A replay can describe an earlier product and billing window on this same subscription.
    const recorded = () => get("SELECT 1 FROM grants WHERE payment=?", payment);
    if (recorded()) return;
    const p = await adapter.payment(id);
    if (p.upgrade && !upgrades.historical(p)) {
      const grant = await upgrades.settle(p);
      if (grant) listener?.active(grant);
      return;
    }
    const sub = await readPaidSubscription(adapter, marketing.fullPricePayment(p));
    const grant = tx(() => {
      if (recorded()) return;
      const c = p.renewal ? contract("c.subscription", ref(sub.id)) : contract("h.session", p.session);
      check(c && !sub.scheduled && c.orderId === sub.order && (p.order === c.orderId || (p.renewal && p.order == null)) &&
        (!p.renewal || p.session == null || p.session === c.checkout), "payment_review");
      const prior = latest(c);
      upgrades.supersede(c, prior, p, sub);
      const change = pendingChange(c);
      let plan = prior?.plan ?? c.sku;
      if (p.renewal) {
        check(prior && prior.end === p.start && c.customer === ref(sub.customer), "renewal_review");
        if (sub.product !== c.product) {
          check(change?.grantId === prior.id && change.product === sub.product &&
            terms(c, change.plan).amount === p.amount, "renewal_review");
          if (change.changeId) check(change.plan === c.nextPlan, "renewal_review");
          else {
            // The switch may have settled before the first successful GET.
            // Recover only the exact recorded request inside this paid-grant transaction.
            check(change.request && c.nextPlan === null && run(
              "UPDATE ai_contracts SET nextPlan=? WHERE orderId=? AND nextPlan IS NULL AND retired=0",
              change.plan, c.orderId,
            ).changes, "renewal_review");
            s.audit("plan_recovered", c.orderId, { from: prior.plan, to: change.plan, at: prior.end });
          }
          plan = change.plan;
        } else check(!p.planChange, "renewal_review");
      } else {
        check(!prior && !c.subscription && sub.amount === c.amount && c.product === sub.product, "payment_review");
        run("UPDATE ai_customers SET customer=? WHERE owner=? AND customer IS NULL", ref(sub.customer), c.owner);
        check(run("UPDATE orders SET session=? WHERE id=? AND session=? AND state='dispatching'",
          payment, c.orderId, ref(p.session)).changes, "payment_review");
      }
      marketing.redeem(c.orderId, payment, p, terms(c, plan).amount);
      const grantId = s.grant(s.contract(c.owner, c.orderId), {
        payment, subscription: ref(sub.id), plan, start: p.start, end: p.end,
        tax: p.tax, fee: null, invoice: null, confirmedInitialWindow: !p.renewal,
      });
      if (change) {
        // With prevent_change a failed switch can be followed by a paid renewal on the original product.
        clearChange(change);
        run("UPDATE hosted_orders SET product=? WHERE orderId=?", sub.product, c.orderId);
      }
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
    if (grant) listener?.active(grant);
  }

  async function refresh(id) {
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
      // Commit a verified pause/resumption even while a cancellation is unresolved.
      const intent = pendingCancellation(c);
      if (intent) return "cancel:" + intent.request;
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

  // Reclaim an abandoned checkout even if the customer never returns.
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

  async function drain() {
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
        else if (await refresh(event.resource) === event.id) {
          run("UPDATE hosted_events SET nextAt=? WHERE id=? AND state='queued'", Date.now() + 300000, event.id);
          continue;
        }
        run("UPDATE hosted_events SET state='processed' WHERE id=?", event.id);
      } catch {
        run("UPDATE hosted_events SET state=?,attempts=attempts+1,nextAt=? WHERE id=? AND state='queued'",
          event.attempts >= 15 ? "review" : "queued",
          Date.now() + Math.min(300000, 1000 * 2 ** event.attempts), event.id);
      }
    }
  }
  const unsupported = () => check(false, "not_available");
  return { provider, checkout, checkoutQuote: marketing.quote, checkPending, accept, drain, watchPayments, revokeClosedKeys, manage,
    upgradeBreakdown: upgrades.breakdown, upgradeQuote: upgrades.quote, checkUpgrade: upgrades.status, upgradePending: c => !!upgrades.pending(c),
    checkCancellation: (owner, authorize) => cancellation(owner, authorize),
    cancellationPending: c => !!pendingCancellation(c),
    changePending: c => !!pendingChange(c)?.request, canSchedule: adapter.canSchedule, cancelCheckout: unsupported,
    reprice: unsupported, release: unsupported };
}
