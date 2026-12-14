import { inferenceFixture, routeFixture } from "./inference-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { canonical, originalModels } from "./model-routes.mjs";
import { randomUUID } from "node:crypto";
import { verifyPayments } from "./deployment.mjs";
import { preflight } from "./check-staging.mjs";
import { config, id } from "./paddle-fixture.mjs";
import { plans } from "./catalog.mjs";
import { models } from "./inference.mjs";

function setup(environment, policy = originalModels.map(canonical)) {
  const c = {
    ...config,
    managedModels: originalModels,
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
            canonical_slug: canonical(id),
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
            config: { allowed_providers: ["openai"], allowed_models: policy },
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
test("staging requires the exact workspace policy before offering GPT-6 Luna", async () => {
  const luna = "openai/gpt-6-luna";
  const pin = "openai/gpt-6-luna-20260922";
  const { c, env, http } = setup("sandbox", [pin]);
  await assert.rejects(preflight(c, env, http), /policy_review/);
  c.managedModels = [luna];
  assert.deepEqual((await preflight(c, env, http)).routes, [luna]);
  for (const policy of [[luna], [pin, pin], [pin, "other"], [luna + "-2025-04-14"]]) {
    const f = setup("sandbox", policy);
    await assert.rejects(preflight({ ...f.c, managedModels: [luna] }, f.env, f.http), /policy_review/);
  }
});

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
    const prefix = "pdl_" + c.notification + "_" + "x".repeat(30);
    notification.endpoint_secret_key = env.PADDLE_WEBHOOK_SECRET = prefix + "+/";
    await verifyPayments(c, env, http);
    env.PADDLE_WEBHOOK_SECRET = prefix + "/+";
    await assert.rejects(verifyPayments(c, env, http), /notification_review/);
    env.PADDLE_WEBHOOK_SECRET = prefix + " /";
    await assert.rejects(verifyPayments(c, env, http), /notification_configuration/);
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

test("workspace mode checks the selected plan's endpoint before checkout", async () => {
  const { c, env, http } = setup("sandbox", []);
  delete c.managedModels;
  const dynamic = async (raw, init) => {
    const result = await http(raw, init);
    if (!raw.endsWith("/models")) return result;
    const { data } = await result.json();
    return Response.json({ data: data.map(row => ({
      ...row, architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens"],
    })) });
  };
  await assert.rejects(preflight(c, env, dynamic, () => [models[0]]), /model_unavailable/);
  const { ai, s } = inferenceFixture(undefined, undefined, true);
  try {
    let visible = [];
    const publish = snapshot => ai.installRoutes(snapshot, routes => { visible = routes; });
    const quote = () => ai.routineQuote({ model: models[1], messages: [] });
    const invalidKeys = (raw, init) => new URL(raw).pathname.endsWith("/keys")
      ? Response.json({ data: [{ workspace_id: "unexpected" }] }) : dynamic(raw, init);
    await assert.rejects(preflight(c, env, invalidKeys, () => [models[1]], publish), /unexpected_staging_key/);
    assert.deepEqual(visible, []);
    assert.throws(quote, /model_unavailable/);
    const result = await preflight(c, env, dynamic, () => [models[1]], publish);
    assert.deepEqual(result.routes, models);
    assert.deepEqual(visible, models);
    assert.deepEqual(s.modelRates(visible).map(rate => rate.id), visible);
    assert.deepEqual(s.modelInventory(), models);
    assert.ok(quote() > 0);
    assert.equal("rates" in result, false);
  } finally {
    s.db.close();
  }
});
