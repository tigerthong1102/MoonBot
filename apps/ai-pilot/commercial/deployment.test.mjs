import { routeFixture } from "./inference-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { verifyPayments } from "./deployment.mjs";
import { preflight } from "./check-staging.mjs";
import { config, fixture, id } from "./paddle-fixture.mjs";
import { plans } from "./catalog.mjs";
import { models } from "./inference.mjs";

function setup(environment) {
  const c = {
    ...config,
    environment,
    accounts: "https://accounts.example.org",
    owners: ["a", "b", "c"],
    admin: "d",
    notification: id("ntfset"),
    clientToken: (environment === "live" ? "live_" : "test_") + "fake",
    workspace: randomUUID(),
    guardrail: randomUUID(),
  };
  const env = {
    PADDLE_ENVIRONMENT: environment,
    PADDLE_API_KEY: "pdl_" + (environment === "live" ? "live" : "sdbx") + "_apikey_fixture",
    PADDLE_WEBHOOK_SECRET: "pdl_" + c.notification + "_" + "x".repeat(32),
    OPENROUTER_MANAGEMENT_KEY: "fixture",
    STARTUPBOT_AI_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  };
  const notification = {
    id: c.notification,
    active: true,
    type: "url",
    api_version: 1,
    traffic_source: "platform",
    include_sensitive_fields: false,
    destination: c.origin + "/webhooks/paddle",
    endpoint_secret_key: env.PADDLE_WEBHOOK_SECRET,
    subscribed_events:
      "transaction.completed transaction.payment_failed transaction.past_due transaction.updated subscription.created subscription.updated subscription.past_due subscription.activated subscription.paused subscription.resumed subscription.canceled adjustment.created adjustment.updated"
        .split(" ")
        .map((name) => ({ name })),
  };
  const http = async (raw, init) => {
    assert.equal(init.method, "GET");
    const url = new URL(raw);
    if (url.host === "openrouter.ai") {
      assert.equal(environment, "sandbox");
      if (url.pathname.endsWith("/models"))
        return Response.json({
          data: models.map((id) => ({
            id,
            canonical_slug: id + "-2025-04-14",
            context_length: 32000,
            pricing: routeFixture(id).endpoints[0].pricing,
          })),
        });
      if (url.pathname.endsWith("/endpoints")) {
        const id = models.find((m) => url.pathname.includes(m));
        return Response.json({ data: routeFixture(id, id === models[0] ? "Azure" : "OpenAI") });
      }
      if (url.pathname.includes("/guardrails/"))
        return Response.json({
          data: {
            id: c.guardrail,
            policy_type: "model_availability",
            config: { allowed_providers: ["openai"], allowed_models: models.map((m) => m + "-2025-04-14") },
          },
        });
      if (url.pathname.endsWith("/budgets/lifetime"))
        return Response.json({ data: { workspace_id: c.workspace, limit_usd: 1, reset_interval: null } });
      if (url.pathname.endsWith("/keys")) return Response.json({ data: [] });
    }
    assert.equal(url.host, environment === "sandbox" ? "sandbox-api.paddle.com" : "api.paddle.com");
    if (url.pathname === "/notification-settings/" + c.notification) return Response.json({ data: notification });
    for (const p of plans) {
      const { price, product } = c[p.id];
      if (url.pathname === "/products/" + product)
        return Response.json({
          data: {
            id: product,
            status: "active",
            name: p.name,
            custom_data: { startupbot: p.id },
            tax_category: "saas",
          },
        });
      if (url.pathname === "/prices/" + price)
        return Response.json({
          data: {
            id: price,
            status: "active",
            product_id: product,
            billing_cycle: { interval: "month", frequency: 1 },
            unit_price: { amount: String(p.amount), currency_code: "USD" },
            tax_mode: "external",
            quantity: { minimum: 1, maximum: 1 },
          },
        });
    }
    throw Error("unrecognized request");
  };
  return { c, env, notification, http };
}
for (const mode of ["sandbox", "live"])
  test(mode + " provider preflight is read only and cannot return a release decision", async () => {
    const { c, env, notification, http } = setup(mode);
    const result = await verifyPayments(c, env, http);
    assert.deepEqual(result, { environment: mode, prices: 3, notification: "matched", commercialGo: false });
    if (mode === "sandbox") {
      const result = await preflight(c, env, http);
      assert.equal(result.lifetimeLimit, 1);
      assert.deepEqual(result.routes, [models[1]]);
    } else await assert.rejects(preflight(c, env, http), /sandbox_only/);
    for (const patch of [
      { destination: "https://other.example.org/webhooks/paddle" },
      { active: false },
      { traffic_source: "all" },
      { endpoint_secret_key: "other" },
      { subscribed_events: [] },
    ]) {
      const old = { ...notification };
      Object.assign(notification, patch);
      await assert.rejects(verifyPayments(c, env, http), /notification_review/);
      Object.assign(notification, old);
    }
    await assert.rejects(verifyPayments({ ...c, ultra: c.plus }, env, http), /paddle_mapping/);
  });

