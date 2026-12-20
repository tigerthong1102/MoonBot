import { commercialPlans } from "./catalog.mjs";
import { hostedBilling } from "./hosted-billing.mjs";
import { requireState as check } from "./periods.mjs";

function subscriptionTerms(p) {
  return p?.currency === "USD" && p.payment_frequency_interval === "Month" &&
    p.payment_frequency_count === 1 && p.subscription_period_count === 20 &&
    p.subscription_period_interval === "Year" && p.tax_inclusive === false && !p.trial_period_days &&
    !p.discount && !p.discount_bps && !p.on_demand;
}

export function dodoCatalog(config) {
  const products = config.dodo?.products;
  check(config.billingProvider === "dodo" && ["sandbox", "live"].includes(config.environment) && config.dodo?.businessId &&
    products && Object.keys(products).length === commercialPlans.length &&
    commercialPlans.every(({ id }) => /^pdt_[A-Za-z0-9_-]+$/.test(products[id])) &&
    new Set(Object.values(products)).size === commercialPlans.length, "dodo_config");
  return products;
}

export async function verifyDodoOffer(api, config, plan) {
  const id = plan.price ?? dodoCatalog(config)[plan.id];
  const product = await api.product(id);
  check(product.product_id === id && product.business_id === config.dodo.businessId &&
    product.is_recurring && product.pricing_mode == null && !product.is_archived && product.price?.type === "recurring_price" &&
    subscriptionTerms(product.price) && !product.price.purchasing_power_parity &&
    product.price.price === plan.amount && plan.version === "ai-v2", "price_review");
  return id;
}

function delivery(api, raw, headers) {
  const { type, data } = api.verify(raw, headers, Date.now());
  const id = headers["webhook-id"];
  const kind = type === "payment.succeeded" ? "payment" :
    type.startsWith("subscription.") ? "subscription" :
    type.startsWith("dispute.") || ["refund.succeeded", "refund.pending"].includes(type) ? "hold" : null;
  if (!kind) return;
  const resource = kind === "subscription" ? data.subscription_id : data.payment_id;
  check(typeof resource === "string" && (kind === "subscription" ? /^sub_[\w-]+$/ : /^pay_[\w-]+$/).test(resource),
    "invalid_dodo_webhook");
  return { id, kind, resource };
}

async function payment(api, id) {
  const p = await api.payment(id);
  const [period] = p.service_periods ?? [];
  const subscription = p.subscription_id;
  const tax = p.tax ?? 0;
  check(typeof subscription === "string" && p.status === "succeeded" && p.currency === "USD" && !p.is_update_payment_method &&
    ["new", "renewal"].includes(p.charge_type) && !p.includes_usage && !p.is_multi_subscription &&
    !p.product_cart?.length && Number(period?.proration_factor) === 1 && p.refunds?.length === 0 && p.disputes?.length === 0 &&
    p.subscription_ids?.length === 1 && p.subscription_ids[0] === subscription &&
    p.service_periods?.length === 1 && period.subscription_id === subscription &&
    p.customer?.customer_id && Number.isSafeInteger(p.total_amount) && Number.isSafeInteger(tax) && tax >= 0,
  "payment_review");
  return {
    subscription, customer: p.customer.customer_id, session: p.checkout_session_id, order: p.metadata?.order,
    amount: p.total_amount - tax, tax, start: Date.parse(period.starts_at), end: Date.parse(period.ends_at),
    renewal: p.charge_type === "renewal",
  };
}

async function subscription(api, id) {
  const sub = await api.subscription(id);
  const active = sub.status === "active";
  const terminated = ["cancelled", "expired"].includes(sub.status);
  check(sub.customer?.customer_id && (!active || (subscriptionTerms(sub) && sub.quantity === 1 &&
    !sub.addons?.length && !sub.meters?.length && !sub.discount_id)), "subscription_changed");
  return {
    id, customer: sub.customer.customer_id, product: sub.product_id, amount: sub.recurring_pre_tax_amount,
    state: active ? "active" : terminated ? "canceled" : "paused",
    previousAt: Date.parse(sub.previous_billing_date) || null,
    renews: active && !sub.cancel_at_next_billing_date, nextAt: Date.parse(sub.next_billing_date) || null,
  };
}

export function dodoBilling(s, config, api) {
  check(s.environment === config.environment && (api.environment ?? "sandbox") === s.environment, "wrong_environment");
  dodoCatalog(config);
  const billing = hostedBilling(s, {
    provider: "dodo", merchant: config.dodo.businessId,
    offer: (plan) => verifyDodoOffer(api, config, plan),
    start: ({ order, email, product, customerId }) => api.checkout({
      productId: product, metadata: { order }, email, customerId, idempotencyKey: order,
      returnUrl: config.origin + "/?checkout=returned",
    }),
    async session(id) {
      const status = await api.checkoutStatus(id);
      return {
        paid: status.payment_status === "succeeded" ? status.payment_id : null,
        processing: Boolean(status.payment_id) && !["failed", "cancelled"].includes(status.payment_status),
        expired: Date.now() >= Date.parse(status.created_at) + 25 * 3600000,
      };
    },
    delivery: (raw, headers) => delivery(api, raw, headers),
    payment: (id) => payment(api, id),
    subscription: (id) => subscription(api, id),
  });
  async function reprice(actor, expected, rate, authorize) {
    const base = s.catalog.read().plans.find(p => p.id === rate?.plan);
    check(base && typeof rate?.price === "string" &&
      !Object.values(config.dodo.products).includes(rate.price) &&
      !s.get("SELECT 1 FROM hosted_orders WHERE product=?", rate.price), "price_reused");
    await verifyDodoOffer(api, config, { ...base, price: rate.price, amount: rate.amount });
    await authorize();
    return s.catalog.recordRate(actor, expected, rate, "dodo");
  }
  return { ...billing, reprice };
}
