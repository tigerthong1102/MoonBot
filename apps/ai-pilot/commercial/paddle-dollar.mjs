import { acceptanceMapping } from "./paddle-live.mjs";
import { requireState as check } from "./periods.mjs";

export function dollarOrder(config) {
  const { transaction, customer } = config.acceptance ?? {};
  acceptanceMapping(config);
  check(typeof config.notification === "string" && /^ntfset_[a-z0-9]{26}$/.test(config.notification), "dollar_order");
  check(
    typeof transaction === "string" && /^txn_[a-z0-9]{26}$/.test(transaction) &&
    typeof customer === "string" && /^ctm_[a-z0-9]{26}$/.test(customer),
    "dollar_order",
  );
  return config.acceptance;
}

function sameOrder(config, data) {
  const { transaction, customer } = dollarOrder(config);
  check(data?.id === transaction && data.customer_id === customer, "dollar_order");
}

export function received(config, event) {
  sameOrder(config, event?.data);
  if (["transaction.updated", "transaction.payment_failed", "transaction.past_due"].includes(event.event_type))
    return null;
  return delivery(config, event);
}

function delivery(config, event) {
  sameOrder(config, event?.data);
  check(
    event.event_type === "transaction.completed" && event.data.status === "completed" &&
    typeof event.notification_id === "string" && /^ntf_[a-z0-9]{26}$/.test(event.notification_id) &&
    typeof event.event_id === "string" && /^evt_[a-z0-9]{26}$/.test(event.event_id),
    "dollar_event",
  );
  return { notification: event.notification_id, event: event.event_id };
}

function amount(totals) {
  check(
    totals?.total === "100" && totals.discount === "0" &&
    typeof totals.subtotal === "string" && /^[1-9]\d{0,2}$/.test(totals.subtotal) &&
    typeof totals.tax === "string" && /^(0|[1-9]\d?)$/.test(totals.tax) &&
    Number(totals.subtotal) + Number(totals.tax) === 100,
    "dollar_amount",
  );
}

async function readOrder(api, config, status) {
  const { price, product, transaction } = dollarOrder(config);
  const row = await api("/transactions/" + transaction + "?include=adjustments");
  sameOrder(config, row);
  check(
    row.status === status && row.collection_mode === "automatic" &&
    row.subscription_id === null && row.billing_period === null && row.discount_id === null &&
    row.currency_code === "USD" &&
    (row.adjustments === undefined || (Array.isArray(row.adjustments) && !row.adjustments.length)),
    "dollar_state",
  );
  const item = row.items?.[0], line = row.details?.line_items?.[0];
  check(
    Array.isArray(row.items) && row.items.length === 1 && item?.quantity === 1 &&
    item.price?.id === price && item.price.product_id === product &&
    item.price.billing_cycle === null && item.price.trial_period === null &&
    item.price.tax_mode === "internal" && item.price.unit_price?.amount === "100" &&
    item.price.unit_price.currency_code === "USD" &&
    Array.isArray(row.details?.line_items) && row.details.line_items.length === 1 &&
    line?.quantity === 1 && line.price_id === price && line.product?.id === product,
    "dollar_item",
  );
  const totals = row.details.totals;
  amount(totals);
  amount(line.totals);
  check(
    totals.currency_code === "USD" && totals.grand_total === "100" && totals.credit === "0" &&
    totals.credit_to_balance === "0" && totals.tax === line.totals.tax && Array.isArray(row.payments),
    "dollar_amount",
  );
  return row;
}

export async function checkUnpaid(api, config) {
  const row = await readOrder(api, config, "ready");
  check(
    row.details.totals.balance === "100" && !row.payments.length &&
    row.checkout?.url === config.origin + "/checkout?_ptxn=" + row.id,
    "dollar_checkout",
  );
}

async function readDelivery(api, config, receipt) {
  check(
    typeof receipt?.notification === "string" && /^ntf_[a-z0-9]{26}$/.test(receipt.notification) &&
    typeof receipt.event === "string" && /^evt_[a-z0-9]{26}$/.test(receipt.event),
    "dollar_event",
  );
  const notice = await api("/notifications/" + receipt.notification);
  check(
    notice?.id === receipt.notification && notice.notification_setting_id === config.notification &&
    notice.type === "transaction.completed" && ["event", "replay"].includes(notice.origin) &&
    ["delivered", "failed", "needs_retry", "not_attempted"].includes(notice.status),
    "dollar_delivery",
  );
  const ids = delivery(config, notice.payload);
  check(ids.notification === receipt.notification && ids.event === receipt.event, "dollar_event");
  return notice;
}

export async function reconcileDollar(api, config, receipt, replays = []) {
  const { transaction } = dollarOrder(config);
  let notice = await readDelivery(api, config, receipt);
  if (notice.status === "failed") {
    for (const replay of replays) {
      check(replay.event === receipt.event && replay.notification !== receipt.notification, "dollar_event");
      const candidate = await readDelivery(api, config, replay);
      check(candidate.origin === "replay", "dollar_delivery");
      if (candidate.status === "delivered") {
        notice = candidate;
        break;
      }
    }
  }
  check(notice.status === "delivered" && Number.isFinite(Date.parse(notice.delivered_at)), "dollar_delivery");
  const row = await readOrder(api, config, "completed");
  const adjusted = row.details.adjusted_totals;
  const captures = row.payments.filter((p) => p?.status === "captured");
  check(
    row.details.totals.balance === "0" && adjusted?.currency_code === "USD" &&
    adjusted.grand_total === "100" && adjusted.total === "100" &&
    captures.length === 1 && captures[0].amount === "100" && Number.isFinite(Date.parse(captures[0].captured_at)) &&
    row.payments.every((p) => p?.status === "captured" || p?.status === "error"),
    "dollar_capture",
  );
  check(typeof row.invoice_number === "string" && row.invoice_number.trim(), "dollar_invoice");
  const invoice = await api("/transactions/" + transaction + "/invoice");
  check(typeof invoice?.url === "string" && URL.canParse(invoice.url) && new URL(invoice.url).protocol === "https:", "dollar_invoice");
  return {
    currency: "USD", capturedCents: 100, taxCents: Number(row.details.totals.tax),
    recurring: false, invoiceLinkAvailable: true, notificationDelivered: true, notificationOrigin: notice.origin,
    entitlementGranted: false, commercialGo: false,
  };
}