test("Paddle sandbox uses the full Base64 alphabet in the signing secret", async () => {
  const { c, env, notification, http } = setup("sandbox");
  const prefix = "pdl_" + c.notification + "_";
  notification.endpoint_secret_key = env.PADDLE_WEBHOOK_SECRET = prefix + "x".repeat(30) + "+/";
  await verifyPayments(c, env, http);
  env.PADDLE_WEBHOOK_SECRET = prefix + "x".repeat(30) + "/+";
  await assert.rejects(verifyPayments(c, env, http), /notification_review/);
  env.PADDLE_WEBHOOK_SECRET = prefix + "x".repeat(30) + " /";
  await assert.rejects(verifyPayments(c, env, http), /notification_configuration/);
});

test("checkout checks the current published USD prices even after retiring the original Plus price", async () => {
  const { c, env, http } = setup("sandbox");
  const { s } = fixture();
  const rate = { plan: "plus", amount: 2300, allowance: 12000000, price: id("pri", 80) };
  s.catalog.recordRate("founder", 1, rate);
  const items = s.catalog.read().plans;
  items[0].name = "My Plus";
  s.catalog.publish("founder", 2, items);
  const calls = [];
  let amount = "2300";
  const remote = async (raw, init) => {
    const url = new URL(raw);
    if (!url.pathname.startsWith("/prices/")) return http(raw, init);
    calls.push(url.pathname);
    if (url.pathname === "/prices/" + c.plus.price) throw new Error("retired_price");
    if (url.pathname !== "/prices/" + rate.price) return http(raw, init);
    const { data } = await (await http(new URL("/prices/" + c.plus.price, url), init)).json();
    data.id = rate.price;
    data.unit_price.amount = amount;
    return Response.json({ data });
  };
  const result = await preflight(c, env, remote, s.catalog);
  assert.equal(result.prices, 3);
  assert.deepEqual(calls, [rate.price, c.super.price, c.ultra.price].map((v) => "/prices/" + v));
  assert.equal(c.plus.price, id("pri", 0));
  assert.equal(s.catalog.read(1).plans[0].amount, 1900);
  amount = "2301";
  await assert.rejects(preflight(c, env, remote, s.catalog), /price_review/);
  await assert.rejects(preflight(c, env, remote), /retired_price/);
});

test("a change during remote checks invalidates the preflight result", async () => {
  const { c, env, http } = setup("sandbox");
  const { s } = fixture();
  const change = async (raw, init) => {
    if (new URL(raw).pathname.endsWith("/keys")) s.catalog.publish("founder", 1, s.catalog.read().plans);
    return http(raw, init);
  };
  await assert.rejects(preflight(c, env, change, s.catalog), /stale_catalog/);
});
