import test from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../ledger.mjs";
import { commercialPlans, previousCommercialPlans, plans } from "./catalog.mjs";
import { setup } from "./deployment-fixture.mjs";
import { deploymentCheck, verifyPayments } from "./deployment.mjs";
import { billing } from "./paddle.mjs";
import { fixture, id } from "./paddle-fixture.mjs";
import { acceptanceMapping } from "./paddle-live.mjs";
import { periods } from "./periods.mjs";
import { sandboxCatalog } from "./sandbox-catalog.mjs";

const allow = async () => {};
const funds = { refresh: allow, requireCoverage() {} };
const price = (row, amount) => ({
  id: row.commercialPrice ?? row.price, product_id: row.product, status: "active",
  billing_cycle: { frequency: 1, interval: "month" },
  unit_price: { amount: String(amount), currency_code: "USD" },
  tax_mode: "external", quantity: { minimum: 1, maximum: 1 },
});

function six(transition = false) {
  const { c, env, live, http } = setup("live");
  for (const [i, plan] of commercialPlans.entries()) {
    const original = c[plan.id];
    const current = id("pri", 10 + i);
    const product = original?.product ?? id("pro", 10 + i);
    const row = c[plan.id] = transition && original
      ? { ...original, commercialPrice: current } : { product, price: current };
    live["/products/" + product] = { id: product, name: plan.name, tax_category: "saas",
      custom_data: { startupbot: plan.id }, status: "active" };
    live["/prices/" + current] = price(row, plan.amount);
  }
  return { c, live, env, http };
}

test("Live verifies six current prices, published rates, and an independent founder checkout", async () => {
  const { c, live, env, http } = six(true);
  assert.equal((await verifyPayments(c, env, http)).prices, 6);
  const updated = commercialPlans.map((plan) => plan.id === "plus"
    ? { ...plan, amount: 2300, price: id("pri", 90) } : plan);
  const next = { ...c.plus, commercialPrice: id("pri", 90) };
  live["/prices/" + next.commercialPrice] = price(next, 2300);
  live["/prices/" + c.plus.commercialPrice].status = "archived";
  await assert.rejects(verifyPayments(c, env, http), /price_review/);
  assert.equal((await verifyPayments(c, env, http, updated)).prices, 6);
  await assert.rejects(verifyPayments(c, env, http, plans), /paddle_mapping/);
  for (const conflict of [c.plus.price, c.plus.commercialPrice, c.max.price]) {
    c.acceptance = { product: id("pro", 90), price: conflict };
    assert.throws(() => acceptanceMapping(c), /acceptance_mapping/);
  }
  c.acceptance.price = id("pri", 91);
  assert.deepEqual(acceptanceMapping(c), c.acceptance);
});

for (const plan of commercialPlans) {
  test("Live grants the pinned " + plan.name + " price and allowance after restart", async (ctx) => {
    const { c, live } = six();
    const s = periods(new Ledger(":memory:"), "live", { commercial: true });
    ctx.after(() => s.db.close());
    s.ledger.issue("buyer");
    s.run("UPDATE ai_controls SET paused=0");
    s.funding = funds;
    const { s: other, t, sub } = fixture();
    other.db.close();
    const row = c[plan.id];
    t.items[0].price = live["/prices/" + row.price];
    const amount = String(plan.amount);
    Object.assign(t.details.totals, { total: amount, subtotal: amount, grand_total: amount });
    const api = async (path, body) => {
      if (path === "/customers") return { id: t.customer_id, email: body.email };
      if (path === "/transactions") {
        assert.deepEqual(body.items, [{ price_id: row.price, quantity: 1 }]);
        t.custom_data = body.custom_data;
        return t;
      }
      if (path.startsWith("/subscriptions/")) return sub;
      if (path.startsWith("/transactions/")) return t;
      return live[path];
    };
    await billing(s, c, api).checkout("buyer", "buyer@example.org", plan.id, allow, s.catalog.read().revision);
    const reopened = periods(s.ledger, "live", { commercial: true });
    const service = billing(reopened, c, api);
    await service.reconcile(t.id);
    await service.reconcile(t.id);
    assert.equal(reopened.active("buyer").credits, plan.amount * 8000);
    assert.equal(s.get("SELECT amount FROM orders").amount, plan.amount);
    assert.equal(s.get("SELECT count(*) n FROM grants").n, 1);
    assert.throws(() => billing(reopened, { ...c, [plan.id]: { ...row, price: id("pri", 88) } }, api), /paddle_mapping/);
  });
}

