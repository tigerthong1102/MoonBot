import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createDodoApi } from "./dodo-api.mjs";

const config = {
  apiKey: "dodo_test_example.fixture",
  businessId: "bus_demo",
  webhookSecret: "whsec_c2FtcGxlIGxvY2FsIHdlYmhvb2sgZml4dHVyZQ==",
};
const order = {
  productId: "pdt_A",
  email: "buyer@example.com",
  metadata: { order: "example-1" },
  returnUrl: "https://merchant.example/complete?lang=vi",
  idempotencyKey: "example-1",
};
const session = { session_id: "cks_A", checkout_url: "https://test.checkout.dodopayments.com/session/cks_A" };
const payment = { business_id: config.businessId, payment_id: "pay_A", subscription_id: "sub_A" };
const subscription = { subscription_id: "sub_A", product_id: order.productId };
const product = { business_id: config.businessId, product_id: order.productId, price: { type: "recurring_price" } };

const live = { ...config, environment: "live", apiKey: "dodo_live_example.fixture" };
const fixture = (...results) => fixtureFor(config, ...results);

function fixtureFor(options, ...results) {
  const calls = [];
  const api = createDodoApi({
    ...options,
    async fetchImpl(url, init) {
      calls.push({ url, ...init });
      const result = results.shift();
      if (result instanceof Error) throw result;
      return result instanceof Response ? result : Response.json(result);
    },
  });
  return { api, calls };
}

test("live requires an explicit mode and matching tagged credential, with separate API and hosted checkout", async () => {
  const checkout = { ...session, checkout_url: "https://checkout.dodopayments.com/session/cks_A" };
  for (const options of [
    { ...live, apiKey: "fixture" }, { ...live, apiKey: config.apiKey }, { ...live, apiKey: "dodo_live_" },
    { ...live, environment: undefined }, { ...live, environment: "sandbox" }, { ...config, environment: "test" },
    { ...config, environment: null }, { ...config, environment: "LIVE" },
  ]) assert.throws(() => createDodoApi(options), /dodo_config/);
  assert.equal(fixture().api.environment, "sandbox");
  assert.equal(fixtureFor({ ...config, apiKey: "legacy" }).api.environment, "sandbox");
  const { api, calls } = fixtureFor(live, checkout, payment, session);
  assert.equal(api.environment, "live");
  assert.throws(() => { api.environment = "sandbox"; }, TypeError);
  assert.deepEqual(await api.checkout(order), { url: checkout.checkout_url, id: checkout.session_id });
  assert.deepEqual(await api.payment("pay_A"), payment);
  assert.equal(calls[0].url, "https://live.dodopayments.com/checkouts");
  assert.equal(calls[1].url, "https://live.dodopayments.com/payments/pay_A");
  assert.equal(calls[0].headers.Authorization, "Bearer " + live.apiKey);
  await assert.rejects(api.checkout(order), /dodo_response/);
});

const hook = {
  id: "whk_example", url: "https://merchant.example/webhook",
  events: ["payment.succeeded", "subscription.cancelled"],
};
const endpoint = { id: hook.id, url: hook.url, disabled: false, filter_types: [...hook.events, "dispute.opened"] };

test("webhook preflight uses only authenticated GETs for the selected environment and never returns the key", async () => {
  for (const [options, host] of [[config, "test"], [live, "live"]]) {
    const { api, calls } = fixtureFor(options, endpoint, { secret: options.webhookSecret });
    assert.equal(await api.verifyWebhook(hook), true);
    const base = "https://" + host + ".dodopayments.com/webhooks/whk_example";
    assert.deepEqual(calls.map((call) => call.url), [base, base + "/secret"]);
    for (const call of calls) {
      assert.equal(call.method, "GET");
      assert.equal(call.body, undefined);
      assert.equal(call.redirect, "error");
      assert.equal(call.headers.Authorization, "Bearer " + options.apiKey);
    }
  }
  assert.deepEqual(await fixture(endpoint).api.webhook(hook.id), endpoint);
});

test("webhook preflight rejects malformed requests and mismatched endpoints before fetching any secret", async () => {
  const { api, calls } = fixture();
  for (const patch of [{ id: "../other" }, { url: "http://example.com" }, { events: [] }, { events: [""] }])
    await assert.rejects(api.verifyWebhook({ ...hook, ...patch }), /invalid_dodo_request/);
  assert.equal(calls.length, 0);
  for (const patch of [
    { id: "whk_other" }, { business_id: "bus_other" }, { url: hook.url + "/other" },
    { disabled: true }, { disabled: "false" }, { filter_types: null }, { filter_types: undefined },
    { filter_types: [] }, { filter_types: [hook.events[0]] },
  ]) {
    const mismatch = fixture({ ...endpoint, ...patch });
    await assert.rejects(mismatch.api.verifyWebhook(hook), { status: 503 });
    assert.equal(mismatch.calls.length, 1);
  }
});

