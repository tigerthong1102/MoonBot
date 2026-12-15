import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { inferenceFixture } from "./inference-fixture.mjs";
import { accountServer } from "./account.mjs";

async function setup(t) {
  const { s, ai } = inferenceFixture();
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
  return { s, admin, find, sign, base };
}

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
