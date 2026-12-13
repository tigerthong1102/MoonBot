import { canonical, originalModels } from "./model-routes.mjs";
import { routeFixture } from "./inference-fixture.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { config, id } from "./paddle-fixture.mjs";
import { plans } from "./catalog.mjs";
import { models } from "./inference.mjs";

export function setup(environment, policy = originalModels.map(canonical)) {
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
  const live = {
    "/verifications?verification_type=onboarding": [{ verification_type: "onboarding", status: "completed" }],
    ["/checkout-domains?domain=" + new URL(c.origin).hostname]: [{ domain: new URL(c.origin).hostname, status: "approved" }],
    "/settings/checkout-url": { default_url: c.origin + "/checkout" },
    "/client-tokens?status=active": [{ token: c.clientToken, status: "active" }],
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
    assert.equal(init.body, undefined);
    if (environment === "live" && live[url.pathname + url.search])
      return Response.json({ data: live[url.pathname + url.search] });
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
  return { c, env, notification, http, live };
}
export async function dollarFixture(t) {
  const { c, env, live, notification, http } = setup("live");
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "startupbot-readiness-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  env.AI_CONFIG = join(dir, "config.json");
  const price = id("pri", 91), product = id("pro", 91);
  c.acceptance = { price, product };
  writeFileSync(env.AI_CONFIG, JSON.stringify(c));
  const usd = { code: "USD", decimal_places: 2, minimum_payment_amount: "100" };
  live["/currencies"] = [usd];
  const item = { id: product, status: "active", tax_category: "saas", custom_data: { startupbot: "founder-acceptance" } };
  live["/products/" + product] = item;
  const rate = {
    id: price, product_id: product, status: "active", type: "standard", billing_cycle: null,
    trial_period: null, tax_mode: "internal", unit_price: { amount: "100", currency_code: "USD" },
    unit_price_overrides: [], quantity: { minimum: 1, maximum: 1 },
  };
  live["/prices/" + price] = rate;
  return { c, env, live, notification, http, price, product, usd, item, rate, writeFileSync };
}
