import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { dollarFixture } from "./deployment-fixture.mjs";
import { acceptance } from "./dollar-acceptance.mjs";
import { id } from "./paddle-fixture.mjs";

async function trial(t) {
  const { c, env, live, http, product, price, rate } = await dollarFixture(t);
  const transaction = id("txn"), customer = id("ctm"), notification = id("ntf");
  Object.assign(c.acceptance, { transaction, customer });
  writeFileSync(env.AI_CONFIG, JSON.stringify(c));
  const path = "/checkout?_ptxn=" + transaction;
  const sums = { total: "100", subtotal: "92", tax: "8", discount: "0" };
  const totals = { ...sums, balance: "100", grand_total: "100", credit: "0", credit_to_balance: "0", currency_code: "USD" };
  const line = { price_id: price, quantity: 1, product: { id: product }, totals: sums };
  const row = {
    id: transaction, customer_id: customer, collection_mode: "automatic", currency_code: "USD",
    status: "ready", billing_period: null, subscription_id: null, discount_id: null,
    checkout: { url: c.origin + path }, items: [{ price: rate, quantity: 1 }], payments: [],
    details: { totals, line_items: [line] },
  };
  const now = new Date().toISOString();
  const event = {
    event_id: id("evt"), notification_id: notification, event_type: "transaction.completed", occurred_at: now,
    data: { id: transaction, customer_id: customer, status: "completed" },
  };
  const notice = {
    id: notification, type: event.event_type, notification_setting_id: c.notification, status: "delivered",
    origin: "event", delivered_at: now, payload: event,
  };
  const tx = "/transactions/" + transaction;
  live[tx + "?include=adjustments"] = row;
  live["/notifications/" + notification] = notice;
  const invoice = live[tx + "/invoice"] = { url: "https://invoice.example.org/private.pdf?temporary=example" };
  const file = env.AI_CONFIG + "." + transaction + ".receipt";
  function paid() {
    row.status = "completed";
    row.invoice_number = "INV-TEST";
    totals.balance = "0";
    row.details.adjusted_totals = { total: "100", grand_total: "100", currency_code: "USD" };
    row.payments = [{ status: "captured", amount: "100", captured_at: now }];
  }
  const run = (command) => acceptance(command, env, http);
  return { path, file, run, event, notice, row, paid, invoice, c, env, line, live };
}

test("a private dollar checkout acknowledges a signed delivery before provider reconciliation and persists only references", async (t) => {
  const { path, file, run, event, row, paid, env } = await trial(t);
  const verify = () => run("verify");
  await assert.rejects(verify(), /dollar_receipt_missing/);
  const server = await run("serve-1-usd");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const send = async (data, key = env.PADDLE_WEBHOOK_SECRET) => {
    const body = JSON.stringify(data);
    const ts = Math.floor(Date.now() / 1000);
    const sign = createHmac("sha256", key).update(ts + ":" + body).digest("hex");
    return (await fetch(origin + "/webhooks/paddle", {
      method: "POST", body, headers: { "Paddle-Signature": "ts=" + ts + ";h1=" + sign },
    })).status;
  };
  for (const other of ["/", "/admin", "/checkout", path + "&discount=other", path + "1"])
    assert.equal((await fetch(origin + other)).status, 404);
  const page = await fetch(origin + path);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const html = await page.text();
  assert.match(html, /Paddle.Initialize/);
  assert.doesNotMatch(html, /sandbox|pdl_|ctm_/);
  row.currency_code = "EUR";
  assert.equal((await fetch(origin + path)).status, 503);
  row.currency_code = "USD";
  paid();
  assert.equal(await send(event, "wrong"), 401);
  assert.notEqual(await send({ ...event, data: { ...event.data, id: id("txn", 8) } }), 200);
  for (const type of ["transaction.updated", "transaction.payment_failed", "transaction.past_due"])
    assert.equal(await send({ ...event, event_type: type }), 200);
  assert.equal(existsSync(file), false);
  assert.deepEqual(await Promise.all([send(event), send(event)]), [200, 200]);
  assert.equal(await send({ ...event, notification_id: id("ntf", 9) }), 200);
  assert.notEqual(await send({ ...event, event_id: id("evt", 9) }), 200);
  assert.deepEqual(JSON.parse(readFileSync(file)), { event: event.event_id, notification: event.notification_id });
  assert.equal((await fetch(origin + path)).status, 410);
  await assert.rejects(run("serve-1-usd"), /dollar_already_received/);
  assert.deepEqual(await verify(), {
    currency: "USD", capturedCents: 100, taxCents: 8, recurring: false,
    invoiceLinkAvailable: true, notificationDelivered: true, notificationOrigin: "event", entitlementGranted: false, commercialGo: false,
  });
});

test("no checkout for a different amount, customer, checkout URL, price or an existing collection", async (t) => {
  const { run, row, line, c, env } = await trial(t);
  const serve = () => run("serve-1-usd");
  for (const [object, key, bad] of [
    [row, "id", id("txn", 2)], [row, "customer_id", id("ctm", 3)], [row, "status", "paid"],
    [row, "discount_id", "dsc"], [row, "subscription_id", id("sub")], [row, "billing_period", {}],
    [row, "checkout", { url: c.origin + "/checkout" }], [row, "payments", [{}]],
    [line, "price_id", c.plus.price], [line, "quantity", 2], [line.product, "id", c.plus.product],
    [row.details.totals, "credit", "1"], [row.details.totals, "tax", "10"], [row.details.totals, "grand_total", "101"],
    [row.details, "line_items", [line, line]], [row.items[0].price, "billing_cycle", {}],
  ]) {
    const saved = object[key];
    object[key] = bad;
    await assert.rejects(serve(), /dollar_|acceptance_price/);
    object[key] = saved;
  }
  await assert.rejects(run("serve"), /dollar_command/);
  env.PADDLE_ENVIRONMENT = "sandbox";
  await assert.rejects(serve(), /live_only/);
});

