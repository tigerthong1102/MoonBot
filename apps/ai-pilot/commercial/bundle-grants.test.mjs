import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { bundleGrants } from "./bundle-grants.mjs";
import { commercialPlans } from "./catalog.mjs";
import { createDodoApi } from "./dodo-api.mjs";
import { dodoReceipts } from "./dodo.mjs";
import { periods } from "./periods.mjs";

const month = 30 * 86400000;
const { amount, allowance, currency, interval } = commercialPlans[0];
const order = "order_1", organization = "org_1", customer = "cus_1", session = "checkout_1";
const assigned = { order, organization, customer, session, members: ["c", "a", "b"] };
const offer = {
  id: "fixture", product: "pdt_fixture", revision: 1, seats: assigned.members.length,
  amount, currency, interval, software: "suite", ai: { allowance, scope: "member" },
};

function fixture(t, file = ":memory:") {
  const start = Date.now() - 1000;
  const p = {
    id: "pay_1", order, customer, session, subscription: "sub_1", amount, currency,
    start, end: start + month, renewal: false,
  };
  const sub = {
    id: p.subscription, customer, order, amount, product: offer.product, state: "active",
    previousAt: p.start, nextAt: p.end,
  };
  const adapter = {
    provider: "fixture", merchant: "shop", environment: "sandbox",
    payment: async () => ({ ...p }),
    subscription: async () => ({ ...sub }),
    delivery: (raw, headers) => headers === "trusted" ? raw : null,
  };
  const ledger = new Ledger(file);
  t.after(() => { if (ledger.db.isOpen) ledger.db.close(); });
  const grants = bundleGrants(ledger, adapter);
  const current = (member = "a") => grants.current(order, organization, member);
  return { grants, current, p, sub, adapter, ledger };
}

test("one combined grant survives concurrent payment retries and conserves the member budget", async t => {
  const { grants, current, p, ledger } = fixture(t);
  grants.pin(assigned, offer);
  grants.pin({ ...assigned, members: ["a", "b", "c"] }, offer);
  assert.equal(current(), null);
  const ids = await Promise.all(Array.from({ length: 10 }, () => grants.reconcile(p.id)));
  assert.equal(new Set(ids).size, 1);
  const views = assigned.members.map(current);
  assert.ok(views.every(v => v.grantId === ids[0] && v.software === offer.software && v.revision === 1));
  assert.equal(new Set(views.map(v => v.ai.keyRef)).size, 3);
  assert.equal(views.reduce((n, v) => n + v.ai.credits, 0), allowance);
  assert.equal(current().ai.credits, Math.ceil(allowance / 3));
  assert.equal(current("outsider"), null);
  assert.equal(grants.current(order, "foreign", "a"), null);
  assert.equal(ledger.db.prepare("SELECT count(*) AS n FROM grants").get().n, 0);
  assert.equal(ledger.db.prepare("SELECT count(*) AS n FROM orders").get().n, 0);
});

test("software-only grants never request an AI key", async t => {
  const { grants, current, p } = fixture(t);
  grants.pin(assigned, { ...offer, ai: null });
  await grants.reconcile(p.id);
  assert.equal(current().software, offer.software);
  assert.equal(current().ai, null);
});

test("an AI-only pool gives each authorized member the same key reference and one shared cap", async t => {
  const { grants, current, p } = fixture(t);
  grants.pin(assigned, { ...offer, software: null, ai: { scope: "organization", allowance } });
  await grants.reconcile(p.id);
  assert.equal(current().software, null);
  assert.equal(current().ai.credits, allowance);
  assert.deepEqual(current().ai, current("b").ai);
});

test("an offer revision, customer, organization, checkout and roster cannot be rebound", t => {
  const { grants } = fixture(t);
  grants.pin(assigned, offer);
  for (const changed of [{ revision: 2 }, { product: "foreign" }, { amount: amount + 1 }, { software: null }])
    assert.throws(() => grants.pin(assigned, { ...offer, ...changed }), /bundle_changed/);
  for (const changed of [{ order: "different" }, { customer: "other" }, { organization: "other" },
    { session: "other" }, { members: ["a", "b", "d"] }])
    assert.throws(() => grants.pin({ ...assigned, ...changed }, offer), /assignment_changed/);
  for (const members of [["a", "a", "b"], ["a"], ["a", "b", "c", "d"]])
    assert.throws(() => grants.pin({ ...assigned, members }, offer), /invalid_assignment/);
  for (const changed of [{ software: null, ai: null }, { ai: { allowance, scope: "unknown" } },
    { ai: { allowance: amount * 10000 + 1, scope: "member" } }, { ai: { allowance: 1, scope: "member" } }])
    assert.throws(() => grants.pin(assigned, { ...offer, ...changed }), /invalid_bundle/);
});

