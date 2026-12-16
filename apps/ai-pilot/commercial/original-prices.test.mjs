import test from "node:test";
import assert from "node:assert/strict";
import { billing } from "./paddle.mjs";
import { config, fixture, id } from "./paddle-fixture.mjs";
import { periods } from "./periods.mjs";

const replacement = { plan: "plus", price: id("pri", 80), amount: 2300, allowance: 12000000 };
const allow = async () => {};
const latest = { ...config, plus: { ...config.plus, price: replacement.price } };

function changedPrice(t) {
  return { ...t.items[0].price, id: replacement.price,
    unit_price: { amount: String(replacement.amount), currency_code: "USD" } };
}

test("a restarted service can receive a late first payment and renewal after rotating the configured price", async (ctx) => {
  const { s, checkout, t, sub } = fixture();
  ctx.after(() => s.db.close());
  const day = 86400000;
  const start = Date.now() - 31 * day;
  const at = (n) => new Date(start + n * 30 * day).toISOString();
  t.billing_period = { starts_at: at(0), ends_at: at(1) };
  const url = await checkout();
  const api = async (path) => {
    if (path === "/prices/" + replacement.price) return changedPrice(t);
    if (path === "/prices/" + config.plus.price) return t.items[0].price;
    if (path.startsWith("/transactions/")) return t;
    if (path.startsWith("/subscriptions/")) return sub;
    assert.fail("a retry must not start another order");
  };
  await billing(s, config, api).reprice("admin", 1, replacement, allow);
  const reopened = periods(s.ledger, "sandbox");
  const service = billing(reopened, latest, api);
  await service.reconcile(t.id);
  Object.assign(t, { id: id("txn", 2), origin: "subscription_recurring",
    billing_period: { starts_at: at(1), ends_at: at(2) } });
  await service.reconcile(t.id);
  await service.reconcile(t.id);
  assert.equal(s.active("buyer").credits, 15000000);
  assert.equal(s.active("buyer").revision, 1);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 2);
  assert.equal(s.catalog.read().plans[0].allowance, replacement.allowance);
  assert.ok(url);
  await assert.rejects(service.reprice("admin", 2, { ...replacement, price: config.plus.price }, allow), /price_reused/);
});

test("an unrecognized price or product cannot replace a pending contract's original mapping", async (ctx) => {
  const { s, checkout, t } = fixture();
  ctx.after(() => s.db.close());
  const url = await checkout();
  const api = async (path) => path.endsWith(replacement.price) ? changedPrice(t) : t.items[0].price;
  await billing(s, config, api).reprice("admin", 1, replacement, allow);
  for (const change of [{ price: id("pri", 47) }, { product: id("pro", 47) }, { price: config.ultra.price }]) {
    assert.throws(() => billing(s, { ...latest, plus: { ...latest.plus, ...change } }, api), /paddle_mapping/);
  }
  const service = billing(s, latest, api);
  assert.equal(await service.checkout("buyer", "b@example.org", "plus", allow, 2), url);
  assert.equal(s.get("SELECT count(*) n FROM orders").n, 1);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 0);
});

test("repricing before the first sale retains the initial mapping and does not reuse a published rate as a legacy default", async (ctx) => {
  const { s, t } = fixture();
  ctx.after(() => s.db.close());
  const api = async () => changedPrice(t);
  await billing(s, config, api).reprice("admin", 1, replacement, allow);
  assert.doesNotThrow(() => billing(s, latest, api));
  assert.throws(() => billing(s, { ...config, super: { ...config.super, price: replacement.price } }, api), /paddle_mapping/);
  s.db.exec("DROP TABLE ai_paddle_base");
  assert.throws(() => billing(s, latest, api), /paddle_mapping/);
  assert.doesNotThrow(() => billing(s, config, api));
});

test("a webhook-only upgrade retains legacy USD bindings before the next launch", async (ctx) => {
  const { s, t, sub, checkout } = fixture();
  ctx.after(() => s.db.close());
  await checkout();
  s.db.exec("DROP TABLE ai_paddle_base");
  const api = async (path) => path.startsWith("/transactions/") ? t : sub;
  const upgraded = billing(s, config, api);
  await upgraded.reconcile(t.id);
  assert.equal(s.active("buyer").credits, 15000000);
  assert.throws(() => billing(s, latest, api), /paddle_mapping/);
  assert.equal(s.get("SELECT count(*) n FROM ai_paddle_base").n, 3);
});

test("a failed order or failed publication cannot lock a fresh ledger to an unconfirmed catalog", async (ctx) => {
  const { s, t, checkout } = fixture();
  ctx.after(() => s.db.close());
  s.run("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
  await assert.rejects(checkout(), /service_paused/);
  const service = billing(s, config, async () => changedPrice(t));
  await assert.rejects(service.reprice("admin", 1, { ...replacement, allowance: 0 }, allow), /invalid_catalog/);
  assert.equal(s.get("SELECT 1 FROM sqlite_master WHERE name='ai_paddle_base'"), undefined);
  assert.equal(s.catalog.read().revision, 1);
});

test("a sealed ledger retains original mappings and rejects drift even in read-only deployment checks",
  { skip: process.platform === "win32" }, async (ctx) => {
    const { acquireLedger } = await import("../restore-guard.mjs");
    const { withPublishedCatalog } = await import("./deployment.mjs");
    const { mkdtempSync, rmSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "original-prices-"));
    ctx.after(() => rmSync(dir, { recursive: true, force: true }));
    const env = { AI_EXPORT: join(dir, "checkpoint"), AI_AUTHORITY: join(dir, "db"), PADDLE_ENVIRONMENT: "sandbox" };
    const { s: fixtureStore, t } = fixture();
    ctx.after(() => fixtureStore.db.close());
    const open = (mode) => acquireLedger(env.AI_EXPORT, env.AI_AUTHORITY, mode);
    const writing = open("init-empty");
    try {
      const s = periods(writing.ledger, "sandbox");
      const service = billing(s, config, async () => changedPrice(t));
      await service.reprice("admin", 1, replacement, allow);
    } finally {
      writing.finish();
    }
    const before = readFileSync(env.AI_EXPORT);
    const drift = { ...config, plus: { ...config.plus, product: id("pro", 71) } };
    await assert.rejects(withPublishedCatalog(env, [], assert.fail, drift), /paddle_mapping/);
    assert.equal((await withPublishedCatalog(env, [], () => ({}), latest)).revision, 2);
    assert.deepEqual(readFileSync(env.AI_EXPORT), before);
    const again = open("serve");
    try {
      const s = periods(again.ledger, "sandbox");
      assert.doesNotThrow(() => billing(s, latest, assert.fail));
      assert.throws(() => billing(s, drift, assert.fail), /paddle_mapping/);
      assert.equal(s.get("SELECT price FROM ai_paddle_base WHERE plan='plus'").price, config.plus.price);
    } finally {
      again.finish();
    }
  });
