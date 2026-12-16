import { observePayment, paymentReported, unpaidCheckouts } from "./unpaid-checkout.mjs";
import { adjustments } from "./adjustments.mjs";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Fault, digest } from "../ledger.mjs";
import { billingPrices, mappedPrice, rememberPrices } from "./paddle-base.mjs";
import { requireState as check } from "./periods.mjs";

function id(value, prefix) {
  check(typeof value === "string" && new RegExp("^" + prefix + "_[a-z0-9]{26}$").test(value), "paddle_id");
  return value;
}
function minor(value) {
  check(typeof value === "string" && /^(0|[1-9][0-9]{0,8})$/.test(value), "invalid_total");
  return Number(value);
}
function signedEvent(raw, header, secret, prefix) {
  const parts = header?.split(";").map((t) => t.trim()) ?? [];
  const ts = parts.filter((p) => p.startsWith("ts="));
  if (
    !secret ||
    ts.length !== 1 ||
    !/^ts=\d{10}$/.test(ts[0]) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(ts[0].slice(3))) > 5
  )
    throw new Fault(401, "invalid_signature");
  const expected = createHmac("sha256", secret)
    .update(ts[0].slice(3) + ":")
    .update(raw)
    .digest();
  if (!parts.some((p) => /^h1=[0-9a-f]{64}$/.test(p) && timingSafeEqual(expected, Buffer.from(p.slice(3), "hex"))))
    throw new Fault(401, "invalid_signature");
  const event = JSON.parse(raw.toString("utf8"));
  id(event.event_id, prefix);
  check(
    Number.isFinite(Date.parse(event.occurred_at)) &&
      /^(transaction|subscription|adjustment|customer)\.[a-z_]+$/.test(event.event_type),
  );
  const family = event.event_type.split(".")[0];
  id(event.data?.id, { transaction: "txn", subscription: "sub", adjustment: "adj", customer: "ctm" }[family]);
  return event;
}
export function verifyEvent(raw, header, secret) {
  return signedEvent(raw, header, secret, "evt");
}

// Paddle uses ntfsimevt_ for simulator deliveries. They must never enter the fulfillment queue.
// https://developer.paddle.com/api-reference/simulation-run-events/get-simulation-event/
export function simulationReceiver({ environment, traffic_source, endpoint_secret_key }, record) {
  check(environment === "sandbox" && traffic_source === "simulation", "simulation_only");
  check(typeof record === "function" && endpoint_secret_key?.startsWith("pdl_ntfset_"), "simulation_config");
  const received = new Set();
  return {
    accept(raw, header) {
      const event = signedEvent(raw, header, endpoint_secret_key, "ntfsimevt");
      const key = digest(event.event_id);
      if (received.has(key)) return;
      check(received.size < 512, "simulation_full");
      record({ id: key, kind: event.event_type, occurred: event.occurred_at });
      received.add(key);
    },
  };
}