test("a stale receipt cannot certify a reversed, pending, wrong or duplicate capture", async (t) => {
  const { run, file, event, notice, row, invoice, paid } = await trial(t);
  const verify = () => run("verify");
  writeFileSync(file, JSON.stringify({ notification: event.notification_id, event: event.event_id }));
  await assert.rejects(verify(), /dollar_state/);
  paid();
  const capture = row.payments[0];
  for (const [object, key, bad] of [
    [notice, "status", "failed"], [notice, "origin", "simulation"], [notice, "notification_setting_id", id("ntfset", 9)],
    [event, "event_id", id("evt", 2)], [event.data, "customer_id", id("ctm", 2)], [event.data, "status", "paid"],
    [row, "adjustments", [{ action: "refund" }]], [row.details.adjusted_totals, "total", "90"],
    [row, "payments", [capture, capture]], [row, "payments", []], [capture, "amount", "99"], [capture, "status", "pending"],
    [row, "invoice_number", null], [invoice, "url", "not a link"],
  ]) {
    const saved = object[key];
    object[key] = bad;
    await assert.rejects(verify(), /dollar_/);
    object[key] = saved;
  }
});

test("a delayed webhook is recoverable without a second checkout even after retiring the pilot price", async (t) => {
  const { run, file, row, path, event, env, paid, live, notice } = await trial(t);
  paid();
  await assert.rejects(run("serve-1-usd"), /dollar_state/);
  row.items[0].price.status = "archived";
  live["/client-tokens?status=active"] = [];
  const server = await run("receive-only");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  assert.equal((await fetch(origin + path)).status, 404);
  const body = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", env.PADDLE_WEBHOOK_SECRET).update(ts + ":" + body).digest("hex");
  const response = await fetch(origin + "/webhooks/paddle", {
    method: "POST", body, headers: { "Paddle-Signature": "ts=" + ts + ";h1=" + sig },
  });
  assert.equal(response.status, 200);
  assert.ok(existsSync(file));
  assert.equal((await run("verify")).capturedCents, 100);
  notice.origin = "replay";
  assert.equal((await run("verify")).notificationOrigin, "replay");
  row.adjustments = [{ action: "refund" }];
  await assert.rejects(run("verify"), /dollar_state/);
});

test("a replay can confirm an interrupted acknowledgment without replacing the first receipt or reopening checkout", async (t) => {
  const { run, file, row, event, env, paid, live, notice } = await trial(t);
  paid();
  const server = await run("receive-only");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const send = async (payload) => {
    const body = JSON.stringify(payload);
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac("sha256", env.PADDLE_WEBHOOK_SECRET).update(ts + ":" + body).digest("hex");
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/webhooks/paddle", {
      method: "POST", body, headers: { "Paddle-Signature": "ts=" + ts + ";h1=" + sig },
    });
    return response.status;
  };
  assert.equal(await send(event), 200);
  const original = readFileSync(file, "utf8");
  const replay = (n) => {
    const next = id("ntf", n);
    const payload = { ...event, data: { ...event.data }, notification_id: next };
    const attempt = { ...notice, id: next, origin: "replay", payload };
    live["/notifications/" + next] = attempt;
    return attempt;
  };
  const interrupted = replay(3), delivered = replay(4);
  for (const attempt of [notice, interrupted]) {
    attempt.status = "failed";
    attempt.delivered_at = null;
  }
  const verify = () => run("verify");
  await assert.rejects(verify(), /dollar_delivery/);
  assert.equal(await send(interrupted.payload), 200);
  await assert.rejects(verify(), /dollar_delivery/);
  assert.deepEqual(await Promise.all([send(delivered.payload), send(delivered.payload)]), [200, 200]);
  assert.equal(readFileSync(file, "utf8"), original);
  await assert.rejects(run("serve-1-usd"), /dollar_already_received/);
  const stored = file + ".replay-" + delivered.id;
  assert.deepEqual(JSON.parse(readFileSync(stored, "utf8")), { event: event.event_id, notification: delivered.id });
  notice.status = "needs_retry";
  await assert.rejects(verify(), /dollar_delivery/);
  notice.status = "failed";
  const result = await verify();
  assert.equal(result.notificationOrigin, "replay");
  assert.equal(result.capturedCents, 100);
  assert.equal(result.entitlementGranted, false);
  assert.equal(result.commercialGo, false);
  for (const [object, key, bad] of [
    [notice, "notification_setting_id", id("ntfset", 6)], [notice.payload, "event_id", id("evt", 6)],
    [delivered, "origin", "event"], [delivered, "status", "needs_retry"], [delivered, "delivered_at", null],
    [delivered, "notification_setting_id", id("ntfset", 8)], [delivered.payload, "event_id", id("evt", 8)],
    [delivered.payload, "notification_id", event.notification_id], [delivered.payload.data, "id", id("txn", 8)],
    [row, "adjustments", [{ action: "refund" }]], [row, "payments", []],
  ]) {
    const saved = object[key];
    object[key] = bad;
    await assert.rejects(verify(), /dollar_/);
    object[key] = saved;
  }
  assert.deepEqual(await verify(), result);
});
