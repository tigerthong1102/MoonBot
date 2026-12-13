import assert from "node:assert/strict";
import test from "node:test";
import { periods } from "./periods.mjs";
import { billing } from "./paddle.mjs";
import { config, fixture, id } from "./paddle-fixture.mjs";
import { checkoutView } from "./unpaid-checkout.mjs";

async function pending(t, patch = (row) => { row.status = "canceled"; }) {
  const f = fixture();
  const { s, t: row } = f;
  t.after(() => s.db.close());
  await f.checkout();
  Object.assign(row, { origin: "api", status: "ready", subscription_id: null, payments: [], adjustments: [] });
  const order = s.contract("buyer");
  const calls = [];
  const b = billing(s, config, async (path, body, method = "GET") => {
    calls.push([method, path, body]);
    if (method === "PATCH") await patch(row);
    return structuredClone(row);
  });
  const view = checkoutView(order);
  const cancel = (authorize = async () => {}) => b.cancelCheckout("buyer", view, authorize);
  return { ...f, b, calls, row, order, view, cancel };
}

for (const state of ["draft", "ready", "canceled"])
  test("release once after confirming unpaid Paddle status from " + state, async (t) => {
    const { s, b, cancel, calls, row, order, event } = await pending(t, (data) => {
      data.status = "canceled";
      throw Error("lost PATCH response");
    });
    row.status = state;
    if (state === "draft") delete row.adjustments;
    if (state === "ready") row.payments.push({ status: "error", captured_at: null });
    s.run("UPDATE ai_controls SET paused=1");
    await cancel();
    const path = "/transactions/" + row.id;
    const read = ["GET", path + "?include=adjustments", undefined];
    assert.deepEqual(calls, state === "canceled" ? [read] : [read, ["PATCH", path, { status: "canceled" }], read]);
    assert.equal(s.contract("buyer"), undefined);
    const old = s.contract("buyer", order.orderId);
    assert.equal(old.retired, 1);
    assert.equal(old.url, null);
    assert.equal(old.phase, "canceled");
    assert.equal(old.session, row.id);
    assert.equal(s.get("SELECT count(*) n FROM grants").n, 0);
    s.run("UPDATE ai_controls SET paused=0");
    const next = s.order("buyer", "super");
    for (const n of [1, 1, 2]) {
      b.accept(...event("transaction.canceled", n));
      await b.drain();
    }
    assert.equal(s.get("SELECT count(*) n FROM ai_events WHERE state='processed'").n, 2);
    assert.equal(s.get("SELECT count(*) n FROM ai_history WHERE action='cancel_checkout'").n, 1);
    await assert.rejects(cancel(), /subscription_changed/);
    assert.equal(s.contract("buyer").orderId, next.orderId);
  });

test("readback cannot release a different, paid, adjusted or in-flight transaction", async (t) => {
  const { s, cancel, calls, row, order } = await pending(t);
  const good = structuredClone(row);
  for (const patch of [
    { status: "past_due" }, { status: "billed" },
    { id: id("txn", 2) }, { customer_id: id("ctm", 2) }, { custom_data: { order: "other" } },
    { origin: "subscription_recurring" }, { collection_mode: "manual" }, { currency_code: "EUR" },
    { items: [{ ...good.items[0], quantity: 2 }] }, { items: [{ price: config.super, quantity: 1 }] },
    { subscription_id: id("sub") }, { payments: [{ status: "authorized" }] }, { payments: undefined },
    { payments: [{ status: "captured" }] }, { adjustments: [{}] }, { adjustments: null },
  ]) {
    Object.assign(row, good, patch);
    await assert.rejects(cancel(), /checkout_in_review/);
  }
  Object.assign(row, good);
  await assert.rejects(cancel(async () => { throw Error("signed_out"); }), /signed_out/);
  assert.ok(calls.every(([method]) => method === "GET"));
  assert.equal(s.contract("buyer").orderId, order.orderId);
});

test("keep reservation on an ambiguous cancellation or conflicting evidence", async (t) => {
  const { s, b, row, order, cancel, event } = await pending(t, () => { throw Error("timeout"); });
  await assert.rejects(cancel(), /checkout_in_review/);
  b.accept(...event("transaction.canceled"));
  await b.drain();
  assert.equal(s.get("SELECT attempts FROM ai_events").attempts, 1);
  row.status = "canceled";
  s.run("INSERT INTO ai_adjustment_holds VALUES(?,?)", row.id, "manual-review");
  await assert.rejects(b.reconcile(row.id), /checkout_in_review/);
  assert.equal(s.contract("buyer").orderId, order.orderId);
});