test("webhook preflight rejects missing, malformed, rotated and inaccessible secrets without disclosure", async () => {
  for (const response of [
    {}, { secret: "whsec_!" }, { secret: "whsec_eg==" },
    { secret: config.webhookSecret.replace("c2Ft", "d2Ft") },
    new Response(config.webhookSecret, { status: 403 }),
  ]) {
    const { api } = fixture(endpoint, response);
    await assert.rejects(api.verifyWebhook(hook), { status: 503, message: /^dodo_(webhook_config|config|unavailable)$/ });
  }
});

test("checkout pins one USD item and the original email on Dodo's test host", async () => {
  const { api, calls } = fixture(session);
  assert.deepEqual(await api.checkout({ ...order, ignored: 13 }), { id: session.session_id, url: session.checkout_url });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.url, "https://test.dodopayments.com/checkouts");
  assert.equal(call.method, "POST");
  assert.equal(call.headers.Authorization, "Bearer " + config.apiKey);
  assert.equal(call.headers["Idempotency-Key"], order.idempotencyKey);
  assert.equal(call.headers["Content-Type"], "application/json");
  assert.equal(call.redirect, "error");
  assert.ok(call.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(call.body), {
    product_cart: [{ product_id: order.productId, quantity: 1 }],
    customer: { email: order.email },
    billing_currency: "USD",
    minimal_address: false,
    custom_fields: [{
      key: "purchase_reference", field_type: "text", required: false,
      label: "PO number or cost center", placeholder: "Optional order reference",
    }],
    metadata: order.metadata,
    return_url: order.returnUrl,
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
      allow_customer_editing_email: false,
      allow_currency_selection: false,
      allow_tax_id: true,
      require_tax_id: false,
      allow_discount_code: false,
      allow_editing_addons: false,
    },
  });
});

test("Dodo 429 carries a bounded retry date and never repeats an API or PDF request", async t => {
  const instant = Date.UTC(2026, 11, 30, 0, 0, 0);
  t.mock.method(Date, "now", () => instant);
  for (const [value, delay] of [
    ["120", 120000], [new Date(instant + 90000).toUTCString(), 90000],
    [null, 60000], ["invalid", 60000], ["-1", 60000], ["9999999999999999", 60000],
  ]) {
    for (const [method, argument] of [["payment", "pay_A"], ["checkout", order], ["invoice", "pay_A"]]) {
      const headers = value === null ? {} : { "Retry-After": value };
      const { api, calls } = fixture(new Response(null, { status: 429, headers }));
      await assert.rejects(api[method](argument), {
        status: 429, retryAt: instant + delay, message: method === "invoice" ? "invoice_unavailable" : "dodo_unavailable",
      });
      assert.equal(calls.length, 1);
    }
  }
});

test("checkout rejects missing, live, lookalike or mismatched hosted URLs", async () => {
  for (const patch of [
    { checkout_url: null }, { session_id: "cks_B" }, { session_id: "../other" },
    { checkout_url: "https://checkout.dodopayments.com/session/cks_A" },
    { checkout_url: "https://test.checkout.dodopayments.com.example/session/cks_A" },
    { checkout_url: session.checkout_url + "?next=example" },
  ]) await assert.rejects(fixture({ ...session, ...patch }).api.checkout(order), /dodo_response/);
});

test("resubscription pins the existing Dodo customer without sending an updated email or charging directly", async () => {
  const { api, calls } = fixture(session);
  for (const customerId of ["", null, "cus_bad/input", "dodo:cus_ABC", "other"])
    await assert.rejects(api.checkout({ ...order, customerId }), /invalid_dodo_request/);
  await api.checkout({ ...order, customerId: "cus_ABC" });
  assert.equal(calls.length, 1);
  const payload = JSON.parse(calls[0].body);
  assert.deepEqual(payload.customer, { customer_id: "cus_ABC" });
  assert.equal(payload.confirm, undefined);
  assert.equal(payload.payment_method_id, undefined);
  assert.equal(calls[0].body.includes(order.email), false);
});