test("mismatched readbacks do not bind the subscription or activate any component", async t => {
  const { grants, p, sub, current, adapter } = fixture(t);
  grants.pin(assigned, offer);
  for (const [payment, subscription] of [
    [{ id: "pay_2" }], [{ currency: "EUR" }], [{ session: "other" }], [{ order: "other" }], [{ amount: amount - 1 }],
    [{ amount: amount - 1 }, { amount: amount - 1 }], [{ customer: "other" }, { customer: "other" }],
    [{ end: p.end + month }, { nextAt: p.end + month }], [{ planChange: true }], [{ renewal: true }],
    [{}, { state: "paused" }], [{}, { customer: "other" }], [{}, { id: "other" }], [{}, { product: "other" }],
    [{}, { previousAt: p.start + 1 }], [{}, { nextAt: p.end + 1 }], [{}, { scheduled: {} }],
  ]) {
    adapter.payment = async () => ({ ...p, ...payment });
    adapter.subscription = async () => ({ ...sub, ...subscription });
    await assert.rejects(grants.reconcile(p.id), /payment_review|renewal_review/);
    assert.equal(current(), null);
  }
  adapter.payment = async () => ({ ...p });
  adapter.subscription = async () => ({ ...sub });
  await grants.reconcile(p.id);
  assert.ok(current());
});

test("a renewal must be contiguous and rotates every key reference only at the paid boundary", async t => {
  const { grants, current, p, sub } = fixture(t);
  grants.pin(assigned, offer);
  const first = await grants.reconcile(p.id);
  const before = current();
  const boundary = p.end;
  Object.assign(p, { renewal: true, id: "pay_2", session: null, order: null });
  for (const delta of [-1, 1]) {
    p.start = sub.previousAt = boundary + delta;
    p.end = sub.nextAt = p.start + month;
    await assert.rejects(grants.reconcile(p.id), /renewal_review/);
  }
  p.start = sub.previousAt = boundary;
  p.end = sub.nextAt = boundary + month;
  const second = await grants.reconcile(p.id);
  assert.notEqual(first, second);
  assert.equal(await grants.reconcile("pay_1"), first);
  assert.deepEqual(current(), before);
  const clock = t.mock.method(Date, "now", () => boundary);
  assert.equal(current().grantId, second);
  assert.notEqual(current().ai.keyRef, before.ai.keyRef);
  clock.mock.mockImplementation(() => p.end);
  assert.equal(current(), null);
});

for (const early of [false, true]) {
  test(`verified holds ${early ? "before" : "after"} payment freeze both components across replay and restart`, async t => {
    const dir = mkdtempSync(join(tmpdir(), "bundle-grants-"));
    const file = join(dir, "ledger.sqlite");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const { grants, current, p, ledger } = fixture(t, file);
    grants.pin(assigned, offer);
    const event = { kind: "hold", id: "evt_1", resource: p.id };
    assert.throws(() => grants.hold(event, "untrusted"), /invalid_hold/);
    if (early) grants.hold(event, "trusted");
    await grants.reconcile(p.id);
    assert.equal(Boolean(current()), !early);
    grants.hold(event, "trusted");
    assert.throws(() => grants.hold({ ...event, resource: "pay_other" }, "trusted"), /event_conflict/);
    assert.equal(current(), null);
    ledger.db.close();
    const reopened = fixture(t, file);
    await reopened.grants.reconcile(p.id);
    assert.equal(reopened.current(), null);
    reopened.ledger.db.close();
  });
}

test("bundle data stays isolated from other merchants, providers and environments", t => {
  const { ledger, adapter } = fixture(t);
  for (const changed of [{ environment: "live" }, { merchant: "other" }, { provider: "other" }])
    assert.throws(() => bundleGrants(ledger, { ...adapter, ...changed }), /wrong_merchant/);
});

