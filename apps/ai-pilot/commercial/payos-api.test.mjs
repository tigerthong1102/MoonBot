import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { payosApi } from "./payos-api.mjs";

const config = { clientId: "test-client", apiKey: "test-api", checksumKey: "test-checksum" };
const host = "https://api-merchant.payos.vn";
const path = host + "/v2/payment-requests";
const id = "0123456789abcdef".repeat(2);
const order = {
  orderCode: 723,
  amount: 185000,
  description: "SB723",
  returnUrl: "https://merchant.example/ok?locale=vi",
  cancelUrl: "https://merchant.example/cancel",
  expiredAt: Math.floor(Date.now() / 1000) + 3600,
};
const link = {
  orderCode: 723,
  amount: 185000,
  paymentLinkId: id,
  checkoutUrl: "https://pay.payos.vn/web/" + id,
  status: "PENDING",
  currency: "VND",
};
const balance = { id, orderCode: 723, amount: 185000, amountPaid: 0, amountRemaining: 185000, status: "PENDING" };
const event = {
  orderCode: 723,
  amount: 185000,
  currency: "VND",
  code: "00",
  desc: "Thành công",
  paymentLinkId: id,
  reference: "TEST-1",
  counterAccountName: null,
};
const sign = (string) => createHmac("sha256", config.checksumKey).update(string).digest("hex");
function signed(data, canonical) {
  const query = canonical ?? Object.keys(data).sort().map((k) => k + "=" + (data[k] ?? "")).join("&");
  return { code: "00", success: true, data, signature: sign(query) };
}
function fixture(...results) {
  const calls = [];
  const api = payosApi(config, async (url, init) => {
    calls.push({ url, ...init });
    const result = results.shift();
    if (result instanceof Error) throw result;
    return result instanceof Response ? result : Response.json(result);
  });
  return { api, calls };
}

test("create signs only the five v2 fields, authenticates the request and binds checkout to the signed ID", async () => {
  const { api, calls } = fixture(signed(link));
  assert.deepEqual(await api.create({ ...order, ignored: "private" }), link);
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.url, path);
  assert.equal(call.method, "POST");
  assert.equal(call.redirect, "error");
  assert.ok(call.signal instanceof AbortSignal);
  assert.equal(call.headers["x-client-id"], config.clientId);
  assert.equal(call.headers["x-api-key"], config.apiKey);
  assert.deepEqual(JSON.parse(call.body), {
    ...order,
    signature: sign(
      "amount=185000&cancelUrl=https://merchant.example/cancel&description=SB723&orderCode=723&returnUrl=https://merchant.example/ok?locale=vi",
    ),
  });
  for (const patch of [
    { amount: 1 }, { orderCode: 724 }, { status: "PAID" }, { currency: "USD" },
    { paymentLinkId: "bad" }, { checkoutUrl: link.checkoutUrl + "/other" },
    { checkoutUrl: "https://pay.payos.vn.example/web/" + id },
  ])
    await assert.rejects(fixture(signed({ ...link, ...patch })).api.create(order), /payos_response/);
});

test("no network call for invalid inputs, ambiguous paths, expiry in milliseconds or missing credentials", async () => {
  const { api, calls } = fixture();
  assert.throws(() => payosApi({ ...config, checksumKey: "" }, () => {}), /payos_config/);
  for (const orderCode of [0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1, "723", "1/cancel", null]) {
    await assert.rejects(api.get(orderCode), /invalid_payos_request/);
    await assert.rejects(api.cancel(orderCode), /invalid_payos_request/);
    await assert.rejects(api.create({ ...order, orderCode }), /invalid_payos_request/);
  }
  for (const patch of [
    { amount: 0 }, { amount: 1.5 }, { amount: "100" }, { description: "A&B" }, { description: "1234567890" },
    { expiredAt: Date.now() }, { expiredAt: 1 }, { returnUrl: "http://merchant.example" }, { cancelUrl: "" },
  ])
    await assert.rejects(api.create({ ...order, ...patch }), /invalid_payos_request/);
  await assert.rejects(api.confirmWebhook("http://merchant.example/hook"), /invalid_payos_request/);
  assert.equal(calls.length, 0);
});