test("checkout status returns only authenticated payment and session timing fields, including a session with no payment", async () => {
  const info = { id: "cks_A", created_at: "2026-12-19T17:21:09.345+00:00" };
  const paid = { ...info, payment_id: "pay_A", payment_status: "succeeded" };
  const { api, calls } = fixtureFor(live, info, { ...paid, customer_email: order.email, customer_name: "Buyer" });
  assert.deepEqual(await api.checkoutStatus(info.id), { ...info, payment_id: null, payment_status: null });
  assert.deepEqual(await api.checkoutStatus(info.id), paid);
  const timed = { ...paid, expires_at: "2026-12-21T02:00:00.000Z" };
  assert.deepEqual(await fixture({ ...timed, customer_email: order.email }).api.checkoutStatus(info.id), timed);
  for (const call of calls) {
    assert.equal(call.url, "https://live.dodopayments.com/checkouts/cks_A");
    assert.equal(call.headers.Authorization, "Bearer " + live.apiKey);
    assert.equal(call.method, "GET");
    assert.equal(call.redirect, "error");
    assert.equal(call.body, undefined);
  }
  for (const payment_status of ["failed", "cancelled", "processing", "requires_capture", "partially_captured"]) {
    const result = { ...paid, payment_status };
    assert.deepEqual(await fixture(result).api.checkoutStatus(info.id), result);
  }
});

test("checkout status fails closed on swapped sessions, malformed timestamps and ambiguous payment states", async () => {
  const { api, calls } = fixture();
  for (const id of [null, "cks_../other", "cks_B#x", "dodo:cks_A", "pay_A"])
    await assert.rejects(api.checkoutStatus(id), /invalid_dodo_request/);
  assert.equal(calls.length, 0);
  for (const patch of [
    { expires_at: "tomorrow" }, { expires_at: "2026-12-19T16:00:00Z" },
    { id: "cks_B" }, { created_at: null }, { created_at: "2026-12-19" },
    { created_at: "2026-02-30T10:30:00Z" }, { created_at: "2026-01-01T25:00:00Z" },
    { payment_id: "pay_A" }, { payment_status: "succeeded" }, { payment_id: "pay_A", payment_status: "unknown" },
    { payment_id: "pay_A/other", payment_status: "succeeded" },
  ]) {
    const info = { id: "cks_A", created_at: "2026-12-19T17:00:00Z", ...patch };
    await assert.rejects(fixture(info).api.checkoutStatus("cks_A"), /dodo_response/);
  }
  await assert.rejects(fixture(new Response(null, { status: 404 })).api.checkoutStatus("cks_A"), /dodo_unavailable/);
});

test("resource reads return exact provider objects for one business and requested ID", async () => {
  const { api, calls } = fixture(payment, subscription, product);
  assert.deepEqual(await api.payment("pay_A"), payment);
  assert.deepEqual(await api.subscription("sub_A"), subscription);
  assert.deepEqual(await api.product("pdt_A"), product);
  assert.deepEqual(calls.map((call) => call.url), [
    "https://test.dodopayments.com/payments/pay_A",
    "https://test.dodopayments.com/subscriptions/sub_A",
    "https://test.dodopayments.com/products/pdt_A",
  ]);
  for (const call of calls) {
    assert.equal(call.method, "GET");
    assert.equal(call.body, undefined);
    assert.equal(call.redirect, "error");
    assert.equal(call.headers.Authorization, "Bearer " + config.apiKey);
  }
  for (const [kind, result, id] of [
    ["payment", payment, "pay_A"], ["subscription", subscription, "sub_A"], ["product", product, "pdt_A"],
  ]) {
    await assert.rejects(fixture(result).api[kind](id + "B"), /dodo_response/);
    await assert.rejects(fixture({ ...result, business_id: "bus_B" }).api[kind](id), /dodo_response/);
    if (kind !== "subscription")
      await assert.rejects(fixture({ ...result, business_id: undefined }).api[kind](id), /dodo_response/);
  }
});

test("rejects invalid configuration, path injection and invalid orders before HTTP", async () => {
  for (const patch of [
    { apiKey: "dodo_live_example.fixture" }, { apiKey: "abc\r\nfoo" }, { webhookSecret: "whsec_!" },
    { webhookSecret: "whsec_" }, { businessId: "" },
  ]) assert.throws(() => createDodoApi({ ...config, ...patch }), /dodo_config/);
  const { api, calls } = fixture();
  await assert.rejects(api.payment("pay_../etc"), /invalid_dodo_request/);
  await assert.rejects(api.subscription("sub_a?other"), /invalid_dodo_request/);
  await assert.rejects(api.product("pdt_A%23"), /invalid_dodo_request/);
  for (const patch of [
    { email: "abc" }, { metadata: { key: [] } }, { metadata: {} }, { productId: "pdt_a/b" },
    { returnUrl: "http://example.com/" }, { returnUrl: "https://user@merchant.example/" },
    { idempotencyKey: "one\ntwo" },
  ]) await assert.rejects(api.checkout({ ...order, ...patch }), /invalid_dodo_request/);
  assert.equal(calls.length, 0);
});

