import { digest } from "../ledger.mjs";
import { requireState as check } from "./periods.mjs";

// A retry of the original POST must stop working once its unpaid order is retired.
export function checkoutGeneration(s, owner) {
  const last = s.get(
    "SELECT orderId FROM ai_contracts WHERE owner=? AND retired=1 AND subscription IS NULL AND state='canceled' ORDER BY rowid DESC LIMIT 1",
    owner,
  );
  if (last) return digest("checkout:" + last.orderId);
}

export function paymentReported(s, payment) {
  return !!payment && !!s.get(
    `SELECT 1 FROM ai_events WHERE resource=? AND kind IN ('transaction.paid','transaction.completed')
     UNION ALL SELECT 1 FROM ai_payment_observations WHERE payment=? LIMIT 1`,
    payment,
    payment,
  );
}

export function observePayment(s, row) {
  if (row.status === "paid" || row.status === "completed")
    s.run("INSERT OR IGNORE INTO ai_payment_observations VALUES(?,?,?)", row.id, row.status, Date.now());
}

export function checkoutView(c) {
  if (c?.currency !== "USD" || c.retired || c.subscription || c.state !== "pending") return;
  if (c.phase === "pending" ? c.session || c.url : c.phase !== "dispatching" || !c.session) return;
  return digest(JSON.stringify([c.owner, c.orderId, c.session, c.revision, c.sku, c.phase]));
}

export function unpaidCheckouts(s, api, pinned) {
  const review = "checkout_in_review";
  function eligible(c, row) {
    check(checkoutView(c), review);
    if (!c.session) return check(!row, review);
    check(!paymentReported(s, c.session), review);
    const item = row?.items?.[0];
    const offer = pinned(c.revision).find((p) => p.id === c.sku);
    check(
      offer && row?.id === c.session && row.origin === "api" && row.collection_mode === "automatic" &&
        row.currency_code === "USD" && row.customer_id === c.customer && c.customer &&
        row.subscription_id === null && row.custom_data?.order === c.orderId &&
        Array.isArray(row.items) && row.items.length === 1 && item?.quantity === 1 &&
        item.price?.id === offer.price && item.price.product_id === offer.product &&
        Array.isArray(row.payments) && row.payments.every((p) => p?.status === "error" && p.captured_at === null) &&
        (row.adjustments === undefined || (Array.isArray(row.adjustments) && !row.adjustments.length)) &&
        !s.get("SELECT 1 FROM ai_adjustment_holds WHERE payment=?", c.session),
      review,
    );
  }

  function retire(c, row) {
    s.ledger.tx(() => {
      const current = s.contract(c.owner, c.orderId);
      if (current?.retired && current.state === "canceled" && !current.subscription &&
          current.phase === "canceled" && current.session === c.session) return;
      check(current && checkoutView(current) === checkoutView(c), review);
      eligible(current, row);
      check(!row || row.status === "canceled", review);
      check(!s.get("SELECT 1 FROM grants WHERE orderId=?", c.orderId), review);
      s.run("UPDATE orders SET state='canceled',url=NULL WHERE id=?", c.orderId);
      s.run("UPDATE ai_contracts SET state='canceled',retired=1 WHERE orderId=?", c.orderId);
      s.audit("cancel_checkout", c.orderId, { payment: c.session });
    });
  }

  function reconciled(row) {
    const order = s.get("SELECT owner,id FROM orders WHERE session=?", row.id);
    if (!order) {
      if (row.origin === "api" && row.custom_data?.order && typeof row.custom_data.order === "string")
        check(!s.get("SELECT 1 FROM orders WHERE id=? AND state='dispatching' AND session IS NULL",
          row.custom_data.order), "awaiting_order");
      return;
    }
    const c = s.contract(order.owner, order.id);
    if (c?.currency === "USD") retire(c, row);
  }

  async function cancel(owner, view, authorize) {
    const c = s.contract(owner);
    check(view && view === checkoutView(c), "subscription_changed");
    if (!c.session) {
      await authorize();
      return retire(c);
    }
    check(/^txn_[a-z0-9]{26}$/.test(c.session), review);
    const path = "/transactions/" + c.session;
    const read = async () => {
      const result = await api(path + "?include=adjustments");
      check(result?.id === c.session, review);
      observePayment(s, result);
      return result;
    };
    const row = await read();
    await authorize();
    const current = s.contract(owner, c.orderId);
    if (current?.retired && current.phase === "canceled" && !current.subscription && current.session === c.session)
      return;
    check(view === checkoutView(current), "subscription_changed");
    eligible(current, row);
    if (row.status === "canceled") return retire(c, row);
    check(["draft", "ready"].includes(row.status), review);
    try {
      await api(path, { status: "canceled" }, "PATCH");
    } catch {
      // A lost response is ambiguous. Only a separate read can release the reservation.
    }
    const confirmation = await read();
    check(confirmation?.id === c.session && confirmation.status === "canceled", review);
    retire(c, confirmation);
  }

  return { cancel, reconciled };
}
