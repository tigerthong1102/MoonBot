import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { commercialLedger } from "./checkpoint.mjs";
import { setup } from "./deployment-fixture.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import { models } from "./inference.mjs";
import { Ledger } from "../ledger.mjs";
import { periods } from "./periods.mjs";
import { inspectDelivery, liveSettings, openLive } from "./live-runtime.mjs";
import { startWorkers } from "./runtime.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "startupbot-config-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = randomUUID();
  const config = {
    origin: "https://billing.example.org",
    accounts: "https://accounts.example.org",
    environment: "live",
    workspace, liveFunding: { workspace, ceilingMicros: 50000000, reserveMicros: 1000000 },
    clientToken: "live_fixture",
  };
  const env = {
    AI_AUTHORITY: join(root, "authority"), AI_EXPORT: join(root, "export.sqlite"),
    AI_RECOVERY_DIR: join(root, "backup"), AI_CONFIG: join(root, "config.json"),
    STARTUPBOT_LIVE_ORIGIN: config.origin, PADDLE_ENVIRONMENT: "live",
    OPENROUTER_MANAGEMENT_KEY: "fixture", STARTUPBOT_AI_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    PADDLE_API_KEY: "pdl_live_apikey_fixture", PADDLE_WEBHOOK_SECRET: "pdl_ntfset_fixture",
  };
  writeFileSync(env.AI_CONFIG, JSON.stringify(config));
  return { config, env };
}

test("Live will not borrow staging credentials, one-dollar acceptance or a missing recovery domain", async (t) => {
  const { env, config } = fixture(t);
  assert.equal(liveSettings(env).port, 8719);
  for (const overrides of [
    { STARTUPBOT_LIVE_ORIGIN: "https://other.example.org" }, { PADDLE_ENVIRONMENT: "sandbox" },
    { STARTUPBOT_COMMERCIAL_SANDBOX: "1" }, { AI_RECOVERY_DIR: "" }, { PAYOS_MODE: "verify-only" },
    { STARTUPBOT_AI_ENCRYPTION_KEY: "" }, { PADDLE_API_KEY: "pdl_sdbx_apikey_fixture" },
    { AI_COMMERCIAL_PORT: "-1" }, { OPENROUTER_MANAGEMENT_KEY: "" },
  ]) await assert.rejects(openLive({ ...env, ...overrides }, "serve-live"), /live_(configuration|credentials|port)/);
  for (const overrides of [
    { invitedEmails: ["legacy@example.org"] }, { sandboxPrepaid: {} }, { acceptance: {} },
    { liveFunding: { workspace: randomUUID() } }, { clientToken: "test_fixture" },
    { accounts: config.origin }, { accounts: "http://accounts.example.org" },
  ]) {
    writeFileSync(env.AI_CONFIG, JSON.stringify({ ...config, ...overrides }));
    await assert.rejects(openLive(env, "check-live"), /live_(configuration|credentials|origin)/);
  }
  await assert.rejects(openLive(env, "serve"), /live_command/);
  assert.equal(existsSync(env.AI_RECOVERY_DIR), false);
  assert.equal(existsSync(env.AI_AUTHORITY), false);
  assert.equal(existsSync(env.AI_EXPORT), false);
});

test("shutdown waits for both queued payment processing and usage settlement", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const settle = Promise.withResolvers();
  const grant = Promise.withResolvers();
  const calls = [];
  const ai = {
    drain() { calls.push("settle"); return settle.promise; },
    recurring: { async tick() { calls.push("routine"); } },
    work: { prune() { calls.push("prune"); } },
  };
  const stop = startWorkers(ai, { drain() { calls.push("grant"); return grant.promise; } }, () => calls.push("routes"));
  t.mock.timers.tick(15000);
  assert.deepEqual(calls, ["routes", "settle", "grant", "prune", "routine"]);
  let done = false;
  const closed = stop().then(() => { done = true; });
  settle.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(done, false);
  grant.resolve();
  await closed;
  t.mock.timers.tick(60000);
  assert.equal(calls.length, 5);
});

test("startup keeps covered orders available when only the next renewal is short", async (t) => {
  const s = periods(new Ledger(":memory:"), "live");
  t.after(() => s.db.close());
  const ai = { refreshRoutes: async () => ["available"] };
  let status = "funded";
  s.funding = {
    async refresh() {},
    requireCoverage(action) {
      if (status !== "funded") throw new Error("funding_" + status);
      if (action !== "resume") throw new Error("renewal_shortfall");
    },
  };
  s.run("UPDATE ai_controls SET paused=0 WHERE scope='checkout'");
  assert.equal((await inspectDelivery(s, ai)).checkoutPaused, false);
  assert.throws(() => s.funding.requireCoverage("checkout"), /renewal_shortfall/);
  for (const condition of ["unknown", "low"]) {
    status = condition;
    s.run("UPDATE ai_controls SET paused=0 WHERE scope='checkout'");
    assert.equal((await inspectDelivery(s, ai)).checkoutPaused, true);
    status = "funded";
    assert.equal((await inspectDelivery(s, ai)).checkoutPaused, true);
  }
  s.run("UPDATE ai_controls SET paused=0 WHERE scope='checkout'");
  assert.equal((await inspectDelivery(s, { refreshRoutes: async () => [] })).checkoutPaused, true);
});

test("Live verifies provider readiness, starts and reopens the sealed POSIX account service", { skip: process.platform === "win32" }, async (t) => {
  const { env } = fixture(t);
  const { c, env: credentials, http } = setup("live");
  const router = inferenceFixture();
  t.after(() => router.s.db.close());
  Object.assign(router.options, { limit: 50, credits: { total_credits: 50, total_usage: 0 } });
  const { workspace, guardrail } = router.config;
  Object.assign(c, {
    liveAccess: "listed", workspace, guardrail, managedModels: models,
    liveFunding: { workspace, ceilingMicros: 50000000, reserveMicros: 1000000 },
  });
  Object.assign(env, credentials, { STARTUPBOT_LIVE_ORIGIN: c.origin, AI_COMMERCIAL_PORT: "0" });
  writeFileSync(env.AI_CONFIG, JSON.stringify(c));
  const authority = commercialLedger(env, "init-empty");
  try {
    periods(authority.ledger, "live").run("UPDATE ai_controls SET paused=0");
  } finally {
    authority.finish();
  }
  const requests = [];
  t.mock.method(globalThis, "fetch", async (raw, init) => {
    const url = new URL(raw);
    requests.push([url.origin, init.method]);
    assert.equal(init.method, "GET");
    if (url.origin === "https://api.paddle.com") return http(raw, init);
    assert.equal(url.origin, "https://openrouter.ai");
    const path = url.pathname.slice("/api/v1/".length) + url.search;
    return Response.json(await router.api(path, init.headers.Authorization?.slice(7), undefined, init.method));
  });
  const checked = await openLive(env, "check-live");
  assert.ok(checked.models > 0);
  assert.equal(checked.listening, false);
  const app = await openLive(env, "serve-live");
  try {
    assert.ok(app.listening && app.port > 0);
    assert.equal(app.checkoutPaused, false);
    assert.equal(app.commercialGo, false);
  } finally {
    await app.close();
  }
  assert.deepEqual(await openLive(env, "check-live"), checked);
  assert.deepEqual(new Set(requests.map(([origin]) => origin)), new Set(["https://api.paddle.com", "https://openrouter.ai"]));
  assert.ok(requests.every(([, method]) => method === "GET"));
});
