import { managedPolicyUrl } from "./managed-terms.mjs";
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

export async function verifyDodoOffer(api, config, plan, hostedTerms = false) {
  const id = plan.price ?? dodoCatalog(config)[plan.id];
  const product = await api.product(id);
  check(product.product_id === id && product.business_id === config.dodo.businessId &&
    (product.metadata?.plan === undefined || product.metadata.plan === plan.id) &&
    product.is_recurring && product.pricing_mode == null && !product.is_archived && product.price?.type === "recurring_price" &&
    subscriptionTerms(product.price) && !product.price.purchasing_power_parity &&
    product.price.price === plan.amount && plan.version === "ai-v2", "price_review");
  if (hostedTerms) {
    check(product.brand_id === config.dodo.businessId, "price_review");
    const brand = await api.brandPolicies(product.brand_id);
    check(brand.brand_id === product.brand_id && managedPolicyUrl(brand.policies?.terms_of_service) &&
      ["https://startupbot.ai/en/privacy/", "https://startupbot.ai/en/privacy"].includes(brand.policies?.privacy_policy),
      "model_terms_required");
  }
  return id;
}

export function dodoHoldEvent(type) {
  return typeof type === "string" && (type.startsWith("dispute.") || ["refund.succeeded", "refund.pending"].includes(type));
}

function delivery(api, raw, headers) {
  const { type, data } = api.verify(raw, headers, Date.now());
  const id = headers instanceof Headers ? headers.get("webhook-id") : headers?.["webhook-id"];
  const kind = type === "payment.succeeded" ? "payment" :
    type.startsWith("subscription.") ? "subscription" :
    dodoHoldEvent(type) ? "hold" : null;
  if (!kind) return;
  const resource = kind === "subscription" ? data.subscription_id : data.payment_id;
  check(typeof resource === "string" && (kind === "subscription" ? /^sub_[\w-]+$/ : /^pay_[\w-]+$/).test(resource),
    "invalid_dodo_webhook");
  if (kind === "payment") {
    // Correlation hints only. The ledger still verifies the full receipt,
    // subscription and owner from the provider before granting anything.
    const order = data.metadata?.order;
    const session = data.checkout_session_id;
    return { id, kind, resource,
      ...(typeof order === "string" && order ? {order} : {}),
      ...(typeof session === "string" && session ? {session} : {}) };
  }
  return { id, kind, resource };
}

async function payment(api, id, {verifyPass, retainHeldPeriod = false} = {}) {
  const p = await api.payment(id);
  if (verifyPass && p.payment_id === id && p.business_id === api.businessId &&
      p.subscription_id == null && await verifyPass(p))
    return { oneTime: true, id, order: p.metadata.order, session: p.checkout_session_id };
  const [period] = p.service_periods ?? [];
  const subscription = p.subscription_id;
  const tax = p.tax ?? 0;
  const fraction = period?.proration_factor;
  // Dodo can show an adjustment on the payment before either webhook arrives.
  const identified = value => typeof value === "string" && /^[\w-]{1,255}$/.test(value);
  const heldPeriod = retainHeldPeriod && Array.isArray(p.refunds) && Array.isArray(p.disputes) &&
    (p.charge_type !== "plan_change" || p.metadata?.upgrade == null || identified(p.metadata.upgrade)) &&
    (p.charge_type === "renewal" ? !!(p.refund_status || p.refunds.length || p.disputes.length) :
      p.refunds.some(row => identified(row?.refund_id)) || p.disputes.some(row => identified(row?.dispute_id)));
  check(p.payment_id === id && p.business_id === api.businessId &&
    typeof subscription === "string" && p.status === "succeeded" && p.currency === "USD" && !p.is_update_payment_method &&
    ["new", "renewal", "plan_change"].includes(p.charge_type) && !p.includes_usage && !p.is_multi_subscription &&
    !p.product_cart?.length && (fraction === 1 || (typeof fraction === "string" && /^1(?:\.0+)?$/.test(fraction))) &&
    (heldPeriod || (!p.refund_status && p.refunds?.length === 0 && p.disputes?.length === 0)) &&
    p.subscription_ids?.length === 1 && p.subscription_ids[0] === subscription &&
    p.service_periods?.length === 1 && period.subscription_id === subscription &&
    p.customer?.customer_id && Number.isSafeInteger(p.total_amount) && Number.isSafeInteger(tax) && tax >= 0,
  "payment_review");
  return {
    id: p.payment_id, currency: p.currency, subscription, customer: p.customer.customer_id,
    session: p.checkout_session_id, order: p.metadata?.order,
    ...(p.charge_type === "new" && p.terms_accepted === true && {
      consent: { at: p.terms_accepted_at, policies: p.accepted_policies },
    }),
    amount: p.total_amount - tax, tax, start: Date.parse(period.starts_at), end: Date.parse(period.ends_at),
    ...(p.charge_type === "plan_change" && p.metadata?.upgrade ? { upgrade: p.metadata.upgrade } : {}),
    ...(p.charge_type === "plan_change" || p.discount_id || p.discounts?.length ? {
      discountId: p.discount_id ?? p.discounts?.[0]?.discount_id ?? null,
      discounts: p.discounts?.map(d => d.discount_id) ?? [],
    } : {}),
    ...(heldPeriod && { heldPeriod: true }),
    renewal: p.charge_type !== "new", planChange: p.charge_type === "plan_change",
  };
}

