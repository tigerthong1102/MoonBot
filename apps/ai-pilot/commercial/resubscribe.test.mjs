import test from "node:test";
import assert from "node:assert/strict";
import { fixture, id } from "./paddle-fixture.mjs";
import { periods } from "./periods.mjs";

test("only after confirmed end, new checkout binds a distinct subscription, old events stay historical", async () => {
  const { s, t, b, sub, checkout, event } = fixture();
  s.ledger.issue("partner");
  s.referrals.attribute("buyer", s.referrals.code("partner"));
  const start = Date.now() - 32 * 86400000;
  t.billing_period = {
    starts_at: new Date(start).toISOString(),
    ends_at: new Date(start + 30 * 86400000).toISOString(),
  };
  await checkout();
  await b.reconcile(t.id);
  const old = s.contract("buyer");
  const original = structuredClone(t);
  assert.equal(s.current("buyer"), undefined);
  await assert.rejects(checkout(), /checkout_in_review/);
  sub.status = "past_due";
  await b.refresh(old);
  await assert.rejects(checkout(), /checkout_in_review/);
  sub.status = "canceled";
  await b.refresh(old);
  sub.status = "active";
  await assert.rejects(checkout(), /subscription_changed/);
  sub.status = "canceled";
  await b.refresh(old);
  t.id = id("txn", 2);
  t.checkout = { url: original.checkout.url.replace(original.id, t.id) };
  t.subscription_id = id("sub", 2);
  t.billing_period = {
    starts_at: new Date(Date.now() - 1000).toISOString(),
    ends_at: new Date(Date.now() + 30 * 86400000).toISOString(),
  };
  await checkout();
  assert.equal(s.contract("buyer", old.orderId).retired, 1);
  assert.equal(s.current("buyer"), undefined);
  sub.id = t.subscription_id;
  sub.status = "active";
  await b.reconcile(t.id);
  const current = s.active("buyer");
  assert.notEqual(current.orderId, old.orderId);
  assert.equal(current.credits, 15000000);
  assert.equal(s.get("SELECT count(*) n FROM ai_commissions").n, 1);
  Object.assign(t, original);
  sub.id = original.subscription_id;
  sub.status = "canceled";
  await b.reconcile(t.id);
  b.accept(...event("adjustment.created"));
  assert.equal(s.active("buyer").id, current.id);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 2);
  assert.equal(s.get("SELECT state FROM ai_commissions").state, "withheld");
});
test("scheduled cancellation keeps rights, new contract cannot overlap", async () => {
  const { s, b, t, sub, checkout } = fixture();
  await checkout();
  sub.scheduled_change = { action: "cancel" };
  await b.reconcile(t.id);
  assert.equal(s.active("buyer").renew, 0);
  assert.equal(s.restartable(s.contract("buyer")), false);
  await assert.rejects(checkout());
});
test("legacy contract upgrade is repeatable and preserves the active order and grant", async () => {
  const { s, b, t, checkout } = fixture();
  await checkout();
  await b.reconcile(t.id);
  const before = s.current("buyer");
  s.db.exec(`DROP INDEX current_contract;
 ALTER TABLE ai_contracts DROP COLUMN retired;
 ALTER TABLE ai_contracts DROP COLUMN revision;
 CREATE UNIQUE INDEX legacy_owner ON ai_contracts(owner);`);
  for (let i = 0; i < 2; i++) {
    const next = periods(s.ledger, "sandbox");
    assert.equal(next.active("buyer").id, before.id);
    assert.equal(next.contract("buyer").revision, 1);
    assert.equal(next.contract("buyer").retired, 0);
    assert.equal(next.contract("buyer").subscription, t.subscription_id);
  }
});
