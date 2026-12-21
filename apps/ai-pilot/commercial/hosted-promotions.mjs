import { requireState as check } from "./periods.mjs";

const allowance = (list, deal) => deal.funded ? 100 : Math.floor((list - deal.promoAmount) * 10000 / list) / 100;

export function hostedPromotions(s, adapter) {
  const { get, run, promotions } = s;
  s.db.exec(`CREATE TABLE IF NOT EXISTS hosted_checkout_discounts(
    orderId TEXT PRIMARY KEY REFERENCES hosted_orders(orderId), discountId TEXT UNIQUE NOT NULL, discountCode TEXT)`);
  const saved = id => get("SELECT * FROM hosted_checkout_discounts WHERE orderId=?", id);

  function quote(owner, { plan, amount, revision, promo }) {
    const c = s.contract(owner);
    check(!c || s.restartable(c), "subscription_changed");
    s.enabled("checkout", owner);
    s.catalog.sale(plan, revision);
    const p = s.catalog.read(revision).plans.find(row => row.id === plan);
    check(p?.version === "ai-v2" && p.amount === amount, "subscription_changed");
    const deal = promotions.quote(owner, "checkout", plan, amount, promo);
    check(deal.promoAmount > 0, "promo_unavailable");
    return { list: amount, amount: amount - deal.promoAmount, promoCode: deal.promoCode,
      promoAmount: deal.promoAmount, allowancePercent: allowance(amount, deal) };
  }

  function matches(order, offer, selection) {
    const previous = promotions.get(order);
    if (selection) check(previous && typeof selection.promo === "string" &&
      previous.promoCode === selection.promo.trim().toUpperCase() && previous.promoAmount === selection.promoAmount &&
      allowance(offer.amount, previous) === selection.allowancePercent, "promo_unavailable");
  }
  function reserve(order, owner, offer, selection) {
    if (!selection) return;
    check(offer.version === "ai-v2" && selection.promoAmount > 0, "promo_unavailable");
    promotions.reserve(owner, "checkout", offer.id, offer.amount, selection.promo, selection.promoAmount, order);
    matches(order, offer, selection);
  }

  // A customer-facing campaign code is never sent to the processor.
  // Each order gets one provider deduction, restricted to the first invoice.
  async function issue(order, offer, customerId, product) {
    const deal = promotions.get(order);
    if (!deal) return;
    const { created } = get("SELECT created FROM orders WHERE id=?", order);
    check(Date.now() < created + 25 * 3600000, "checkout_in_review");
    let record = saved(order);
    if (!record) {
      const result = await adapter.discount({ initial: true, request: order, product, list: offer.amount,
        credit: deal.promoAmount, expiresAt: created + 25 * 3600000 }, customerId);
      run("INSERT OR IGNORE INTO hosted_checkout_discounts VALUES(?,?,?)", order, result.discountId, result.discountCode);
      record = saved(order);
      check(record?.discountId === result.discountId, "checkout_in_review");
    }
    check(record.discountCode, "checkout_in_review");
    return record.discountCode;
  }

  function clear(order) {
    run("UPDATE hosted_checkout_discounts SET discountCode=NULL WHERE orderId=?", order);
    run("UPDATE hosted_events SET state='processed' WHERE id=? AND kind IN ('reservation','promotion')", "promotion:" + order);
  }
  function release(order) {
    if (promotions.release(order)) clear(order);
  }

  // Read back the exact coupon as well as the amount. Renewals must be full
  // price even when the subscription began with a marketing campaign.
  function fullPricePayment(p) {
    const deal = !p.renewal && p.order && promotions.get(p.order);
    if (!deal) {
      check(!p.discountId && !p.discounts?.length, "payment_review");
      return p;
    }
    const record = saved(p.order);
    check(record && record.discountId === p.discountId && p.discounts?.length <= 1 &&
      p.discounts.every(id => id === record.discountId) && p.amount > 0, "payment_review");
    return { ...p, amount: p.amount + deal.promoAmount };
  }

  function redeem(order, payment, p, list) {
    check(fullPricePayment(p).amount === list, "payment_review");
    if (p.amount !== list) {
      promotions.redeem(order, payment);
      clear(order);
    }
  }
  return { quote, reserve, matches, issue, release, fullPricePayment, redeem };
}
