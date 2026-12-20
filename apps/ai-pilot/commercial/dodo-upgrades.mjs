import { requireState as check } from "./periods.mjs";

const identifier = v => typeof v === "string" && /^[\w-]{1,128}$/.test(v);
const subPath = id => {
  check(identifier(id) && id.startsWith("sub_"), "upgrade_review");
  return "/subscriptions/" + id + "/change-plan";
};

function body(q) {
  check(identifier(q.request) && identifier(q.orderId) && identifier(q.product) && q.product.startsWith("pdt_") &&
    (q.credit + (q.promoAmount ?? 0) === 0 ? !q.discountCode : identifier(q.discountCode)), "upgrade_review");
  return {
    product_id: q.product, quantity: 1, effective_at: "immediately",
    proration_billing_mode: "full_immediately", on_payment_failure: "prevent_change",
    metadata: { order: q.orderId, upgrade: q.request }, discount_codes: q.discountCode ? [q.discountCode] : [],
  };
}

// Use a single-cycle deduction on a full new month. Native time-only
// proration cannot take already consumed AI into account.
export function dodoUpgradeApi(request, businessId) {
  return {
    async upgradeDiscount(q, customer) {
      if (!q.credit) return { discountId: null, discountCode: null };
      const unbound = q.initial === true && customer === undefined;
      const eligibility = unbound ? "any" : "specific";
      check((unbound || (identifier(customer) && customer.startsWith("cus_"))) && identifier(q.request) &&
        Number.isSafeInteger(q.credit) && q.credit > 0 && q.credit < q.list &&
        identifier(q.product) && q.product.startsWith("pdt_"), "upgrade_review");
      const expires = q.expiresAt + 300000;
      const d = await request("/discounts", {
        type: "flat", amount: q.credit, metadata: q.initial ? { order: q.request } : { upgrade: q.request },
        currency_options: [{ currency: "USD", is_default: true, max_amount_possible: q.credit }],
        usage_limit: 1, per_customer_usage_limit: 1, customer_eligibility: eligibility,
        subscription_cycles: 1, restricted_to: [q.product], preserve_on_plan_change: false,
        expires_at: new Date(expires).toISOString(),
      }, "credit-" + q.request);
      check(d.business_id === businessId && identifier(d.discount_id) && identifier(d.code) &&
        d.restricted_to?.length === 1 && d.restricted_to[0] === q.product && d.type === "flat" &&
        d.usage_limit === 1 && d.per_customer_usage_limit === 1 && d.subscription_cycles === 1 &&
        d.customer_eligibility === eligibility && !d.preserve_on_plan_change &&
        Date.parse(d.expires_at) === expires && d.currency_options?.length === 1 &&
        d.currency_options[0].currency === "USD" && d.currency_options[0].max_amount_possible === q.credit,
      "upgrade_review");
      if (!unbound) await request("/discounts/" + d.discount_id + "/customers", { customer_ids: [customer] }, "bind-" + q.request);
      return { discountId: d.discount_id, discountCode: d.code };
    },
    async previewUpgrade(id, q) {
      const data = await request(subPath(id) + "/preview", body(q));
      const next = data.new_plan;
      const summary = data.immediate_charge?.summary;
      const tax = summary?.tax ?? 0;
      // Dodo's forecast is tax-inclusive. The new_plan field is the first
      // discounted subtotal, while the actual renewed subscription is at list.
      const future = data.future_payments?.[0];
      const renewalTax = future?.tax ?? 0;
      const nextAt = Date.parse(next?.next_billing_date);
      const effective = Date.parse(data.immediate_charge?.effective_at);
      check(next?.subscription_id === id && next.customer?.customer_id === q.customer &&
        next.product_id === q.product && next.quantity === 1 && next.currency === "USD" &&
        next.tax_inclusive === false && next.payment_frequency_interval === "Month" && next.payment_frequency_count === 1 &&
        nextAt - effective >= 28 * 86400000 && nextAt - effective <= 31 * 86400000 &&
        summary?.currency === "USD" && !summary.customer_credits && Number.isSafeInteger(tax) && tax >= 0 &&
        summary.total_amount === q.amount + tax && data.future_payments?.length === 1 &&
        next.recurring_pre_tax_amount === q.amount && (next.discount_id ?? null) === q.discountId &&
        future.cycles == null && Number.isSafeInteger(renewalTax) && renewalTax >= 0 &&
        future.amount === q.list + renewalTax, "upgrade_review");
      return { tax, nextAt };
    },
    async upgrade(id, q) {
      await request(subPath(id), body(q), q.request);
    },
    async upgradePayment(id, key) {
      subPath(id);
      const payments = await request("/payments?subscription_id=" + id + "&page_size=25");
      const found = payments.items.filter(p => p.subscription_id === id && p.charge_type === "plan_change" &&
        p.metadata?.upgrade === key);
      if (!found.length) return;
      check(found.length === 1 && identifier(found[0].payment_id) && found[0].payment_id.startsWith("pay_"),
        "upgrade_review");
      return found[0].payment_id;
    },
  };
}
