import test from "node:test";
import assert from "node:assert/strict";
import { plans } from "./catalog.mjs";
import { billing, paddleApi } from "./paddle.mjs";
import { fixture, config, id } from "./paddle-fixture.mjs";
for (const p of plans)
  test(p.name + " checkout, duplicate notification, adjustment", async () => {
    const { s, b, t, event, checkout } = fixture(p);
    assert.equal(await checkout(), t.checkout.url);
    assert.equal(s.current("buyer"), undefined);
    const args = event();
    assert.throws(() => b.accept(Buffer.from(" "), args[1]), /invalid_signature/);
    b.accept(...args);
    b.accept(...args);
    await b.drain();
    assert.equal(s.active("buyer").credits, p.allowance);
    assert.equal(s.get("SELECT count(*) n FROM ai_events").n, 1);
    b.accept(...event("adjustment.created", 2));
    assert.throws(() => s.active("buyer"));
  });
test("adjustment received before paid evidence survives", async () => {
  const { s, b, t, event, checkout } = fixture();
  await checkout();
  b.accept(...event("adjustment.created"));
  await b.reconcile(t.id);
  assert.equal(s.current("buyer").frozen, 1);
});
test("inconsistent totals get no grant and API environments cannot mix", async () => {
  const { s, b, t, checkout } = fixture();
  await checkout();
  t.details.totals.total = "1";
  await assert.rejects(b.reconcile(t.id), /payment_review/);
  assert.equal(s.current("buyer"), undefined);
  assert.throws(() => paddleApi("live", "pdl_sdbx_apikey_fixture"));
});
test("checkout can resume after reauthorization failure but never repeats uncertain dispatch", async () => {
  const { s, t } = fixture();
  let n = 0,
    transactions = 0;
  const b = billing(s, config, async (path) => {
    if (path === "/customers") return { id: t.customer_id, email: "buyer@example.org" };
    if (path.startsWith("/prices")) return t.items[0].price;
    transactions++;
    throw new Error("lost");
  });
  const attempt = () =>
    b.checkout("buyer", "buyer@example.org", "plus", async () => {
      if (++n === 2) throw new Error("revoked");
    });
  await assert.rejects(attempt(), /revoked/);
  await assert.rejects(attempt(), /lost/);
  await assert.rejects(attempt(), /checkout_in_review/);
  assert.equal(transactions, 1);
});
for (const failure of ["paddle_400", "timeout"])
  test("recover rejected change " + failure, async () => {
    const { s, t, checkout, b, sub } = fixture();
    await checkout();
    await b.reconcile(t.id);
    const adapter = billing(s, config, async (path, body, method) => {
      if (path.startsWith("/prices"))
        return {
          ...t.items[0].price,
          id: config.super.price,
          product_id: config.super.product,
          unit_price: { amount: "9900", currency_code: "USD" },
        };
      if (method === "PATCH") throw new Error(failure);
      return { ...sub, items: t.items };
    });
    await assert.rejects(
      adapter.manage("buyer", "change", "super", async () => {}),
      new RegExp(failure),
    );
    assert.equal(s.contract("buyer").nextPlan, null);
  });
test("portal validates the session before requesting a link", async () => {
  const { s, b, t, checkout } = fixture();
  await checkout();
  await b.reconcile(t.id);
  let calls = 0;
  const adapter = billing(s, config, async () => {
    calls++;
    throw new Error("unexpected");
  });
  await assert.rejects(
    adapter.manage("buyer", "portal", null, async () => {
      throw new Error("revoked");
    }),
    /revoked/,
  );
  assert.equal(calls, 0);
});
test("late original-price renewal retains the following plan change", async () => {
  const { s, b, t, checkout } = fixture();
  const start = Date.now() - 30 * 86400000 - 10000;
  t.billing_period = {
    starts_at: new Date(start).toISOString(),
    ends_at: new Date(start + 30 * 86400000).toISOString(),
  };
  await checkout();
  await b.reconcile(t.id);
  s.run("UPDATE ai_contracts SET nextPlan='super'");
  t.id = id("txn", 2);
  t.origin = "subscription_recurring";
  t.billing_period = {
    starts_at: t.billing_period.ends_at,
    ends_at: new Date(start + 60 * 86400000).toISOString(),
  };
  await b.reconcile(t.id);
  assert.equal(s.current("buyer").credits, 10000000);
  assert.equal(s.contract("buyer").nextPlan, "super");
});

for (const [kind, status] of [
  ["transaction.completed", "paid"],
  ["transaction.completed", "ready"],
  ["transaction.paid", "ready"],
  ["transaction.updated", "paid"],
]) {
  test(kind + " waits for completed readback from " + status + " and grants once", async (ctx) => {
    const { s, b, t, checkout, event } = fixture();
    ctx.after(() => s.db.close());
    await checkout();
    const receipt = event(kind);
    b.accept(...receipt);
    t.status = status;
    t.subscription_id = null;
    const before = Date.now();
    await b.drain();
    const first = () => s.get("SELECT state,attempts,nextAt FROM ai_events WHERE id=?", id("evt"));
    assert.equal(first().state, "queued");
    assert.equal(first().attempts, 1);
    assert.ok(first().nextAt > before);
    assert.equal(s.current("buyer"), undefined);
    s.run("UPDATE ai_events SET nextAt=?", Date.now() + 60000);
    b.accept(...receipt);
    await b.drain();
    assert.equal(first().attempts, 1);
    t.status = "completed";
    t.subscription_id = id("sub");
    s.run("UPDATE ai_events SET nextAt=0");
    await b.drain();
    assert.equal(first().state, "processed");
    assert.equal(s.active("buyer").credits, plans[0].allowance);
    b.accept(...event("transaction.completed", 2));
    await b.drain();
    assert.equal(s.get("SELECT count(*) n FROM ai_events WHERE state='processed'").n, 2);
    assert.equal(s.get("SELECT count(*) n FROM grants").n, 1);
  });
}

test("an outstanding payment failure does not require a completed transaction", async (ctx) => {
  const { s, b, t, checkout, event } = fixture();
  ctx.after(() => s.db.close());
  await checkout();
  t.status = "past_due";
  t.subscription_id = null;
  b.accept(...event("transaction.payment_failed"));
  await b.drain();
  assert.equal(s.get("SELECT state FROM ai_events").state, "processed");
  assert.equal(s.current("buyer"), undefined);
});