test("no automatic checkout retries or raw transport details on failure", async () => {
  for (const result of [
    new Error(config.apiKey), new Response(order.email, { status: 500 }), new Response(order.email),
    Response.redirect("https://live.dodopayments.com/"),
  ]) {
    const { api, calls } = fixture(result);
    await assert.rejects(api.checkout(order), { message: "dodo_unavailable", status: 503 });
    assert.equal(calls.length, 1);
  }
});

const body = '{"business_id":"bus_demo","type":"payment.succeeded","timestamp":"2026-12-29T12:00:00Z","data":{"payment_id":"pay_A","name":"Việt"}}\n';
const now = 1798761600000;
const headers = {
  "webhook-id": "msg_example",
  "webhook-timestamp": "1798761600",
  "webhook-signature": "v1,/uhZYWnVKUWK0fA+vWkjHpNbDjjawZBg+hB//0fm/qU=",
};

test("Standard Webhooks verifies original bytes, rotated signatures and fresh delivery of an older event", () => {
  const rotated = new Headers({ ...headers, "webhook-signature": "v1,old v2,other " + headers["webhook-signature"] });
  const { api } = fixture();
  assert.deepEqual(api.verify(Buffer.from(body), rotated, now + 300000), JSON.parse(body));
  const unprefixed = createDodoApi({ ...config, webhookSecret: config.webhookSecret.slice(6) });
  assert.deepEqual(unprefixed.verify(body, headers, now - 300000), JSON.parse(body));
});

test("rejects tampering, unsupported versions, missing headers and stale or future delivery", () => {
  const { api } = fixture();
  for (const time of [now - 301000, now + 301000, NaN])
    assert.throws(() => api.verify(body, headers, time), /invalid_signature/);
  for (const patch of [
    { "webhook-id": "msg_other" }, { "webhook-timestamp": "1798761601" }, { "webhook-timestamp": "1798761600abc" },
    { "webhook-signature": headers["webhook-signature"].replace("v1,", "v2,") },
    ...Object.keys(headers).map((name) => ({ [name]: undefined })),
  ]) assert.throws(() => api.verify(body, { ...headers, ...patch }, now), /invalid_signature/);
  for (const payload of [body.trim(), JSON.parse(body), "malformed"])
    assert.throws(() => api.verify(payload, headers, now), /invalid_signature/);
});

test("authenticated malformed payloads and events for another business cannot pass verification", () => {
  const { api } = fixture();
  for (const payload of [
    "malformed", body.replace("bus_demo", "bus_other"), body.replace("2026-12-29T12:00:00Z", "123"),
    body.replace("payment.succeeded", ""), body.replace('"data"', '"ignored"'),
  ]) {
    const mac = createHmac("sha256", "sample local webhook fixture").update("msg_example.1798761600." + payload);
    const signed = { ...headers, "webhook-signature": "v1," + mac.digest("base64") };
    assert.throws(() => api.verify(payload, signed, now), { message: "invalid_dodo_webhook", status: 400 });
  }
});

test("Dodo schedule and keep use only subscription endpoints, no immediate payment and no checkout", async () => {
  const { api, calls } = fixture({ payment_id: null }, new Response(null, { status: 204 }));
  await api.schedulePlan("sub_A", "pdt_B", "change_1");
  await api.keepPlan("sub_A", "keep_1");
  const path = "https://test.dodopayments.com/subscriptions/sub_A/change-plan";
  assert.deepEqual(calls.map(c => [c.method, c.url, c.headers["Idempotency-Key"]]), [
    ["POST", path, "change_1"], ["DELETE", path + "/scheduled", "keep_1"],
  ]);
  assert.deepEqual(JSON.parse(calls[0].body), {
    product_id: "pdt_B", quantity: 1, proration_billing_mode: "full_immediately",
    effective_at: "next_billing_date", on_payment_failure: "prevent_change",
  });
  assert.equal(calls[1].body, undefined);
  await assert.rejects(api.keepPlan("sub_A/../B", "key"), /invalid_dodo_request/);
  await assert.rejects(api.schedulePlan("sub_A", "pay_B", "key"), /invalid_dodo_request/);
  await assert.rejects(api.schedulePlan("sub_A", "pdt_B", "bad key"), /invalid_dodo_request/);
  assert.equal(calls.length, 2);
});

