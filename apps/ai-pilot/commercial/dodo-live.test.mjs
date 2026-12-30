import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes, randomUUID, createHmac } from "node:crypto";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { liveAccountServer } from "./account.mjs";
import { billingEnvironment, dodoConnection, dodoEvents } from "./billing-provider.mjs";
import { commercialPlans } from "./catalog.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import { inference, models } from "./inference.mjs";
import { managedTermsRevision } from "./managed-terms.mjs";
import { configuredPeriods, startWorkers } from "./runtime.mjs";

const products = Object.fromEntries(commercialPlans.map(p => [p.id, "pdt_" + p.id]));
const businessId = "bus_fixture";
const webhookId = "whk_fixture";
const origin = "https://billing.example.org";
const secret = randomBytes(32);
const env = {
  AI_BILLING_ENVIRONMENT: "live", STARTUPBOT_DODO_LIVE_BUSINESS: businessId,
  STARTUPBOT_LIVE_ORIGIN: origin, DODO_LIVE_API_KEY: "dodo_live_example.fixture",
  DODO_LIVE_WEBHOOK_SECRET: "whsec_" + secret.toString("base64"),
};
const raw = {
  environment: "live", accounts: "https://accounts.example.org", billingProvider: "dodo",
  origin, liveAccess: "listed", owners: ["buyer"], admin: "admin", dodo: { products, businessId, webhookId },
};

test("Dodo does not take over a Paddle ledger or accept competing modes or unapproved Live merchants", (t) => {
  assert.throws(() => billingEnvironment({ ...env, PADDLE_ENVIRONMENT: "sandbox" }), /wrong_environment/);
  for (const change of [{ STARTUPBOT_DODO_LIVE_BUSINESS: "" }, { DODO_LIVE_API_KEY: "dodo_test_example" },
    { AI_BILLING_ENVIRONMENT: "sandbox" }, { PADDLE_API_KEY: "fixture" }])
    assert.throws(() => dodoConnection(raw, { ...env, ...change }));
  for (const mapping of [{ ...products, plus: products.max }, { ...products, super: "" }])
    assert.throws(() => dodoConnection({ ...raw, dodo: { ...raw.dodo, products: mapping } }, env));
  const s = configuredPeriods(new Ledger(":memory:"),raw);
  t.after(() => s.db.close());
  dodoConnection(raw, env).billing(s);
  assert.throws(() => configuredPeriods(s.ledger, { environment: "live" }), /wrong_merchant/);
  assert.throws(() => configuredPeriods(s.ledger, { ...raw, dodo: { businessId: "bus_changed" } }), /wrong_merchant/);
});

for (const [tier, cents, budget] of [["max", 20000, 160], ["ultra", 50000, 400]]) {
  test("Dodo Live " + tier + " enforces consent, product identity, fresh prices and actual key limits",
    t => verifyLiveTier(t, tier, cents, budget));
}

