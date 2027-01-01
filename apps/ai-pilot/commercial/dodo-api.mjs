import { createHmac, timingSafeEqual } from "node:crypto";
import { dodoUpgradeApi } from "./dodo-upgrades.mjs";
import { Fault } from "../ledger.mjs";

export function dodoRetryAt(response, now = Date.now()) {
  if (response.status !== 429) return 0;
  const value = response.headers.get("retry-after")?.trim() ?? "";
  const until = /^\d+$/.test(value) ? now + Number(value) * 1000 :
    /^[a-z]{3}, .+ GMT$/i.test(value) ? Date.parse(value) : NaN;
  return Number.isSafeInteger(until) && until > now && until - now < 1e12 ? until : now + 60000;
}

export function dodoRateLimit(retryAt, message = "dodo_unavailable") {
  return Object.assign(new Fault(429, message), { retryAt });
}

const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const matches = (v, pattern) => typeof v === "string" && pattern.test(v);
const identifier = (v) => matches(v, /^[A-Za-z0-9_-]{1,128}$/);
const productIdPattern = /^pdt_[A-Za-z0-9_-]{1,124}$/;
const subscriptionIdPattern = /^sub_[A-Za-z0-9_-]{1,124}$/;
const sessionIdPattern = /^cks_[A-Za-z0-9_-]{1,124}$/;
const paymentIdPattern = /^pay_[A-Za-z0-9_-]{1,124}$/;
const paymentStatuses = new Set([
  "succeeded", "failed", "cancelled", "processing", "requires_customer_action",
  "requires_merchant_action", "requires_payment_method", "requires_confirmation",
  "requires_capture", "partially_captured", "partially_captured_and_capturable",
]);

function timestamp(value) {
  if (!matches(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/) ||
      !Number.isFinite(Date.parse(value))) return false;
  const day = value.slice(0, 10);
  return new Date(day).toISOString().startsWith(day);
}

function input(ok) {
  if (!ok) throw new Fault(400, "invalid_dodo_request");
}

function returnAddress(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.hash;
}

function validMetadata(data) {
  if (!record(data)) return false;
  const entries = Object.entries(data);
  return entries.length > 0 && entries.length <= 50 && entries.every(([key, value]) =>
    key.length > 0 && key.length <= 40 &&
    ((typeof value === "string" && value.length <= 500) || Number.isFinite(value) || typeof value === "boolean"),
  );
}

function signingKey(secret) {
  const encoded = typeof secret === "string" ? secret.replace(/^whsec_/, "") : "";
  const key = Buffer.from(encoded, "base64");
  const canonical = key.toString("base64");
  if (!key.length || (encoded !== canonical && encoded !== canonical.replace(/=+$/, "")))
    throw new Fault(503, "dodo_config");
  return key;
}

// Standard Webhooks signs the original bytes. A retry gets a fresh delivery timestamp,
// even when the business event occurred hours earlier. https://docs.dodopayments.com/developer-resources/webhooks
function verifyDelivery(key, rawBody, headers, nowMs) {
  const header = (name) => headers instanceof Headers ? headers.get(name) : headers?.[name];
  const id = header("webhook-id");
  const time = header("webhook-timestamp");
  const signatures = header("webhook-signature");
  if (
    !identifier(id) || !matches(time, /^[1-9][0-9]{0,11}$/) || typeof signatures !== "string" ||
    !Number.isSafeInteger(nowMs) || Math.abs(Math.floor(nowMs / 1000) - Number(time)) > 300 ||
    (typeof rawBody !== "string" && !Buffer.isBuffer(rawBody))
  ) throw new Fault(401, "invalid_signature");

  const mac = createHmac("sha256", key).update(id + "." + time + ".").update(rawBody).digest("base64");
  const expected = Buffer.from("v1," + mac);
  const valid = signatures.split(" ").some((part) =>
    Buffer.byteLength(part) === expected.length && timingSafeEqual(expected, Buffer.from(part)),
  );
  if (!valid) throw new Fault(401, "invalid_signature");
}

