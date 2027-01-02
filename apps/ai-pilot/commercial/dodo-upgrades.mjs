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
      const data = body(q);
      if (!q.paymentLink) {
        await request(subPath(id), data, q.request);
        return;
      }
      // The customer pays in Dodo. Never retry using the stored card.
      const reply = await request(subPath(id), {
        ...data, collect_via_payment_link: true, return_url: "https://app.startupbot.ai/billing/return",
      }, q.request);
      const url = reply.payment_link;
      const expires = Date.parse(reply.expires_on);
      // Preserve the provider's payment identity independently of the redirect.
      check(identifier(reply.payment_id) && reply.payment_id.startsWith("pay_"), "upgrade_review");
      const valid = typeof url === "string" && url.startsWith("https://checkout.dodopayments.com/") &&
        !/[\\\s]/.test(url) && url.length <= 4096 && Number.isFinite(expires) && expires > Date.now();
      return { url: valid ? url : null, expires: Number.isFinite(expires) ? expires : null, paymentId: reply.payment_id };
    },
    async upgradePayments(id, key, observe) {
      subPath(id);
      const found = [], seen = new Set();
      // The first page is numbered zero. Fail closed on a repeated or
      // incomplete result rather than treating a truncated list as final.
      for (let page = 0; ; page++) {
        check(page < 16, "upgrade_review");
        const query = "/payments?subscription_id=" + id + "&page_size=25";
        const { items } = await request(query + (page ? "&page_number=" + page : ""));
        check(Array.isArray(items) && items.length <= 25, "upgrade_review");
        for (const p of items) {
          check(identifier(p?.payment_id) && !seen.has(p.payment_id), "upgrade_review");
          seen.add(p.payment_id);
          if (p.subscription_id === id && p.charge_type === "plan_change" && p.metadata?.upgrade === key) {
            check(p.payment_id.startsWith("pay_") && (p.business_id == null || p.business_id === businessId),
              "upgrade_review");
            // Record before looking up the next page. A later failure must
            // not turn a known charge into an empty list on the next read.
            observe?.(p.payment_id, p.status, !!(p.refund_status || p.refunds?.length || p.disputes?.length));
            found.push(p);
          }
        }
        if (items.length < 25) break;
      }
      // List statuses can lag the receipt. Return identities for individual
      // verification and compare the same set again before releasing a hold.
      const ids = found.map(p => p.payment_id).sort();
      check(new Set(ids).size === ids.length && ids.every(x => identifier(x) && x.startsWith("pay_")),
        "upgrade_review");
      return ids;
    },
  };
}