test("AI and bundle authorities reject each other's ledger before changing settings, schema or data", async t => {
  function unchanged({ db }, open) {
    const snapshot = () => ({
      sync: db.prepare("PRAGMA synchronous").get(),
      schema: db.prepare("PRAGMA schema_version").get(),
      writes: db.prepare("SELECT total_changes()").get(),
    });
    const before = snapshot();
    assert.throws(open, /separate_ledger_required/);
    assert.deepEqual(snapshot(), before);
  }
  const { ledger, adapter, grants, current, p } = fixture(t);
  grants.pin(assigned, offer);
  const paid = await grants.reconcile(p.id);
  ledger.db.exec("PRAGMA synchronous=NORMAL");
  const ai = new Ledger(":memory:");
  t.after(() => ai.db.close());
  periods(ai, "sandbox", { commercial: true });
  for (const environment of ["live", "sandbox"]) {
    unchanged(ledger, () => periods(ledger, environment, { commercial: true }));
    unchanged(ai, () => bundleGrants(ai, { ...adapter, environment }));
  }
  assert.equal(current().grantId, paid);
});

test("Dodo receipt adapter reads back a bundle and verifies a refund without a hosted checkout route", async t => {
  const businessId = "bus_fixture", sid = "sub_1", paymentId = "pay_1";
  const config = { billingProvider: "dodo", environment: "sandbox", dodo: { businessId } };
  const key = randomBytes(32);
  const start = Date.now() - 1000;
  const starts_at = new Date(start).toISOString();
  const ends_at = new Date(start + month).toISOString();
  const facts = { subscription_id: sid, customer: { customer_id: customer }, metadata: { order }, currency };
  const payment = {
    ...facts, payment_id: paymentId, business_id: businessId, subscription_ids: [sid],
    checkout_session_id: session, status: "processing", charge_type: "new", refunds: [], disputes: [],
    total_amount: amount + 1, tax: 1, service_periods: [{ subscription_id: sid, starts_at, ends_at, proration_factor: "1" }],
  };
  const api = createDodoApi({
    businessId, apiKey: "fixture", webhookSecret: key.toString("base64"),
    async fetchImpl(url, init) {
      assert.equal(init.method, "GET");
      const path = new URL(url).pathname;
      if (path === "/payments/" + payment.payment_id) return Response.json(payment);
      assert.equal(path, "/subscriptions/" + sid);
      return Response.json({
        ...facts, product_id: offer.product, quantity: 1, status: "active", cancel_at_next_billing_date: false,
        previous_billing_date: payment.service_periods[0].starts_at, next_billing_date: payment.service_periods[0].ends_at,
        recurring_pre_tax_amount: amount,
        payment_frequency_interval: "Month", payment_frequency_count: 1, tax_inclusive: false,
        subscription_period_interval: "Year", subscription_period_count: 20,
      });
    },
  });
  const ledger = new Ledger(":memory:");
  t.after(() => ledger.db.close());
  const grants = bundleGrants(ledger, dodoReceipts(config, api));
  grants.pin(assigned, offer);
  await assert.rejects(grants.reconcile(paymentId), /payment_review/);
  assert.equal(grants.current(order, organization, "a"), null);
  payment.status = "succeeded";
  await grants.reconcile(paymentId);
  assert.equal(grants.current(order, organization, "a").software, offer.software);
  const raw = JSON.stringify({ type: "refund.succeeded", business_id: businessId,
    timestamp: new Date().toISOString(), data: { payment_id: paymentId } });
  const time = String(Math.floor(Date.now() / 1000));
  const mac = createHmac("sha256", key).update("evt_1." + time + "." + raw).digest("base64");
  const headers = { "webhook-id": "evt_1", "webhook-timestamp": time, "webhook-signature": "v1," + mac };
  assert.throws(() => grants.hold(raw + " ", headers), /invalid_signature/);
  assert.ok(grants.current(order, organization, "a").ai);
  grants.hold(raw, new Headers(headers));
  assert.equal(grants.current(order, organization, "a"), null);

  t.mock.method(Date, "now", () => start + month + 1000);
  Object.assign(payment, { payment_id: "pay_2", charge_type: "renewal", checkout_session_id: null });
  Object.assign(payment.service_periods[0], { starts_at: ends_at, ends_at: new Date(start + 2 * month).toISOString() });
  for (const adjustment of [{ refund_status: "succeeded" }, { refunds: [{}] }, { disputes: [{}] }]) {
    Object.assign(payment, { refund_status: null, refunds: [], disputes: [] }, adjustment);
    await assert.rejects(grants.reconcile(payment.payment_id), /payment_review/);
    assert.equal(grants.current(order, organization, "a"), null);
  }
  Object.assign(payment, { payment_id: "pay_3", disputes: [] });
  await grants.reconcile(payment.payment_id);
  assert.ok(grants.current(order, organization, "a").ai);
});