async function subscription(api, id) {
  const sub = await api.subscription(id);
  const active = sub.status === "active";
  const terminated = ["cancelled", "expired"].includes(sub.status);
  check(sub.subscription_id === id && sub.customer?.customer_id && (!active || (subscriptionTerms(sub) &&
    sub.quantity === 1 && typeof sub.cancel_at_next_billing_date === "boolean" &&
    !sub.addons?.length && !sub.meters?.length && !sub.discount_id && !sub.discounts?.length)), "subscription_changed");
  const change = sub.scheduled_change;
  if (active && change != null) {
    check(typeof change.id === "string" && change.id && change.quantity === 1 &&
      change.tax_inclusive === false && change.payment_frequency_count === 1 &&
      change.payment_frequency_interval === "Month" && Array.isArray(change.addons) && !change.addons.length &&
      Date.parse(change.effective_at) === Date.parse(sub.next_billing_date), "subscription_changed");
  }
  return {
    id, order: sub.metadata?.order, customer: sub.customer.customer_id, product: sub.product_id,
    amount: sub.recurring_pre_tax_amount,
    scheduled: active && change ? {
      id: change.id, product: change.product_id, amount: change.recurring_pre_tax_amount,
    } : null,
    state: active ? "active" : terminated ? "canceled" : "paused",
    previousAt: Date.parse(sub.previous_billing_date) || null,
    renews: active && !sub.cancel_at_next_billing_date, nextAt: Date.parse(sub.next_billing_date) || null,
  };
}

export function dodoReceipts(config, api) {
  check(["sandbox", "live"].includes(config.environment) && api.environment === config.environment, "wrong_environment");
  check(config.billingProvider === "dodo" && api.businessId && api.businessId === config.dodo?.businessId, "wrong_merchant");
  return {
    provider: "dodo", merchant: api.businessId, environment: api.environment,
    delivery: (raw, headers) => delivery(api, raw, headers),
    payment: (id) => payment(api, id),
    subscription: (id) => subscription(api, id),
  };
}

// Called inside a ledger transaction, only for the exact merchant and
// payment returned by the provider. A late GET can race a completed grant.
export function recordDodoAdjustment(s, merchant, id) {
  s.run("INSERT OR IGNORE INTO dodo_adjustments_seen VALUES(?,?)", merchant, id);
  const payment = "dodo:" + id;
  if (s.get("SELECT 1 FROM grants WHERE payment=?", payment) &&
      s.run("INSERT OR IGNORE INTO ai_adjustment_holds(payment,event) VALUES(?,?)", payment, "readback:" + payment).changes)
    s.freezeInTransaction(payment, "provider_adjustment");
}