test("a payment completing during cancellation keeps its allowance and subscription", async (t) => {
  const { s, b, row, cancel } = await pending(t, (data) => {
    data.status = "completed";
    data.subscription_id = id("sub");
  });
  await assert.rejects(cancel(), /checkout_in_review/);
  const paid = billing(s, config, async (path) => path.startsWith("/transactions/") ? row :
    { id: id("sub"), customer_id: row.customer_id, status: "active", updated_at: new Date().toISOString() });
  await paid.reconcile(row.id);
  assert.equal(s.active("buyer").credits, 10000000);
  row.status = "canceled";
  row.subscription_id = null;
  await assert.rejects(b.reconcile(row.id), /payment_review/);
  assert.equal(s.active("buyer").credits, 10000000);
});

test("serialize buyer cancellation with resume, recheck the selection after authorization", async (t) => {
  const { cancel, b, row, event, calls, s } = await pending(t);
  await cancel(async () => {
    await assert.rejects(cancel(), /checkout_in_review/);
    await assert.rejects(b.checkout("buyer", "buyer@example.org", "plus", async () => {}), /checkout_in_review/);
    row.status = "canceled";
    b.accept(...event("transaction.updated"));
    await b.drain();
  });
  assert.ok(calls.every(([method]) => method === "GET"));
  assert.equal(s.contract("buyer"), undefined);
});

test("an unsent checkout is local, an unknown dispatch keeps the reservation until matched", async (t) => {
  const { s, b, checkout, t: row, event } = fixture();
  t.after(() => s.db.close());
  const local = s.order("buyer", "plus");
  await b.cancelCheckout("buyer", checkoutView(local), async () => {});
  await checkout();
  const order = s.contract("buyer");
  s.run("UPDATE orders SET session=NULL,url=NULL WHERE id=?", order.orderId);
  assert.equal(checkoutView(s.contract("buyer")), undefined);
  await assert.rejects(b.cancelCheckout("buyer", checkoutView(order), async () => {}), /subscription_changed/);
  Object.assign(row, { status: "canceled", origin: "api", payments: [], subscription_id: null });
  b.accept(...event("transaction.canceled"));
  await b.drain();
  assert.equal(s.get("SELECT attempts FROM ai_events").attempts, 1);
  assert.equal(s.contract("buyer").orderId, order.orderId);
  s.run("UPDATE orders SET session=?,url=? WHERE id=?", row.id, row.checkout.url, order.orderId);
  s.run("UPDATE ai_events SET nextAt=0");
  await b.drain();
  assert.equal(s.contract("buyer"), undefined);
});

test("a declined checkout URL is never opened or granted but the known draft can be canceled", async (t) => {
  const { s, b, t: row, checkout } = fixture();
  t.after(() => s.db.close());
  row.checkout.url = "https://old.example.org/checkout?_ptxn=" + row.id;
  await assert.rejects(checkout(), /checkout_domain/);
  const c = s.contract("buyer");
  assert.equal(c.session, row.id);
  assert.equal(c.url, null);
  await assert.rejects(checkout(), /checkout_in_review/);
  assert.equal(s.current("buyer"), undefined);
  Object.assign(row, { status: "canceled", origin: "api", subscription_id: null, payments: [] });
  await b.cancelCheckout("buyer", checkoutView(c), async () => {});
  assert.equal(s.contract("buyer"), undefined);
});

for (const status of ["paid", "completed"])
  test("cancellation remembers " + status + " even if a later read appears unpaid", async (ctx) => {
    const { s, cancel, row, order, calls } = await pending(ctx);
    row.status = status;
    await assert.rejects(cancel(), /checkout_in_review/);
    row.status = "ready";
    await assert.rejects(cancel(), /checkout_in_review/);
    assert.ok(calls.every(([method]) => method === "GET"));
    assert.equal(s.contract("buyer").orderId, order.orderId);
  });