test("a classic checkout and renewal keep their original terms when six prices are installed", async (ctx) => {
  const { s, checkout, t, sub } = fixture(undefined, "live");
  ctx.after(() => s.db.close());
  s.funding = funds;
  const at = (days) => new Date(Date.now() + days * 86400000).toISOString();
  t.billing_period = { starts_at: at(-31), ends_at: at(-1) };
  await checkout();
  assert.equal(s.get("SELECT count(*) n FROM ai_paddle_base").n, 3);
  const { c, live } = six(true);
  const next = periods(s.ledger, "live", { commercial: true });
  const api = async (path) => path.startsWith("/transactions/") ? t : path.startsWith("/subscriptions/") ? sub : live[path];
  assert.throws(() => billing(next, six().c, api), /paddle_mapping/);
  billing(next, c, api);
  const reopened = periods(s.ledger, "live", { commercial: true });
  const service = billing(reopened, c, api);
  const classic = t.items[0].price;
  t.items[0].price = live["/prices/" + c.plus.commercialPrice];
  await assert.rejects(service.reconcile(t.id), /payment_review/);
  t.items[0].price = classic;
  await service.reconcile(t.id);
  Object.assign(t, { id: id("txn", 2), origin: "subscription_recurring",
    billing_period: { starts_at: t.billing_period.ends_at, ends_at: at(29) } });
  await service.reconcile(t.id);
  assert.equal(reopened.active("buyer").credits, plans[0].allowance);
  assert.equal(reopened.active("buyer").revision, 1);
  reopened.funding = funds;
  reopened.ledger.issue("new");
  let selected;
  const checkoutApi = async (path, body) => {
    if (path === "/customers") return { id: id("ctm", 4), email: body.email };
    if (path === "/transactions") {
      selected = body.items[0].price_id;
      const transaction = id("txn", 4);
      return { id: transaction, customer_id: body.customer_id,
        checkout: { url: c.origin + "/?_ptxn=" + transaction } };
    }
    return api(path);
  };
  const buyer = billing(reopened, c, checkoutApi);
  await buyer.checkout("new", "new@example.org", "plus", allow, reopened.catalog.read().revision);
  assert.equal(selected, c.plus.commercialPrice);
  await assert.rejects(service.manage("buyer", "change", "starter", allow, reopened.catalog.read().revision), /unknown_plan/);
  for (const change of [{ price: id("pri", 91) }, { commercialPrice: id("pri", 92) },
    { commercialPrice: c.max.price }, { commercialPrice: c.super.price }, { commercialPrice: undefined }]) {
    assert.throws(() => billing(reopened, { ...c, plus: { ...c.plus, ...change } }, api), /paddle_mapping/);
  }
  for (const alias of [c.plus.price, c.plus.commercialPrice, c.max.price])
    await assert.rejects(service.reprice("founder", 2, { plan: "plus", price: alias }, allow), /price_reused/);
});

test("sandbox catalog can map classic and new prices to the same three existing products", async () => {
  const { c, live } = six(true);
  const api = async (path) => {
    if (path.startsWith("/products?")) return commercialPlans.map((plan) => live["/products/" + c[plan.id].product]);
    const plan = commercialPlans.find((p) => path.endsWith(c[p.id].product));
    const row = c[plan.id];
    const prior = plans.find((p) => p.id === plan.id);
    return [price(row, plan.amount), ...(prior ? [price({ ...row, commercialPrice: null }, prior.amount)] : [])];
  };
  const result = await sandboxCatalog(api);
  for (const plan of commercialPlans) assert.deepEqual(result[plan.id], c[plan.id]);
});