export function dodoBilling(s, config, api) {
  check(s.environment === config.environment, "wrong_environment");
  dodoCatalog(config);
  // A status read may precede settlement, or the provider may later serve
  // an older receipt. Evidence alone never binds an upgrade or freezes a
  // grant. Promote it to a hold only after validating the exact transaction.
  s.db.exec("CREATE TABLE IF NOT EXISTS dodo_adjustments_seen(merchant TEXT, payment TEXT, PRIMARY KEY(merchant,payment))");
  const receipt = async id => {
    const p = await api.payment(id);
    // A contradictory status (even "requires_payment_method") must not
    // erase adjustment evidence. This cannot prove a successful payment.
    if (p.payment_id === id && p.business_id === api.businessId &&
        (p.refund_status || p.refunds?.length || p.disputes?.length))
      s.ledger.tx(() => recordDodoAdjustment(s, api.businessId, id));
    return p;
  };
  const billing = hostedBilling(s, {
    ...dodoReceipts(config, api),
    adjustmentSeen: id => !!s.get("SELECT 1 FROM dodo_adjustments_seen WHERE merchant=? AND payment=?", api.businessId, id),
    payment: id => payment({businessId: api.businessId, payment: receipt}, id,
      {verifyPass: s.verifyLegacyPass, retainHeldPeriod: true}),
    canSchedule: plan => plan.version === "ai-v2" && (!!plan.price ||
      commercialPlans.some(p => p.id === plan.id && p.amount === plan.amount)),
    offer: (plan, owner) => verifyDodoOffer(api, config, plan, s.hostedTermsRequired?.(owner)),
    start: ({ order, email, product, customerId, discountCode }) => api.checkout({
      productId: product, metadata: { order }, email, customerId, idempotencyKey: order, discountCode,
      returnUrl: config.origin + "/?checkout=returned",
    }),
    async session(id, expireOrder) {
      const status = await api.checkoutStatus(id, expireOrder ? {expireOrder} : undefined);
      return {
        paid: status.payment_status === "succeeded" ? status.payment_id : null,
        processing: !["failed", "cancelled"].includes(status.payment_status) ? status.payment_id : null,
        terminal: ["failed", "cancelled"].includes(status.payment_status) ? status.payment_id : null,
        expiresAt: status.expires_at ? Date.parse(status.expires_at) : null,
        expired: Date.now() >= Date.parse(status.created_at) + 25 * 3600000,
      };
    },
    discount: (q, customer) => api.upgradeDiscount(q, customer),
    previewUpgrade: (id, q) => api.previewUpgrade(id, q),
    upgrade: (id, q) => api.upgrade(id, q),
    upgradePayments: (id, key, observe) => api.upgradePayments(id, key, (payment, state, adjustment) => {
      if (adjustment) s.ledger.tx(() => recordDodoAdjustment(s, api.businessId, payment));
      observe?.(payment, state, adjustment);
    }),
    async upgradeStatus(id, q, customer, subscription, observe) {
      const p = await receipt(id);
      // A lost link is looked up only via upgradePayments, which matches
      // subscription, charge type and upgrade request before returning IDs.
      // The individual receipt may lag that list. Protect this buyer's
      // pending payment without binding it or relaxing settlement below.
      if ((q.linkPayment === id || q.linkPayment === "") && p.payment_id === id &&
        p.business_id === api.businessId && typeof p.status === "string") observe(p.status);
      check(p.payment_id === id && p.business_id === api.businessId &&
        p.subscription_id === subscription && p.customer?.customer_id === customer &&
        p.charge_type === "plan_change" && p.metadata?.upgrade === q.request && p.metadata?.order === q.orderId &&
        p.currency === "USD" && p.total_amount === q.amount + q.tax && (p.tax ?? 0) === q.tax &&
        (p.discount_id ?? p.discounts?.[0]?.discount_id ?? null) === q.discountId &&
        !p.is_multi_subscription && p.subscription_ids?.length === 1 && p.subscription_ids[0] === subscription &&
        (!p.discounts || (Array.isArray(p.discounts) && p.discounts.length <= 1 &&
          p.discounts.every(d => d.discount_id === q.discountId))) && typeof p.status === "string", "upgrade_review");
      return p.status;
    },
    schedule: (id, product, key) => api.schedulePlan(id, product, key),
    keep: (id, key) => api.keepPlan(id, key),
    cancelAtPeriodEnd: (id, key) => api.cancelAtPeriodEnd(id, key),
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
  async function invoice(owner, paymentRef) {
    const row = s.get(
      "SELECT g.orderId,k.subscription,c.customer FROM grants g JOIN ai_contracts k ON k.orderId=g.orderId AND k.owner=g.owner " +
      "JOIN ai_customers c ON c.owner=g.owner WHERE g.owner=? AND g.payment=?", owner, paymentRef,
    );
    check(row && paymentRef.startsWith("dodo:pay_"), "invoice_unavailable");
    const id = paymentRef.slice(5);
    const p = await api.payment(id);
    check(p.payment_id === id && p.business_id === api.businessId && p.status === "succeeded" &&
      p.currency === "USD" && (p.metadata?.order === row.orderId ||
        (p.metadata?.order == null && ["renewal", "plan_change"].includes(p.charge_type))) &&
      "dodo:" + p.subscription_id === row.subscription &&
      "dodo:" + p.customer?.customer_id === row.customer, "invoice_unavailable");
    return api.invoice(id);
  }
  return { ...billing, reprice, invoice };
}
