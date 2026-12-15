import { createHmac, timingSafeEqual } from "node:crypto";
import { Fault } from "../ledger.mjs";

const base = "https://api-merchant.payos.vn";
const requests = "/v2/payment-requests";
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const nonnegative = (n) => Number.isSafeInteger(n) && n >= 0;
const linkId = (id) => typeof id === "string" && /^[0-9a-f]{32}$/.test(id);
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => typeof v === "string" && v.trim().length > 0;

function https(value) {
  if (!text(value) || !URL.canParse(value)) return false;
  const u = new URL(value);
  return u.protocol === "https:" && !u.username && !u.password && !u.hash;
}
function input(ok) {
  if (!ok) throw new Fault(400, "invalid_payos_request");
}
function response(ok) {
  if (!ok) throw new Fault(503, "payos_response");
}

// payOS payment-requests v2 signs unescaped values, preserving the order of transaction rows.
// https://payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature/
function mac(key, data) {
  const sorted = (row) => Object.fromEntries(Object.keys(row).sort().map((k) => [k, row[k]]));
  const entries = Object.keys(data)
    .sort()
    .map((name) => {
      let value = data[name];
      if (Array.isArray(value)) value = JSON.stringify(value.map(sorted));
      if (value == null || value === "null" || value === "undefined") value = "";
      return name + "=" + value;
    });
  return createHmac("sha256", key).update(entries.join("&")).digest();
}
function verified(key, payload) {
  const { signature, data } = payload ?? {};
  if (!record(data) || typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  for (const [name, value] of Object.entries(data)) {
    if (!/^[a-zA-Z0-9_]+$/.test(name)) return false;
    if (Array.isArray(value) && (name !== "transactions" || !value.every(record))) return false;
    if (record(value) && (name !== "transactions" || Object.keys(value).length)) return false;
  }
  return timingSafeEqual(mac(key, data), Buffer.from(signature, "hex"));
}

export function payosApi(config, http = fetch) {
  const { clientId, apiKey, checksumKey } = config ?? {};
  if (![clientId, apiKey, checksumKey].every((key) => text(key) && /^[!-~]+$/.test(key)))
    throw new Fault(503, "payos_config");

  // A lost POST response is ambiguous. Reconcile using the persisted orderCode before any new order.
  async function request(path, body) {
    let payload;
    try {
      const res = await http(base + path, {
        method: body ? "POST" : "GET",
        headers: { "x-client-id": clientId, "x-api-key": apiKey, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(12000),
        redirect: "error",
      });
      if (!res.ok) throw new Error();
      payload = await res.json();
    } catch {
      throw new Fault(503, "payos_unavailable");
    }
    if (payload?.code !== "00" || (payload.success !== undefined && payload.success !== true))
      throw new Fault(503, "payos_unavailable");
    // The confirm-webhook response in https://payos.vn/docs/api/ has no signature.
    if (path !== "/confirm-webhook" || payload.signature !== undefined) response(verified(checksumKey, payload));
    response(record(payload.data));
    return payload.data;
  }

  async function details(orderCode, cancel) {
    input(positive(orderCode));
    const path = requests + "/" + orderCode;
    const d = cancel ? await request(path + "/cancel", {}) : await request(path);
    response(
      d.orderCode === orderCode &&
        linkId(d.id) &&
        (d.currency === undefined || d.currency === "VND") &&
        positive(d.amount) &&
        nonnegative(d.amountPaid) &&
        nonnegative(d.amountRemaining) &&
        d.amountRemaining === d.amount - d.amountPaid &&
        ["PENDING", "PROCESSING", "PAID", "CANCELLED", "EXPIRED", "UNDERPAID"].includes(d.status) &&
        (d.status !== "PAID" || d.amountRemaining === 0) &&
        (!cancel || d.status === "CANCELLED"),
    );
    return d;
  }

  return {
    async create(order) {
      const { orderCode, amount, description, returnUrl, cancelUrl, expiredAt } = order ?? {};
      input(
        positive(orderCode) &&
          positive(amount) &&
          text(description) &&
          /^[A-Za-z0-9 ]{1,9}$/.test(description) &&
          https(returnUrl) &&
          https(cancelUrl) &&
          (expiredAt === undefined ||
            (positive(expiredAt) && expiredAt <= 2147483647 && expiredAt > Date.now() / 1000)),
      );
      const fields = { amount, cancelUrl, description, orderCode, returnUrl };
      const signature = mac(checksumKey, fields).toString("hex");
      const d = await request(requests, { ...fields, expiredAt, signature });
      response(
        d.orderCode === orderCode &&
          d.amount === amount &&
          d.currency === "VND" &&
          d.status === "PENDING" &&
          linkId(d.paymentLinkId) &&
          d.checkoutUrl === "https://pay.payos.vn/web/" + d.paymentLinkId,
      );
      return d;
    },
    get: (orderCode) => details(orderCode, false),
    cancel: (orderCode) => details(orderCode, true),
    verifyWebhook(payload) {
      if (!verified(checksumKey, payload)) throw new Fault(401, "invalid_signature");
      const d = payload.data;
      if (
        payload.success !== true ||
        payload.code !== "00" ||
        d.code !== "00" ||
        d.currency !== "VND" ||
        !positive(d.orderCode) ||
        !positive(d.amount) ||
        !linkId(d.paymentLinkId) ||
        !text(d.reference)
      )
        throw new Fault(400, "invalid_payos_webhook");
      return d;
    },
    async confirmWebhook(webhookUrl) {
      input(https(webhookUrl));
      const d = await request("/confirm-webhook", { webhookUrl });
      response(d.webhookUrl === webhookUrl);
      return d;
    },
  };
}