async function verifyLiveTier(t, tier, cents, budget) {
  const s = configuredPeriods(new Ledger(":memory:"),raw);
  const fixture = inferenceFixture();
  const { api, config, options, keys } = fixture;
  fixture.s.db.close();
  options.limit = options.credits.total_credits = 2000;
  const ai = inference(s, { ...config, environment: "live", liveFunding: {
    workspace: config.workspace, ceilingMicros: 2000000000, reserveMicros: 1000000,
  } }, api);
  ai.refreshRoutes = async () => models;
  s.availableModels = () => models;
  await ai.funding();
  s.run("UPDATE ai_controls SET paused=0");
  let drift = 0, order, attempts = 0, metadataPlan = tier;
  const monthly = { subscription_period_count: 20, subscription_period_interval: "Year", currency: "USD", payment_frequency_interval: "Month", payment_frequency_count: 1, tax_inclusive: false };
  const customer = { customer_id: "cus_buyer" };
  const sid = "sub_one";
  const start = Date.now() - 1000;
  const ends = new Date(start + 31 * 86400000).toISOString();
  const url = "https://checkout.dodopayments.com/session/cks_one";
  const client = {
    verifyOTP: async email => ({ accountToken: email }),
    me: async (email, opts) => {
      assert.equal(opts.requireVerifiedEmail, true);
      return { email, id: "buyer" };
    },
  };
  async function http(rawUrl, init) {
    const u = new URL(rawUrl);
    assert.equal(u.origin, "https://live.dodopayments.com");
    assert.equal(init.headers.Authorization, "Bearer " + env.DODO_LIVE_API_KEY);
    const path = u.pathname;
    if (path === "/webhooks/" + webhookId) return Response.json({ id: webhookId,
      url: origin + "/webhooks/dodo", disabled: false, filter_types: dodoEvents });
    if (path === "/webhooks/" + webhookId + "/secret") return Response.json({ secret: env.DODO_LIVE_WEBHOOK_SECRET });
    if (path === "/checkouts") {
      attempts++;
      const checkout = JSON.parse(init.body);
      assert.deepEqual(checkout.product_cart, [{ product_id: products[tier], quantity: 1 }]);
      order = checkout.metadata.order;
      return Response.json({ session_id: "cks_one", checkout_url: url });
    }
    if (path === "/subscriptions/" + sid) return Response.json({
      ...monthly, subscription_id: sid, customer, product_id: products[tier], quantity: 1,
      metadata: { order }, previous_billing_date: new Date(start).toISOString(), cancel_at_next_billing_date: false,
      status: "active", recurring_pre_tax_amount: cents, next_billing_date: ends,
    });
    if (path === "/payments/pay_one") return Response.json({
      payment_id: "pay_one", business_id: businessId, currency: "USD", status: "succeeded",
      checkout_session_id: "cks_one", subscription_id: sid, customer, metadata: { order },
      subscription_ids: [sid], charge_type: "new", tax: 3000, total_amount: cents + 3000, refunds: [], disputes: [],
      service_periods: [{ subscription_id: sid, starts_at: new Date(start).toISOString(), ends_at: ends, proration_factor: "1" }],
    });
    const plan = commercialPlans.find(p => path === "/products/" + products[p.id]);
    assert.ok(plan);
    return Response.json({ product_id: products[plan.id], business_id: businessId, is_recurring: true,
      metadata: { plan: plan.id === tier ? metadataPlan : plan.id },
      price: { ...monthly, type: "recurring_price", price: plan.id === tier ? cents + drift : plan.amount } });
  }
  const { server, payments } = await liveAccountServer(s, raw, env, ai, { client, http });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const stop = startWorkers(ai, payments, () => {}, ai.activate);
  t.after(async () => { server.close(); await stop(); s.db.close(); });
  const base = "http://127.0.0.1:" + server.address().port;
  const page = await (await fetch(base + "/")).text();
  assert.match(page, /Dodo Payments/);
  assert.doesNotMatch(page, /Paddle|Dodo Payments \(Test\)/);
  assert.equal((await fetch(base + "/dodo-checkout-ui.js")).status, 200);
  let cookie = "", view;
  const post = (path, values = {}) => fetch(base + path, {
    method: "POST", headers: { origin, cookie, "Content-Type": "application/json" }, body: JSON.stringify({ view, ...values }),
  });
  const login = await post("/login", { email: "buyer@example.org", otp: "00000000" });
  cookie = login.headers.get("set-cookie").split(";")[0];
  const account = await (await post("/account")).json();
  view = account.view;
  assert.equal(account.billingProvider, "dodo");
  const checkout = () => post("/checkout", { plan: tier, revision: account.revision });
  assert.equal((await checkout()).status, 409);
  assert.equal((await post("/model-terms", { agree: true, language: "en", revision: managedTermsRevision })).status, 200);
  metadataPlan = tier === "max" ? "ultra" : "max";
  assert.equal((await checkout()).status, 409);
  metadataPlan = tier;
  drift = tier === "max" ? 30000 : -30000;
  assert.equal((await checkout()).status, 409);
  drift = 1;
  assert.equal((await checkout()).status, 409);
  assert.equal(attempts, 0);
  drift = 0;
  assert.deepEqual(await (await checkout()).json(), { url });
  assert.equal(keys.length, 0);
  const body = JSON.stringify({ type: "payment.succeeded", timestamp: new Date().toISOString(),
    business_id: businessId, data: { payment_id: "pay_one" } });
  const stamp = Math.floor(Date.now()/1000).toString();
  const event = randomUUID();
  const signature = createHmac("sha256", secret).update([event, stamp, body].join(".")).digest("base64");
  const result = await fetch(base + "/webhooks/dodo", { method: "POST", body, headers: {
    "webhook-id": event, "webhook-timestamp": stamp, "webhook-signature": "v1," + signature,
  } });
  assert.equal(result.status, 200);
  await stop();
  assert.equal(s.active("buyer").credits, budget * 1000000);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].limit, budget);
}

test("webhook coverage includes later Dodo disputes even when opening delivery is missed", () => {
  for (const type of ["opened","expired","accepted","cancelled","challenged","won","lost"])
    assert.ok(dodoEvents.includes("dispute." + type), type);
  assert.ok(dodoEvents.includes("refund.succeeded"));
});