test("Dodo rejects immediate payment evidence and never repeats a change request on transport errors", async () => {
  const { api, calls } = fixture({ payment_id: "pay_unexpected" }, new Response(null, { status: 422 }),
    new Response(null, { status: 409 }), new Error());
  const schedule = () => api.schedulePlan("sub_A", "pdt_B", "key");
  await assert.rejects(schedule(), /payment_review/);
  await assert.rejects(schedule(), /change_rejected/);
  await assert.rejects(schedule(), /dodo_unavailable/);
  await assert.rejects(schedule(), /dodo_unavailable/);
  assert.equal(calls.length, 4);
});

test("Dodo sends only a period-end cancellation flag for the exact subscription and never retries PATCH", async () => {
  const { api, calls } = fixture(subscription, new Error(config.apiKey), new Response(null, { status: 409 }),
    new Response(null, { status: 422 }), { ...subscription, subscription_id: "sub_B" },
    { ...subscription, business_id: "bus_wrong" });
  const cancel = () => api.cancelAtPeriodEnd("sub_A", "cancel_1");
  for (const args of [["sub_A/../B", "id"], ["pay_A", "id"], ["sub_A", "bad key"], ["sub_A"]])
    await assert.rejects(api.cancelAtPeriodEnd(...args), /invalid_dodo_request/);
  assert.equal(calls.length, 0);
  await cancel();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].url, "https://test.dodopayments.com/subscriptions/sub_A");
  assert.equal(calls[0].headers["Idempotency-Key"], "cancel_1");
  assert.equal(calls[0].redirect, "error");
  assert.deepEqual(JSON.parse(calls[0].body), { cancel_at_next_billing_date: true });
  for (const message of ["dodo_unavailable", "dodo_unavailable", "change_rejected", "dodo_response", "dodo_response"])
    await assert.rejects(cancel(), { message });
  assert.equal(calls.length, 6);
});

test("Dodo invoice transport pins its endpoint, bounds decoded bytes and rejects incomplete files", async () => {
  const pdf = "%PDF-1.7\nfixture\n%%EOF\n";
  const type = { "Content-Type": "application/pdf" };
  let reply, calls = 0;
  const api = createDodoApi({ ...config, async fetchImpl(url, options) {
    calls++;
    assert.equal(url, "https://test.dodopayments.com/invoices/payments/pay_A");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer " + config.apiKey);
    assert.equal(options.headers.Accept, "application/pdf");
    assert.ok(options.signal instanceof AbortSignal);
    return reply;
  } });
  await assert.rejects(api.invoice("../pay_A"), /invalid_dodo_request/);
  assert.equal(calls, 0);
  for (reply of [
    new Response(pdf, { headers: type, status: 206 }),
    new Response(pdf), new Response("<html>login</html>", { headers: type }),
    new Response(pdf.slice(0, 11), { headers: type }),
    new Response(pdf, { headers: { ...type, "Content-Length": "5000000" } }),
    new Response("%PDF-" + " ".repeat(4194304) + "%%EOF", { headers: type }),
  ]) await assert.rejects(api.invoice("pay_A"), /invoice_unavailable/);
  reply = new Response(pdf, { headers: type });
  assert.equal((await api.invoice("pay_A")).toString(), pdf);
});

test("invoice downloads retry one transient gateway error without extending the deadline", async () => {
  for (const status of [502, 503, 504, 403, 429, 200]) {
    const calls = [];
    const pdf = "%PDF-1.7\nreceipt\n%%EOF";
    const api = createDodoApi({ ...config, async fetchImpl(url, options) {
      calls.push({ url, ...options });
      return calls.length === 1 ? new Response("unavailable", { status })
        : new Response(pdf, { headers: { "Content-Type": "application/pdf" } });
    } });
    if (status < 500) {
      await assert.rejects(api.invoice("pay_A"), /invoice_unavailable/);
      assert.equal(calls.length, 1);
    } else {
      assert.equal((await api.invoice("pay_A")).toString(), pdf);
      assert.equal(calls.length, 2);
      assert.equal(calls[0].method, "GET");
      assert.equal(calls[0].url, calls[1].url);
      assert.equal(calls[0].signal, calls[1].signal);
    }
  }
  for (const headers of [{}, { "Retry-After": "30" }]) {
    let calls = 0;
    const api = createDodoApi({ ...config, async fetchImpl() {
      calls++;
      return new Response(null, { status: 503, headers });
    } });
    await assert.rejects(api.invoice("pay_A"), /invoice_unavailable/);
    assert.equal(calls, headers["Retry-After"] ? 1 : 2);
  }
});
