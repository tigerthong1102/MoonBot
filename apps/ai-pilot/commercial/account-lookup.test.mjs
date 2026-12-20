import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import { accountServer } from "./account.mjs";
import { periods } from "./periods.mjs";
import { applyPaidUpgrade } from "./upgrade-allowance.mjs";

async function setup(t, store) {
  const { s, ai } = inferenceFixture(store);
  const origin = "https://stage.example.org";
  const server = accountServer(s, { admin: "admin", owners: ["a", "b", "c"], origin }, {}, ai, {
    verifyOTP: async (email) => ({ accountToken: email }),
    me: async (email) => ({ id: email.split("@")[0], email }),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    s.db.close();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  async function sign(id) {
    let cookie = "",
      view;
    const post = (path, data = {}) =>
      fetch(base + path, {
        method: "POST",
        headers: { cookie, origin, "Content-Type": "application/json" },
        body: JSON.stringify({ view, ...data }),
      });
    cookie = (await post("/login", { email: id + "@example.org" })).headers.get("set-cookie").split(";")[0];
    view = (await (await post("/account")).json()).view;
    return (params = {}) => post("/admin", params);
  }
  const admin = await sign("admin");
  async function find(field, value, cursor) {
    const response = await admin({ action: "lookup", field, value, cursor });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  }
  return { s, admin, find, sign, base, ai };
}

test("admin receipts show each upgrade payment after credit and restore the full price on renewal", async t => {
  const store = periods(new Ledger(":memory:"), "sandbox", { commercial: true });
  const { s, find } = await setup(t, store);
  const day = 86400000;
  const start = Date.now() - 3 * day;
  const subscription = "dodo:sub_buyer";
  s.ledger.issue("a");
  const { orderId } = s.order("a", "starter");
  s.run("UPDATE ai_customers SET customer='dodo:cus_buyer' WHERE owner='a'");
  s.run("UPDATE orders SET session='dodo:pay_original' WHERE id=?", orderId);
  const first = s.grant(s.contract("a"), {
    payment: "dodo:pay_original", subscription, plan: "starter",
    start, end: start + 30 * day, tax: 100, fee: null, invoice: null,
  });
  s.run("UPDATE ai_contracts SET state='active',renew=1 WHERE orderId=?", orderId);
  const second = applyPaidUpgrade(s, {
    grantId: first, payment: "dodo:pay_plus", subscription, plan: "plus",
    amount: 1033, tax: 103, start: start + day, end: start + 31 * day,
  });
  const upgrade = {
    grantId: second, payment: "dodo:pay_pro", subscription, plan: "pro",
    amount: 3107, tax: 311, start: start + 2 * day, end: start + 32 * day,
  };
  applyPaidUpgrade(s, upgrade);
  applyPaidUpgrade(s, upgrade);
  s.grant(s.contract("a"), {
    payment: "dodo:pay_renewal", subscription, plan: "pro",
    start: upgrade.end, end: upgrade.end + 30 * day, tax: 500, fee: null, invoice: null,
  });
  s.run("INSERT INTO ai_retained VALUES('dodo:pay_plus',900,90,'partial','evidence',NULL)");
  const { rows } = await find("subscription", subscription);
  assert.deepEqual(rows.map(row => [row.payment, row.amount, row.tax, row.subtotal, row.retainedTax, row.current]), [
    ["dodo:pay_renewal", 5000, 500, null, null, false],
    ["dodo:pay_pro", 3107, 311, null, null, true],
    ["dodo:pay_plus", 1033, 103, 900, 90, false],
    ["dodo:pay_original", 1000, 100, null, null, false],
  ]);
  assert.deepEqual((await find("payment", upgrade.payment)).rows, [rows[1]]);
  assert.deepEqual((await find("current")).rows, [rows[1]]);
  assert.equal(rows[1].name, "StartupBot Pro");
  assert.equal(rows[1].credits, 40000000);
  assert.doesNotMatch(JSON.stringify(rows), /previousGrantId|carryUsed|previousEnd|evidence/);
});

test("the administrator can find a low-usage invoice outside the 200 highest cost periods", async (t) => {
  const { s, admin, find, sign, base } = await setup(t);
  const b = s.current("b"),
    a = s.current("a");
  for (let i = 1; i <= 211; i++) {
    s.run(
      "INSERT INTO grants(id,payment,owner,orderId,start,end,credits,spent) VALUES(?,?,'a',?,?,?,?,?)",
      "old-" + i,
      "pay-" + i,
      a.orderId,
      a.start - i * 1000,
      a.start - (i - 1) * 1000,
      10000000,
      i + 1000,
    );
    s.run("INSERT INTO ai_periods(grantId,plan,invoice) VALUES(?,'plus',?)", "old-" + i, "INV-" + i);
  }
  s.run("UPDATE ai_periods SET invoice='INV-LOW',plan='super' WHERE grantId=?", b.id);
  s.run("UPDATE grants SET credits=70000000,spent=800 WHERE id=?", b.id);
  s.run("INSERT INTO requests(id,owner,fingerprint,state,created) VALUES('r','b','private-text','held',1)");
  s.run("INSERT INTO allocations(owner,request,grantId,held) VALUES('b','r',?,300)", b.id);
  s.run(
    "INSERT INTO ai_keys(grantId,state,hash,sealed) VALUES(?,'ready','display-id',?)",
    b.id,
    Buffer.from("private-key"),
  );
  s.run("INSERT INTO ai_controls(scope,paused) VALUES('owner:b',1)");
  const dashboard = await (await admin()).json();
  assert.equal(dashboard.accounts.length, 200);
  assert.ok(dashboard.accounts.every((row) => row.owner !== "b"));
  const buyer = await sign("b");
  assert.equal((await buyer({ action: "lookup", field: "invoice", value: "INV-LOW" })).status, 403);
  const page = await find("invoice", "INV-LOW");
  assert.equal(page.rows.length, 1);
  const [item] = page.rows;
  assert.equal(item.owner, "b");
  assert.equal(item.name, "StartupBot Super");
  assert.equal(item.amount, 9900);
  assert.equal(item.used, 500);
  assert.equal(item.pending, 300);
  assert.equal(item.remaining, 69999200);
  assert.equal(item.paused, 1);
  assert.equal(item.current, true);
  assert.equal(item.hash, "display-id");
  assert.doesNotMatch(JSON.stringify(page), /sealed|session|private-|fingerprint|url|token|workspace/i);
  for (const [field, value] of [
    ["payment", "b"],
    ["subscription", "b"],
    ["order", b.orderId],
    ["owner", "b"],
  ])
    assert.deepEqual(await find(field, value), page);
  assert.deepEqual((await find("invoice", "INV-%")).rows, []);
  assert.equal((await fetch(base + "/account-lookup-ui.js")).status, 200);
  assert.deepEqual((await admin().then((r) => r.json())).totals, dashboard.totals);

  let cursor;
  const payments = [];
  do {
    const result = await find("owner", "a", cursor);
    assert.ok(result.rows.length <= 20);
    assert.ok(result.rows.every((row) => row.owner === "a"));
    payments.push(...result.rows.map((row) => row.payment));
    cursor = result.next;
  } while (cursor && payments.length < 220);
  assert.deepEqual(payments, ["a", ...Array.from({ length: 211 }, (_, i) => "pay-" + (i + 1))]);
});

test("admin lookup rejects malformed selectors and distinguishes an unpaid order from a paid period", async (t) => {
  const { s, find, admin } = await setup(t);
  for (const override of [
    { field: "constructor" },
    { value: "a\u0000b" },
    { value: " " },
    { value: [] },
    { value: "a".repeat(257) },
    { cursor: {} },
    { cursor: { at: 0, order: [] } },
  ]) {
    const r = await admin({ action: "lookup", field: "owner", value: "a", ...override });
    assert.equal(r.status, 400);
  }
  s.ledger.issue("unpaid");
  const order = s.order("unpaid", "plus");
  const [row] = (await find("order", order.orderId)).rows;
  assert.equal(row.state, "pending");
  assert.equal(row.current, false);
  assert.equal(row.used, null);
  assert.equal(row.remaining, null);
  assert.equal(row.payment, null);
});

test("order currency stays independent from the AI budget and a new period does not shift older pages", async (t) => {
  const { s, find } = await setup(t);
  s.ledger.issue("local");
  const local = s.order("local", "plus", 1, null, 49000);
  const [price] = (await find("order", local.orderId)).rows;
  assert.equal(price.currency, "VND");
  assert.equal(price.amount, 49000);
  const a = s.current("a");
  for (let i = 1; i <= 20; i++) {
    s.run(
      "INSERT INTO grants(id,payment,owner,orderId,start,end,credits) VALUES(?,?,'a',?,?,?,?)",
      "prior-" + i,
      "payment-" + i,
      a.orderId,
      a.start - i * 1000,
      a.start - (i - 1) * 1000,
      10000000,
    );
    s.run("INSERT INTO ai_periods(grantId,plan,invoice) VALUES(?,'plus',?)", "prior-" + i, "prior-" + i);
  }
  const first = await find("owner", "a");
  assert.equal(first.rows.length, 20);
  s.run(
    "INSERT INTO grants(id,payment,owner,orderId,start,end,credits) VALUES('renewal','new','a',?,?,?,?)",
    a.orderId,
    a.end,
    a.end + 1000,
    10000000,
  );
  s.run("INSERT INTO ai_periods(grantId,plan) VALUES('renewal','plus')");
  const last = await find("owner", "a", first.next);
  assert.deepEqual(
    last.rows.map((r) => r.payment),
    ["payment-20"],
  );
  assert.equal(last.next, null);
});

test("founder reviews the oldest commissions, including ties, against the displayed amounts", async (t) => {
  const { s, admin, sign, base } = await setup(t);
  const list = { action: "commissionQueue", state: "pending" };
  const buyer = await sign("b");
  assert.equal((await buyer(list)).status, 403);
  assert.equal((await fetch(base + "/commission-ui.js")).status, 200);
  const now = Date.now();
  for (let i = 0; i < 109; i++)
    s.run("INSERT INTO ai_commissions VALUES(?, 'a', 1, 1900, 190, 'pending', ?, NULL)",
      "txn_" + i, i === 0 ? now - 100 : i === 1 ? now + 86400000 : now);
  const page = async (cursor) => {
    const result = await admin({ ...list, cursor });
    assert.equal(result.status, 200);
    return result.json();
  };
  const first = await page();
  assert.equal(first.rows.length, 25);
  assert.equal(first.rows[0].payment, "txn_0");
  assert.equal((await admin({ ...list, state: "approved", cursor: first.next })).status, 409);
  assert.equal((await admin({ ...list, state: "unknown" })).status, 409);
  const approve = { action: "approve", subject: "txn_0", reviewed: true, confirm: "approve:txn_0" };
  assert.equal((await admin(approve)).status, 409);
  const expected = first.rows[0];
  s.run("UPDATE ai_commissions SET eligible=1000,amount=100 WHERE payment='txn_0'");
  assert.equal((await (await admin({ ...approve, expected })).json()).error, "commission_changed");
  assert.equal((await admin({ ...approve, expected: (await page()).rows[0] })).status, 200);
  const all = [...first.rows];
  let cursor = first.next;
  while (cursor) {
    const next = await page(cursor);
    all.push(...next.rows);
    cursor = next.next;
    assert.ok(all.length <= 109);
  }
  assert.equal(new Set(all.map(r => r.payment)).size, 109);
  assert.equal(all.at(-1).payment, "txn_1");
  assert.ok(all.at(-1).releaseAt > first.now);
  const approved = await (await admin({ ...list, state: "approved" })).json();
  assert.deepEqual(approved.rows.map(r => [r.payment, r.amount]), [["txn_0", 100]]);
});

test("the admin can reconcile an exact OpenRouter name without exposing credentials", async (t) => {
  const { s, admin, find, sign, ai } = await setup(t);
  s.funding = ai.fundingGuard;
  await ai.activate();
  const key = s.get("SELECT name FROM ai_keys");
  const { rows } = await find("providerName", key.name);
  assert.equal(rows.length, 1);
  assert.equal((await find("owner", rows[0].owner)).rows[0].providerName, key.name);
  assert.equal((await find("providerName", key.name.slice(0, 10))).rows.length, 0);
  const read = { action: "providerUsage", name: key.name };
  const customer = await sign(rows[0].owner);
  assert.equal((await customer(read)).status, 403);
  const response = await admin(read);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const { at, ...usage } = await response.json();
  assert.ok(Number.isSafeInteger(at));
  assert.deepEqual(usage, { disabled: false, matches: true, limit: 200000, used: 0 });
});

test("the current period list includes customers awaiting a key and omits future and expired periods", async (t) => {
  const { s, admin, sign, ai } = await setup(t);
  s.funding = ai.fundingGuard;
  const request = { action: "lookup", field: "current" };
  assert.equal((await (await sign("a"))(request)).status, 403);
  assert.equal((await admin({ ...request, value: "ignored" })).status, 400);
  const list = async () => (await (await admin(request)).json()).rows;
  assert.equal((await list()).length, 3);
  s.run("UPDATE grants SET end=? WHERE owner='a'", Date.now() - 1);
  s.run("UPDATE grants SET start=? WHERE owner='b'", Date.now() + 60000);
  assert.deepEqual(
    (await list()).map((row) => row.owner),
    ["c"],
  );
  await ai.activate();
  const [record] = await list();
  assert.equal(record.provisioning, "ready");
  assert.equal(record.providerLimit, 200000);
  assert.equal(record.week.limit, 3500000);
  assert.equal(record.week.nextAt, record.start + 7 * 86400000);
  assert.doesNotMatch(JSON.stringify(record), /fixture-secret|sealed|workspace/i);
});