test("a v1 rate published before any order cannot become a v2 default or replace a v2 binding", async (ctx) => {
  const { s } = fixture(undefined, "live");
  ctx.after(() => s.db.close());
  const historic = { plan: "plus", price: id("pri", 60), amount: 2300, allowance: 12000000 };
  s.catalog.recordRate("founder", 1, historic);
  const next = periods(s.ledger, "live", { commercial: true });
  const { c, live } = six(true);
  const withPrice = (commercialPrice) => ({ ...c, plus: { ...c.plus, commercialPrice } });
  const api = async (path) => live[path];
  assert.throws(() => billing(next, withPrice(historic.price), api), /paddle_mapping/);
  const service = billing(next, c, api);
  const latest = next.catalog.read();
  assert.equal(latest.plans.find((p) => p.id === "plus").price, undefined);
  const rate = { plan: "plus", price: id("pri", 61), amount: 2300, allowance: 18400000 };
  live["/prices/" + rate.price] = price({ ...c.plus, commercialPrice: rate.price }, rate.amount);
  await service.reprice("founder", latest.revision, rate, allow);
  const restart = periods(s.ledger, "live", { commercial: true });
  assert.doesNotThrow(() => billing(restart, withPrice(rate.price), api));
  assert.throws(() => billing(restart, withPrice(historic.price), api), /paddle_mapping/);
  assert.equal(restart.get("SELECT commercialPrice FROM ai_paddle_base WHERE plan='plus'").commercialPrice,
    c.plus.commercialPrice);
  assert.equal(restart.get("SELECT count(*) n FROM orders").n, 0);
});

for (const edition of ["v1", "previous v2"]) {
  test("read-only preflight checks the six incoming prices without upgrading a sealed " + edition + " ledger",
  { skip: process.platform === "win32" }, async (ctx) => {
    const { acquireLedger } = await import("../restore-guard.mjs");
    const { mkdtempSync, rmSync, readFileSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "six-prices-"));
    ctx.after(() => rmSync(dir, { recursive: true, force: true }));
    const { c, env, http, live } = six(true);
    env.AI_EXPORT = join(dir, "checkpoint");
    env.AI_AUTHORITY = join(dir, "db");
    env.AI_CONFIG = join(dir, "config.json");
    writeFileSync(env.AI_CONFIG, JSON.stringify(c));
    const writing = acquireLedger(env.AI_EXPORT, env.AI_AUTHORITY, "init-empty");
    try {
      const s = periods(writing.ledger, "live", { commercial: edition !== "v1" });
      if (edition !== "v1") {
        const current = s.catalog.read().plans;
        const previous = previousCommercialPlans.map(p => ({ ...current.find(x => x.id === p.id), ...p }));
        s.run("UPDATE ai_catalog SET terms=? WHERE revision=1", JSON.stringify(previous));
        const rate = { plan: "pro", price: id("pri", 90), amount: 5900 };
        s.catalog.recordRate("founder", 1, rate);
        live["/prices/" + rate.price] = price({ ...c.pro, price: rate.price }, rate.amount);
        live["/prices/" + c.pro.price].status = "archived";
      }
    } finally {
      writing.finish();
    }
    const before = readFileSync(env.AI_EXPORT);
    const result = await deploymentCheck(["check-only"], env, http);
    assert.equal(result.prices, 6);
    assert.equal(result.revision, edition === "v1" ? 1 : 2);
    assert.equal(result.pendingCatalogUpgrade, true);
    live["/prices/" + c.max.price].unit_price.amount = "50000";
    await assert.rejects(deploymentCheck(["check-only"], env, http), /price_review/);
    assert.deepEqual(readFileSync(env.AI_EXPORT), before);
  });
}
