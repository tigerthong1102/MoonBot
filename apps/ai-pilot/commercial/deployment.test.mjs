import { routeFixture } from "./inference-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deploymentCheck, verifyPayments } from "./deployment.mjs";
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

test("offline checks use the sealed current catalog without changing a stopped service", { skip: process.platform === "win32" }, async (t) => {
  const { acquireLedger } = await import("../restore-guard.mjs");
  const { periods } = await import("./periods.mjs");
  const { withPublishedCatalog } = await import("./deployment.mjs");
  const { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "commercial prices #"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { c, env, http } = setup("sandbox");
  env.AI_EXPORT = join(dir, "checkpoint");
  env.AI_AUTHORITY = join(dir, "authority");
  const start = (command) => acquireLedger(env.AI_EXPORT, env.AI_AUTHORITY, command);
  const rate = { plan: "plus", price: id("pri", 80), amount: 2300, allowance: 12000000 };
  const authority = start("init-empty");
  try {
    const s = periods(authority.ledger, "sandbox");
    s.catalog.recordRate("founder", 1, rate);
  } finally {
    authority.finish();
  }
  const read = () => Object.fromEntries(readdirSync(env.AI_AUTHORITY).map((name) => [name, readFileSync(join(env.AI_AUTHORITY, name))]));
  const original = read();
  const checkpoint = readFileSync(env.AI_EXPORT);
  const inspection = start("inspect");
  try {
    assert.throws(() => inspection.db.exec("DELETE FROM ai_catalog"), /readonly/);
    assert.throws(() => start("serve"), /locked/);
  } finally {
    inspection.finish();
  }
  const calls = [];
  const remote = async (raw, init) => {
    const url = new URL(raw);
    calls.push(url.pathname);
    if (url.pathname === "/prices/" + c.plus.price) throw new Error("retired_price");
    if (url.pathname !== "/prices/" + rate.price) return http(raw, init);
    const { data } = await (await http(new URL("/prices/" + c.plus.price, url), init)).json();
    data.id = rate.price;
    data.unit_price.amount = "2300";
    return Response.json({ data });
  };
  const inspect = (action) => withPublishedCatalog(env, [], action);
  const staging = await inspect((catalog) => preflight(c, env, remote, catalog));
  const payment = await inspect((catalog) => verifyPayments(c, env, remote, catalog.read().plans));
  assert.equal(staging.revision, 2);
  assert.equal(payment.revision, 2);
  assert.equal(payment.commercialGo, false);
  assert.equal(calls.filter((url) => url === "/prices/" + rate.price).length, 2);
  await assert.rejects(inspect(() => { throw Error("provider_offline"); }), /provider_offline/);
  await assert.rejects(withPublishedCatalog({ ...env, PADDLE_ENVIRONMENT: "live" }, [], assert.fail), /wrong_environment/);
  await assert.rejects(withPublishedCatalog(env, ["initial"], assert.fail), /existing_ledger/);
  assert.deepEqual(read(), original);
  assert.deepEqual(readFileSync(env.AI_EXPORT), checkpoint);
  const active = join(env.AI_AUTHORITY, "active");
  writeFileSync(active, "interrupted");
  await assert.rejects(inspect(assert.fail), /interrupted_owner/);
  assert.equal(readFileSync(active, "utf8"), "interrupted");
  rmSync(active);
  for (const file of [env.AI_EXPORT, join(env.AI_AUTHORITY, "live.sqlite")]) {
    for (const suffix of ["-shm", "-wal", "-journal"]) {
      writeFileSync(file + suffix, "incomplete");
      await assert.rejects(inspect(assert.fail), /ledger_sidecars_present/);
      assert.equal(readFileSync(file + suffix, "utf8"), "incomplete");
      rmSync(file + suffix);
    }
  }
  const reopened = start("serve");
  reopened.finish();
  writeFileSync(env.AI_EXPORT, "stale");
  await assert.rejects(inspect(assert.fail), /ledger_rewind/);
});

test("only an explicit first-install check uses the initial rates", async () => {
  const { withPublishedCatalog } = await import("./deployment.mjs");
  const { env, c, http } = setup("sandbox");
  await assert.rejects(withPublishedCatalog(env, [], assert.fail), /ledger_required/);
  await assert.rejects(withPublishedCatalog(env, ["initial", "more"], assert.fail), /check_only/);
  const result = await withPublishedCatalog(env, ["initial"], (catalog) => verifyPayments(c, env, http, catalog?.read().plans));
  assert.equal(result.revision, null);
  assert.equal(result.commercialGo, false);
});

test("merchant checks need no payment configuration or ledger and never infer approval from a domain", async () => {
  const { env, http, live } = setup("live");
  const run = () => deploymentCheck(["check-merchant"], env, http);
  assert.deepEqual(await run(), { environment: "live", onboarding: "completed", commercialGo: false });
  const path = "/verifications?verification_type=onboarding";
  const [entry] = live[path];
  for (const status of ["pending", "in_progress", "action_required", "in_review", "failed"]) {
    live[path] = [{ ...entry, status }];
    await assert.rejects(run(), new RegExp("merchant_" + status));
  }
  for (const rows of [[], [entry, entry], [{ ...entry, verification_type: "domain" }], [{ ...entry, status: "other" }]]) {
    live[path] = rows;
    await assert.rejects(run(), /merchant_unverified/);
  }
  await assert.rejects(deploymentCheck(["check-merchant", "create"], env, assert.fail), /check_only/);
  await assert.rejects(deploymentCheck(["check-dollar"], setup("sandbox").env, assert.fail), /live_only/);
  await assert.rejects(deploymentCheck(["check-merchant"], { ...env, PADDLE_API_KEY: "pdl_sdbx_apikey_fake" }, assert.fail), /paddle_environment/);
  await assert.rejects(deploymentCheck(["check-merchant"], env, () => Response.json({
    data: [entry], meta: { pagination: { has_more: true } },
  })), /pagination_review/);
});

test("live checks require the checkout host, default link and active client token in the same account", async () => {
  const { c, env, live, http } = setup("live");
  const host = new URL(c.origin).hostname;
  const domain = "/checkout-domains?domain=" + host;
  for (const [path, value, reason] of [
    [domain, [{ domain: "example.org", status: "approved" }], /domain_unapproved/],
    [domain, [{ domain: "other." + host, status: "approved" }], /domain_unapproved/],
    [domain, [{ domain: host, status: "in_review" }], /domain_unapproved/],
    ["/settings/checkout-url", { default_url: c.origin + "/checkout?redirect=other" }, /checkout_destination/],
    ["/client-tokens?status=active", [{ token: c.clientToken, status: "revoked" }], /client_token/],
    ["/client-tokens?status=active", [{ token: "live_other", status: "active" }], /client_token/],
  ]) {
    const saved = live[path];
    live[path] = value;
    await assert.rejects(verifyPayments(c, env, http), reason);
    live[path] = saved;
  }
});

test("a separate USD 1 preflight reads the approved merchant, webhook, currency and single tax-inclusive item only", async (t) => {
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
  const run = () => deploymentCheck(["check-dollar"], env, http);
  assert.deepEqual(await run(), {
    environment: "live", onboarding: "completed", commercialGo: false, transactionCreated: false,
    price: { cents: 100, currency: "USD", recurring: false, taxIncluded: true },
  });
  for (const patch of [
    { billing_cycle: { interval: "month" } }, { billing_cycle: undefined }, { trial_period: {} },
    { product_id: c.plus.product }, { id: c.super.price }, { status: "archived" }, { tax_mode: "external" },
    { unit_price: { amount: "101", currency_code: "USD" } }, { unit_price: { amount: "100", currency_code: "EUR" } },
    { quantity: { minimum: 1, maximum: 2 } }, { unit_price_overrides: [{}] },
  ]) {
    live["/prices/" + price] = { ...rate, ...patch };
    await assert.rejects(run(), /acceptance_price/);
  }
  live["/prices/" + price] = rate;
  item.custom_data.startupbot = "plus";
  await assert.rejects(run(), /acceptance_product/);
  usd.minimum_payment_amount = "101";
  await assert.rejects(run(), /dollar_unavailable/);
  for (const plan of ["plus", "super", "ultra"]) {
    writeFileSync(env.AI_CONFIG, JSON.stringify({ ...c, [plan]: undefined }));
    await assert.rejects(run(), /acceptance_mapping/);
  }
  c.acceptance = c.plus;
  writeFileSync(env.AI_CONFIG, JSON.stringify(c));
  await assert.rejects(run(), /acceptance_mapping/);
  notification.active = false;
  await assert.rejects(run(), /notification_review/);
});