export function createDodoApi({ environment = "sandbox", apiKey, webhookSecret, businessId, fetchImpl = fetch } = {}) {
  const live = environment === "live";
  // Legacy keys lack mode provenance and may only reach the test host.
  if ((!live && environment !== "sandbox") || !matches(apiKey, /^[!-~]+$/) || !identifier(businessId) ||
      (live ? !/^dodo_live_.+$/.test(apiKey) : /^dodo_live_/i.test(apiKey)))
    throw new Fault(503, "dodo_config");
  const base = live ? "https://live.dodopayments.com" : "https://test.dodopayments.com";
  const hosted = live ? "https://checkout.dodopayments.com/session/" : "https://test.checkout.dodopayments.com/session/";
  const key = signingKey(webhookSecret);

  async function request(path, body, idempotencyKey, method = body ? "POST" : "GET") {
    let data;
    try {
      const headers = { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" };
      if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
      const response = await fetchImpl(base + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(12000),
        redirect: "error",
      });
      if (response.status === 429) {
        const retryAt = dodoRetryAt(response);
        await response.body?.cancel().catch(() => {});
        throw dodoRateLimit(retryAt);
      }
      // Dodo may return 409 while a keyed POST or PATCH is still running or its outcome is unknown.
      if (idempotencyKey && (path.startsWith("/subscriptions/") ||
          (method === "POST" && path.startsWith("/checkouts/") && path.endsWith("/expire"))) &&
          ([400, 401, 403, 404, 422].includes(response.status) || (method === "DELETE" && response.status === 409)))
        throw new Fault(409, "change_rejected");
      if (!response.ok) throw new Error();
      if (response.status === 204 && (method === "DELETE" || path.endsWith("/customers"))) return;
      data = await response.json();
    } catch (error) {
      if (error instanceof Fault && (error.message === "change_rejected" || error.status === 429)) throw error;
      throw new Fault(503, "dodo_unavailable");
    }
    if (!record(data)) throw new Fault(503, "dodo_response");
    return data;
  }

  async function retrieve(kind, id, pattern) {
    input(matches(id, pattern));
    const result = await request("/" + kind + "s/" + id);
    // Dodo's subscription resource omits business_id. Payments and products require it.
    if (result[kind + "_id"] !== id ||
        ((kind !== "subscription" || "business_id" in result) && result.business_id !== businessId))
      throw new Fault(503, "dodo_response");
    return result;
  }

  async function webhook(id) {
    input(identifier(id));
    const details = await request("/webhooks/" + id);
    if (details.id !== id || ("business_id" in details && details.business_id !== businessId))
      throw new Fault(503, "dodo_response");
    return details;
  }

  return Object.freeze({
    environment,
    businessId,
    webhook,
    ...dodoUpgradeApi(request, businessId),
    async verifyWebhook({ id, url, events } = {}) {
      input(returnAddress(url) && Array.isArray(events) && events.length > 0);
      const required = [...events];
      input(required.every((type) => matches(type, /^[a-z_]+\.[a-z_]+$/)));
      const details = await webhook(id);
      if (details.url !== url || (details.disabled != null && details.disabled !== false) ||
          !Array.isArray(details.filter_types) || !required.every((type) => details.filter_types.includes(type)))
        throw new Fault(503, "dodo_webhook_config");
      const remote = signingKey((await request("/webhooks/" + id + "/secret")).secret);
      if (key.length !== remote.length || !timingSafeEqual(key, remote))
        throw new Fault(503, "dodo_webhook_config");
      return true;
    },
    async checkout({ productId, metadata, email, customerId, returnUrl, idempotencyKey, discountCode } = {}) {
      input(matches(productId, productIdPattern) && validMetadata(metadata) &&
        (customerId === undefined ? matches(email, /^[^\s@]+@[^\s@]+$/) : matches(customerId, /^cus_[A-Za-z0-9_-]{1,124}$/)) &&
        (discountCode === undefined || matches(discountCode, /^[A-Za-z0-9_-]{1,128}$/)) &&
        returnAddress(returnUrl) &&
        (idempotencyKey === undefined || matches(idempotencyKey, /^[!-~]{1,255}$/)));
      // Hosted sessions use Dodo's 24h default. confirm:true would shorten validity to 15 minutes.
      const { session_id: id, checkout_url: url } = await request("/checkouts", {
        product_cart: [{ product_id: productId, quantity: 1 }],
        customer: customerId === undefined ? { email } : { customer_id: customerId },
        metadata,
        billing_currency: "USD",
        // Keep the complete native address on single-page checkout. Dodo owns
        // invoice identity and validation. A PO is only an order reference.
        minimal_address: false,
        custom_fields: [{
          key: "purchase_reference", field_type: "text", required: false,
          label: "PO number or cost center", placeholder: "Optional order reference",
        }],
        ...(discountCode ? { discount_codes: [discountCode] } : {}),
        customization: {
          show_order_details: true,
          theme: "light",
          theme_config: {
            radius: "12px",
            light: {
              bg_primary: "#ffffff", bg_secondary: "#f9f9f9", border_primary: "#e5e5e5",
              button_primary: "#0d0d0d", button_primary_hover: "#292929", button_text_primary: "#ffffff",
              input_focus_border: "#0d0d0d", text_primary: "#0d0d0d",
            },
          },
        },
        feature_flags: {
          single_page: true,
          allow_customer_editing_name: true,
          allow_customer_editing_street: true,
          allow_customer_editing_city: true,
          allow_customer_editing_state: true,
          allow_customer_editing_country: true,
          allow_customer_editing_zipcode: true,
          allow_customer_editing_tax_id: true,
          allow_customer_editing_business_name: true,
          allow_currency_selection: false,
          allow_customer_editing_email: false,
          allow_tax_id: true,
          require_tax_id: false,
          allow_discount_code: false,
          allow_editing_addons: false,
        },
        return_url: returnUrl,
      }, idempotencyKey);
      if (!matches(id, sessionIdPattern) || url !== hosted + id)
        throw new Fault(503, "dodo_response");
      return { url, id };
    },
    async checkoutStatus(id, { expireOrder } = {}) {
      input(matches(id, sessionIdPattern));
      const info = expireOrder
        ? await request("/checkouts/" + id + "/expire", undefined, expireOrder, "POST")
        : await request("/checkouts/" + id);
      const { created_at, payment_id = null, payment_status = null } = info;
      if (info.id !== id || !timestamp(created_at) ||
          (payment_id === null ? payment_status !== null :
            !matches(payment_id, paymentIdPattern) || !paymentStatuses.has(payment_status)))
        throw new Fault(503, "dodo_response");
      if (info.expires_at != null && (!timestamp(info.expires_at) || Date.parse(info.expires_at) <= Date.parse(created_at)))
        throw new Fault(503, "dodo_response");
      return { id, created_at, payment_id, payment_status, ...(info.expires_at != null && { expires_at: info.expires_at }) };
    },
    product: (id) => retrieve("product", id, productIdPattern),
    brandPolicies(id) {
      input(identifier(id) && id === businessId);
      return request("/brands/" + id + "/policies");
    },
    payment: (id) => retrieve("payment", id, paymentIdPattern),
    async invoice(id) {
      input(matches(id, paymentIdPattern));
      const limit = 4 * 1024 * 1024;
      let reader;
      try {
        const options = {
          method: "GET", redirect: "error", signal: AbortSignal.timeout(12000),
          headers: { Authorization: "Bearer " + apiKey, Accept: "application/pdf" },
        };
        const download = () => fetchImpl(base + "/invoices/payments/" + id, options);
        let response = await download();
        if ([502, 503, 504].includes(response.status) && !response.headers.has("retry-after")) {
          await response.body?.cancel().catch(() => {});
          response = await download();
        }
        if (response.status === 429) {
          const retryAt = dodoRetryAt(response);
          await response.body?.cancel().catch(() => {});
          throw dodoRateLimit(retryAt, "invoice_unavailable");
        }
        reader = response.body.getReader();
        if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0].trim() !== "application/pdf" ||
            Number(response.headers.get("content-length")) > limit) throw new Error();
        const chunks = [];
        let size = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > limit) throw new Error();
          chunks.push(value);
        }
        const pdf = Buffer.concat(chunks, size);
        if (pdf.toString("latin1", 0, 5) !== "%PDF-" ||
            !pdf.toString("latin1", Math.max(0, size - 1024)).trimEnd().endsWith("%%EOF")) throw new Error();
        return pdf;
      } catch (error) {
        await reader?.cancel().catch(() => {});
        if (error instanceof Fault && error.status === 429) throw error;
        throw new Fault(503, "invoice_unavailable");
      }
    },
    subscription: (id) => retrieve("subscription", id, subscriptionIdPattern),
    async schedulePlan(id, product, key) {
      input(matches(id, subscriptionIdPattern) && matches(product, productIdPattern) && identifier(key));
      // Dodo requires full_immediately with next_billing_date. The latter defers both the switch and charge.
      const result = await request("/subscriptions/" + id + "/change-plan", {
        product_id: product, quantity: 1, effective_at: "next_billing_date",
        proration_billing_mode: "full_immediately", on_payment_failure: "prevent_change",
      }, key);
      if (result.payment_id || result.invoice_id || result.payment_link || result.refund_id || result.client_secret)
        throw new Fault(409, "payment_review");
    },
    async keepPlan(id, key) {
      input(matches(id, subscriptionIdPattern) && identifier(key));
      await request("/subscriptions/" + id + "/change-plan/scheduled", undefined, key, "DELETE");
    },
    async cancelAtPeriodEnd(id, key) {
      input(matches(id, subscriptionIdPattern) && identifier(key));
      const result = await request("/subscriptions/" + id, { cancel_at_next_billing_date: true }, key, "PATCH");
      if (result.subscription_id !== id || ("business_id" in result && result.business_id !== businessId))
        throw new Fault(503, "dodo_response");
    },
    verify(rawBody, headers, nowMs = Date.now()) {
      verifyDelivery(key, rawBody, headers, nowMs);
      let event;
      try {
        const json = typeof rawBody === "string" ? rawBody : new TextDecoder("utf-8", { fatal: true }).decode(rawBody);
        event = JSON.parse(json);
      } catch {
        throw new Fault(400, "invalid_dodo_webhook");
      }
      if (event?.business_id !== businessId || !record(event.data) ||
          !matches(event.type, /^[a-z_]+\.[a-z_]+$/) ||
          !timestamp(event.timestamp))
        throw new Fault(400, "invalid_dodo_webhook");
      return event;
    },
  });
}