export function paddleApi(environment, key, http = fetch) {
  check(
    ["sandbox", "live"].includes(environment) &&
      key?.startsWith("pdl_" + (environment === "sandbox" ? "sdbx" : "live") + "_apikey_"),
    "paddle_environment",
  );
  const host = environment === "sandbox" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  return async (path, body, method = body ? "POST" : "GET") => {
    const response = await http(host + path, {
      method,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", "Paddle-Version": "1" },
      redirect: "error",
      signal: AbortSignal.timeout(12000),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Fault(503, "paddle_" + response.status);
    const result = await response.json();
    check(!result.meta?.pagination?.has_more, "pagination_review");
    return result.data;
  };
}
export function validatePrice(price, p, product) {
  check(
    price?.product_id === id(product, "pro") &&
      price.status === "active" &&
      price.billing_cycle?.interval === "month" &&
      price.billing_cycle.frequency === 1 &&
      price.unit_price?.currency_code === "USD" &&
      minor(price.unit_price.amount) === p.amount &&
      !price.trial_period &&
      !price.unit_price_overrides?.length &&
      price.tax_mode === "external" &&
      price.quantity?.minimum === 1 &&
      price.quantity.maximum === 1,
    "price_review",
  );
}
export function billing(s, config, api = paddleApi(s.environment, config.apiKey)) {
  check(config.environment === s.environment);
  const adjustment = adjustments(s);
  const catalog = billingPrices(s, config);
  function withOriginals(action) {
    return s.ledger.tx(() => {
      rememberPrices(s, catalog);
      return action();
    });
  }
  const pinned = (revision) => s.catalog.read(revision).plans.map((p) => {
    const row = catalog.find((item) => item.id === p.id);
    return { ...p, price: mappedPrice(row, p), product: row.product };
  });
  async function reprice(actor, expected, rate, authorize) {
    const base = catalog.find((p) => p.id === rate?.plan);
    check(base && !catalog.some((p) => p.price === rate.price || p.commercialPrice === rate.price), "price_reused");
    const price = await api("/prices/" + id(rate.price, "pri"));
    check(price.id === rate.price, "price_review");
    validatePrice(price, rate, base.product);
    await authorize();
    return withOriginals(() => s.catalog.recordRate(actor, expected, rate));
  }
  const item = (p) => [{ price_id: p.price, quantity: 1 }];
  async function offer(name, revision) {
    const p = pinned(revision).find((x) => x.id === name);
    check(p, "unknown_plan");
    const price = await api("/prices/" + p.price);
    check(price.id === p.price);
    validatePrice(price, p, p.product);
    return p;
  }
  const running = new Set();
  const unpaid = unpaidCheckouts(s, api, pinned);
  async function exclusive(owner, operation) {
    check(!running.has(owner), "checkout_in_review");
    running.add(owner);
    try {
      return await operation();
    } finally {
      running.delete(owner);
    }
  }
  const checkout = (owner, ...args) => exclusive(owner, () => startCheckout(owner, ...args));
  const cancelCheckout = (owner, view, authorize) => exclusive(owner, () => unpaid.cancel(owner, view, authorize));
  async function startCheckout(owner, email, name, authorize, revision) {
    const prior = s.contract(owner);
    const terms = prior?.state === "pending" ? prior.revision : (revision ?? 1);
    const p = await offer(name, terms);
    let restart = null;
    if (s.restartable(prior)) {
      const sub = await refresh(prior);
      check(sub.status === "canceled", "subscription_changed");
      restart = prior.orderId;
    }
    if (s.environment === "live") await s.funding?.refresh();
    await authorize();
    check(s.contract(owner)?.orderId === prior?.orderId, "subscription_changed");
    const c = withOriginals(() => s.order(owner, p.id, revision, restart));
    check(c.revision === terms, "checkout_in_review");
    check(!paymentReported(s, c.session), "checkout_in_review");
    if (c.url) return c.url;
    let customer = c.customer;
    if (!customer) {
      const result = await api("/customers", { email, custom_data: { order: c.orderId } });
      check(result.email === email);
      customer = id(result.id, "ctm");
      s.run("UPDATE ai_customers SET customer=? WHERE owner=? AND customer IS NULL", customer, owner);
    }
    if (s.environment === "live") await s.funding.refresh();
    await authorize();
    if (s.environment === "live") s.funding.requireCoverage("checkout");
    s.enabled("checkout", owner);
    s.catalog.sale(p.id, revision ?? 1);
    check(
      s.run("UPDATE orders SET state='dispatching' WHERE id=? AND state='pending' AND session IS NULL", c.orderId)
        .changes,
      "checkout_in_review",
    );
    const txn = await api("/transactions", {
      items: item(p),
      customer_id: customer,
      currency_code: "USD",
      collection_mode: "automatic",
      custom_data: { order: c.orderId },
    });
    check(txn.customer_id === customer);
    const transaction = id(txn.id, "txn");
    const url = URL.canParse(txn.checkout?.url) ? new URL(txn.checkout.url) : null;
    const usable = url?.protocol === "https:" && url.origin === config.origin &&
      !url.username && !url.password && url.searchParams.getAll("_ptxn").length === 1 &&
      url.searchParams.get("_ptxn") === transaction;
    check(
      s.run("UPDATE orders SET session=?,url=? WHERE id=? AND state='dispatching' AND session IS NULL",
        transaction, usable ? url.href : null, c.orderId).changes === 1,
    );
    check(!paymentReported(s, transaction), "checkout_in_review");
    check(usable, "checkout_domain");
    return url.href;
  }
  let worker;
  function watchPayments(listener) {
    check(s.environment === "live" && !worker, "payment_worker");
    worker = listener;
    return () => { worker = undefined; };
  }
  function accept(raw, header) {
    const e = verifyEvent(raw, header, config.webhookSecret);
    const queued = s.ledger.tx(() => {
      const inserted = s.run(
        "INSERT OR IGNORE INTO ai_events(id,kind,resource,occurred,hash,state) VALUES(?,?,?,?,?,'queued')",
        e.event_id,
        e.event_type,
        e.data.id,
        e.occurred_at,
        digest(raw),
      );
      if (inserted.changes && e.event_type.startsWith("transaction.")) observePayment(s, e.data);
      if (inserted.changes && e.event_type.startsWith("adjustment.")) {
        const payment = id(e.data.transaction_id, "txn");
        s.run("INSERT OR IGNORE INTO ai_adjustment_holds VALUES(?,?)", payment, e.event_id);
        s.run(
          "INSERT INTO ai_adjustment_notifications VALUES(?,?,?)",
          e.event_id,
          e.data.status ?? null,
          e.data.updated_at ?? null,
        );
        s.freezeInTransaction(payment, e.event_type);
      }
      return inserted.changes;
    });
    if (queued) worker?.queued();
  }
  function lookup(field, value) {
    const row = s.get("SELECT owner,orderId FROM ai_contracts WHERE " + field + "=?", value);
    check(row, "awaiting_order");
    return s.contract(row.owner, row.orderId);
  }
  async function refresh(c, grantId) {
    const sub = await api("/subscriptions/" + id(c.subscription, "sub"));
    check(sub.id === c.subscription && sub.customer_id === c.customer);
    const updated = Date.parse(sub.updated_at);
    check(Number.isSafeInteger(updated));
    const renew = sub.status === "active" && !sub.scheduled_change;
    const action = sub.scheduled_change?.action;
    const scheduled = ["cancel", "pause", "resume"].includes(action) ? action : null;
    const result = s.run(
      "UPDATE ai_contracts SET state=?,renew=?,scheduledAction=?,nextAt=?,updated=? WHERE subscription=? AND updated<=?",
      sub.status,
      +renew,
      scheduled,
      sub.next_billed_at ? Date.parse(sub.next_billed_at) : null,
      updated,
      c.subscription,
      updated,
    );
    if (worker && result.changes && sub.status === "active") {
      const current = grantId ? null : s.current(c.owner);
      if (grantId) worker.active(grantId);
      else if (current?.orderId === c.orderId) worker.active(current.id);
    }
    return sub;
  }
  async function resolveChange(c) {
    const sub = await refresh(c);
    const remote = pinned(c.revision).find((p) => p.price === sub.items?.[0]?.price?.id);
    const previous = s.get(
      "SELECT plan FROM ai_periods JOIN grants ON grants.id=grantId WHERE orderId=? ORDER BY end DESC LIMIT 1",
      c.orderId,
    );
    check(
      sub.items?.length === 1 &&
        remote &&
        sub.items[0].quantity === 1 &&
        [previous?.plan, c.nextPlan].includes(remote.id),
      "change_review",
    );
    if (remote.id === previous.plan) {
      s.run(
        "UPDATE ai_contracts SET nextPlan=NULL WHERE orderId=? AND nextPlan=? AND updated=?",
        c.orderId,
        c.nextPlan,
        Date.parse(sub.updated_at),
      );
      return false;
    }
    return true;
  }
  async function reconcile(payment, expected, canceled = false) {
    const t = await api("/transactions/" + id(payment, "txn") + "?include=adjustments");
    check(t.id === payment);
    observePayment(s, t);
    if (canceled) check(t.status === "canceled", "checkout_in_review");
    if (t.status !== "completed") {
      check(!expected, "adjustment_incomplete");
      check(!paymentReported(s, payment), "payment_review");
      if (t.status === "canceled") unpaid.reconciled(t);
      return false;
    }
    const sub = id(t.subscription_id, "sub");
    const first = s.get("SELECT id,owner FROM orders WHERE session=?", payment);
    const c = first ? s.contract(first.owner, first.id) : lookup("subscription", sub);
    const one = t.items?.[0],
      totals = t.details?.totals;
    const p = pinned(c.revision).find((x) => x.price === one?.price?.id);
    check(
      p &&
        t.items.length === 1 &&
        one.quantity === 1 &&
        one.price.product_id === p.product &&
        t.customer_id === c.customer &&
        t.collection_mode === "automatic" &&
        t.currency_code === "USD" &&
        (first ? c.url && t.custom_data?.order === c.orderId : t.origin === "subscription_recurring") &&
        !t.discount_id &&
        minor(totals.discount) === 0 &&
        minor(totals.subtotal) === p.amount &&
        minor(totals.total) === p.amount + minor(totals.tax) &&
        totals.grand_total === totals.total &&
        minor(totals.balance) === 0 &&
        minor(totals.credit) === 0,
      "payment_review",
    );
    const period = t.billing_period ?? t.details.line_items?.[0]?.billing_period;
    const start = Date.parse(period?.starts_at),
      end = Date.parse(period?.ends_at);
    check(start <= Date.now() + 300000 && Array.isArray(t.adjustments ?? []));
    if (t.adjustments?.length)
      s.ledger.tx(() => {
        s.run("INSERT OR IGNORE INTO ai_adjustment_holds VALUES(?,?)", payment, "readback:" + payment);
      });

    const grantId = s.grant(c, {
      payment,
      subscription: sub,
      plan: p.id,
      start,
      end,
      fee: totals.fee == null ? null : minor(totals.fee),
      tax: minor(totals.tax),
      invoice: t.invoice_number ?? null,
    });
    if (t.adjustments?.length) {
      try {
        adjustment.apply(t, p, expected);
      } catch (error) {
        s.freeze(payment, "adjustment_review");
        throw error;
      }
    } else if (s.get("SELECT 1 FROM ai_adjustment_holds WHERE payment=?", payment)) {
      s.freeze(payment, "adjustment_review");
      check(!expected, "adjustment_incomplete");
    }
    await refresh(s.contract(c.owner, c.orderId), grantId);
    return !!t.adjustments?.length;
  }
  async function release(payment, evidence, operator, authorize) {
    check(await reconcile(payment), "adjustment_incomplete");
    await authorize();
    adjustment.release(payment, evidence, operator);
  }
  let busy = false;
  async function drain() {
    if (busy) return;
    const e = s.get(
      "SELECT * FROM ai_events WHERE state IN ('queued','retry') AND nextAt<=? ORDER BY rowid LIMIT 1",
      Date.now(),
    );
    if (!e) return;
    busy = true;
    try {
      if (e.kind.startsWith("transaction.")) await reconcile(e.resource, undefined, e.kind === "transaction.canceled");
      if (e.kind.startsWith("subscription.")) await refresh(lookup("subscription", e.resource));
      if (e.kind.startsWith("adjustment.")) {
        const a = await api("/adjustments/" + e.resource);
        check(a.id === e.resource);
        const payment = id(a.transaction_id, "txn");
        check(s.get("SELECT payment FROM ai_adjustment_holds WHERE event=?", e.id)?.payment === payment);
        await reconcile(payment, a);
      }
      s.run("UPDATE ai_events SET state='processed' WHERE id=?", e.id);
    } catch {
      s.run(
        "UPDATE ai_events SET attempts=attempts+1,nextAt=?,state=? WHERE id=?",
        Date.now() + Math.min(3600000, 1000 * 2 ** e.attempts),
        e.state === "retry" || e.attempts >= 15 ? "review" : "queued",
        e.id,
      );
    } finally {
      busy = false;
    }
  }
  async function manage(owner, action, name, authorize, revision = 1) {
    let c = s.contract(owner);
    if (action === "portal" && !c?.subscription) {
      const prior = s.get(
        "SELECT c.orderId FROM ai_contracts c JOIN orders o ON o.id=c.orderId WHERE c.owner=? AND c.retired=1 AND o.currency='USD' AND c.subscription IS NOT NULL ORDER BY c.rowid DESC LIMIT 1",
        owner,
      );
      if (prior) c = s.contract(owner, prior.orderId);
    }
    check(c?.subscription);
    const path = "/subscriptions/" + id(c.subscription, "sub");
    if (action === "portal") {
      await authorize();
      const session = await api("/customers/" + id(c.customer, "ctm") + "/portal-sessions", {
        subscription_ids: [c.subscription],
      });
      const url = new URL(session.urls.general.overview);
      check(url.protocol === "https:" && url.hostname.endsWith(".paddle.com"));
      await authorize();
      return url.href;
    }
    if (action === "cancel") {
      await authorize();
      await api(path + "/cancel", { effective_from: "next_billing_period" });
    } else {
      check(action === "change" && c.state === "active" && c.renew);
      const p = await offer(name, c.revision);
      const latest = () => s.get(
        "SELECT credits FROM grants WHERE orderId=? AND end IS NOT NULL ORDER BY start DESC LIMIT 1",
        c.orderId,
      )?.credits;
      const live = s.environment === "live";
      if (live && p.allowance > latest()) await s.funding?.refresh();
      await authorize();
      s.ledger.tx(() => {
        s.enabled("checkout", owner);
        s.catalog.sale(p.id, revision);
        check(
          s.run(
            "UPDATE ai_contracts SET nextPlan=? WHERE orderId=? AND retired=0 AND state='active' AND renew=1 AND nextPlan IS NULL",
            p.id,
            c.orderId,
          ).changes,
        );
        if (live) {
          const current = latest();
          check(Number.isSafeInteger(current), "renewal_review");
          if (p.allowance > current) {
            check(s.funding, "funding_unknown");
            s.funding.requireCoverage("upgrade");
          }
        }
      });
      try {
        await api(path, { items: item(p), proration_billing_mode: "do_not_bill" }, "PATCH");
      } catch (error) {
        if (/^paddle_4(00|01|03|04|22)$/.test(error.message)) {
          s.run("UPDATE ai_contracts SET nextPlan=NULL WHERE orderId=? AND nextPlan=?", c.orderId, p.id);
          throw error;
        }
        if (!(await resolveChange({ ...c, nextPlan: p.id }))) throw error;
      }
    }
    await refresh(c);
  }
  return { reprice, checkout, cancelCheckout, accept, drain, reconcile, manage, refresh, release, watchPayments };
}