test("get verifies the exact transaction order, sorted row fields, UTF-8 and empty optional fields", async () => {
  const data = {
    ...balance, status: "PAID", amountPaid: 185000, amountRemaining: 0, canceledAt: null,
    transactions: [{ reference: "B", amount: 85000 }, { reference: "Á", amount: 100000 }],
  };
  const payload = signed(
    data,
    "amount=185000&amountPaid=185000&amountRemaining=0&canceledAt=&id=" + id +
      '&orderCode=723&status=PAID&transactions=[{"amount":85000,"reference":"B"},{"amount":100000,"reference":"Á"}]',
  );
  const { api, calls } = fixture(payload);
  assert.deepEqual(await api.get(723), data);
  assert.equal(calls[0].url, path + "/723");
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].body, undefined);
  data.transactions.reverse();
  await assert.rejects(fixture(payload).api.get(723), /payos_response/);
});

test("cancel must identify the requested order and confirm cancellation, not just HTTP success", async () => {
  const cancelled = { ...balance, status: "CANCELLED", transactions: [] };
  const { api, calls } = fixture(signed(cancelled, "amount=185000&amountPaid=0&amountRemaining=185000&id=" + id +
    "&orderCode=723&status=CANCELLED&transactions=[]"), signed(balance));
  assert.deepEqual(await api.cancel(723), cancelled);
  assert.equal(calls[0].url, path + "/723/cancel");
  assert.equal(calls[0].method, "POST");
  await assert.rejects(api.cancel(723), /payos_response/);
  for (const patch of [
    { orderCode: 729 }, { id: "bad" }, { amountRemaining: 1 }, { amountPaid: -1 },
    { amount: "185000" }, { status: "PAID" }, { status: "UNKNOWN" }, { currency: "USD" },
  ])
    await assert.rejects(fixture(signed({ ...balance, ...patch })).api.get(723), /payos_response/);
});

test("timeouts and provider failures do not retry writes or expose a response body", async () => {
  for (const result of [
    new Error("private"), new Response("private", { status: 429 }), new Response("private"),
    { ...signed(link), code: "01", desc: "private" },
  ]) {
    const { api, calls } = fixture(result, signed(balance));
    await assert.rejects(api.create(order), { message: "payos_unavailable", status: 503 });
    assert.equal(calls.length, 1);
    assert.deepEqual(await api.get(order.orderCode), balance);
    assert.equal(calls[1].method, "GET");
  }
  for (const signature of [undefined, "a", "f".repeat(64)])
    await assert.rejects(fixture({ ...signed(link), signature }).api.create(order), /payos_response/);
});

test("verifyWebhook returns only successful signed VND data, never trusts the outer success flag alone", () => {
  const { api, calls } = fixture();
  const payload = signed(event);
  assert.deepEqual(api.verifyWebhook(payload), event);
  for (const patch of [
    { data: { ...event, amount: 1 } }, { data: { ...event, reference: "other" } },
    { signature: null }, { signature: "z".repeat(64) }, { signature: "0".repeat(64) }, { data: [] },
  ])
    assert.throws(() => api.verifyWebhook({ ...payload, ...patch }), { message: "invalid_signature", status: 401 });
  for (const patch of [
    { orderCode: 0 }, { amount: 0 }, { amount: "185000" }, { currency: "USD" },
    { code: "01" }, { reference: "" }, { paymentLinkId: "oops" },
  ])
    assert.throws(() => api.verifyWebhook(signed({ ...event, ...patch })), /invalid_payos_webhook/);
  assert.throws(() => api.verifyWebhook({ ...payload, success: false }), /invalid_payos_webhook/);
  assert.throws(() => api.verifyWebhook({ ...payload, code: "01" }), /invalid_payos_webhook/);
  assert.equal(calls.length, 0);
});

test("confirmWebhook accepts the documented unsigned response only for the requested URL", async () => {
  const webhookUrl = "https://merchant.example/hook";
  const payload = { code: "00", data: { webhookUrl } };
  const { api, calls } = fixture(payload, { code: "00", data: { webhookUrl: webhookUrl + "/other" } });
  assert.deepEqual(await api.confirmWebhook(webhookUrl), payload.data);
  assert.equal(calls[0].url, host + "/confirm-webhook");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(JSON.parse(calls[0].body), { webhookUrl });
  await assert.rejects(api.confirmWebhook(webhookUrl), /payos_response/);
});