test("a completed transaction with a declined URL needs manual reconciliation", async (ctx) => {
  const { s, b, t: row, checkout } = fixture();
  ctx.after(() => s.db.close());
  row.checkout.url = "https://old.example.org/checkout?_ptxn=" + row.id;
  await assert.rejects(checkout(), /checkout_domain/);
  await assert.rejects(b.reconcile(row.id), /payment_review/);
  assert.equal(s.current("buyer"), undefined);
  Object.assign(row, { status: "canceled", origin: "api", subscription_id: null, payments: [] });
  await assert.rejects(b.cancelCheckout("buyer", checkoutView(s.contract("buyer")), async () => {}), /checkout_in_review/);
});

test("a canceled readback contradicting completion goes to review without releasing the order", async (ctx) => {
  const { s, b, row, order, event } = await pending(ctx);
  row.status = "canceled";
  b.accept(...event("transaction.completed"));
  for (let i = 0; i < 16; i++) {
    s.run("UPDATE ai_events SET nextAt=0");
    await b.drain();
  }
  assert.equal(s.get("SELECT state FROM ai_events").state, "review");
  assert.equal(s.get("SELECT attempts FROM ai_events").attempts, 16);
  assert.equal(s.contract("buyer").orderId, order.orderId);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 0);
  assert.equal(s.get("SELECT count(*) n FROM ai_history WHERE action='cancel_checkout'").n, 0);
});

test("signed payment blocks competing cancellation before and after provider confirmation", async (ctx) => {
  const { s, b, row, order, event, cancel, calls } = await pending(ctx);
  await assert.rejects(cancel(async () => b.accept(...event("transaction.paid"))), /checkout_in_review/);
  assert.ok(calls.every(([method]) => method === "GET"));
  row.status = "canceled";
  await assert.rejects(b.reconcile(row.id), /checkout_in_review|payment_review/);
  assert.equal(s.contract("buyer").orderId, order.orderId);
});

test("a captured readback survives a stale draft and canceled response on the next attempt", async (ctx) => {
  const { s, b, row, order, event, cancel, checkout } = await pending(ctx);
  row.status = "paid";
  b.accept(...event("transaction.updated"));
  await b.drain();
  row.status = "ready";
  await assert.rejects(checkout(), /checkout_in_review/);
  await assert.rejects(cancel(), /checkout_in_review/);
  row.status = "canceled";
  s.run("UPDATE ai_events SET nextAt=0");
  await b.drain();
  assert.equal(s.get("SELECT attempts FROM ai_events").attempts, 2);
  assert.equal(s.contract("buyer").orderId, order.orderId);
});

for (const status of ["paid", "completed"])
  test("a signed transaction update holds " + status + " before the first read", async (ctx) => {
    const { s, b, row, event, cancel, checkout, order } = await pending(ctx);
    b.accept(...event("transaction.updated", 1, status));
    await assert.rejects(checkout(), /checkout_in_review/);
    await b.drain();
    assert.equal(s.get("SELECT attempts FROM ai_events").attempts, 1);
    row.status = "canceled";
    await assert.rejects(cancel(), /checkout_in_review/);
    assert.equal(s.contract("buyer").orderId, order.orderId);
    assert.equal(s.get("SELECT count(*) n FROM grants").n, 0);
  });

test("upgrade surfaces a previously processed payment for a still pending order exactly once", async (ctx) => {
  const { s, b, event, order } = await pending(ctx);
  b.accept(...event("transaction.completed"));
  b.accept(...event("transaction.updated", 2));
  s.run("UPDATE ai_events SET state='processed'");
  s.run("DROP TABLE ai_payment_observations");
  const upgraded = periods(s.ledger, "sandbox");
  assert.equal(upgraded.get("SELECT state FROM ai_events WHERE id=?", id("evt")).state, "review");
  assert.equal(upgraded.get("SELECT state FROM ai_events WHERE id=?", id("evt", 2)).state, "processed");
  assert.equal(upgraded.contract("buyer").orderId, order.orderId);
  assert.equal(upgraded.get("SELECT count(*) n FROM grants").n, 0);
  upgraded.run("UPDATE ai_events SET state='retry' WHERE id=?", id("evt"));
  periods(s.ledger, "sandbox");
  await b.drain();
  assert.equal(s.get("SELECT state FROM ai_events WHERE id=?", id("evt")).state, "review");
  assert.equal(s.get("SELECT attempts FROM ai_events WHERE id=?", id("evt")).attempts, 1);
});
