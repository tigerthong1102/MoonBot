import test from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../ledger.mjs";
import { periods } from "./periods.mjs";
import { payosBilling } from "./payos.mjs";
import { payosVerifier } from "./runtime.mjs";

const origin = "https://stage.example.org";
const prices = { plus: 42000, super: 0, ultra: 600000 };
const buy = { plan: "plus", amount: prices.plus, revision: 1, version: 1 };
const authorize = async () => {};
function setup(t) {
  const s = periods(new Ledger(":memory:"), "sandbox");
  t.after(() => s.db.close());
  for (const id of ["a", "b", "c"]) s.ledger.issue(id);
  s.run("UPDATE ai_controls SET paused=0");
  s.referrals.attribute("a", s.referrals.code("b"));
  const sent = [];
  const api = {
    async create(order) {
      sent.push(order);
      return { ...order, paymentLinkId: "a".repeat(32), currency: "VND" };
    },
    async get(code) {
      return {
        orderCode: code,
        id: "a".repeat(32),
        amount: prices.plus,
        amountPaid: prices.plus,
        amountRemaining: 0,
        status: "PAID",
        transactions: [{ reference: "receipt", amount: prices.plus }],
      };
    },
    verifyWebhook(n) {
      return n;
    },
  };
  const vn = payosBilling(s, { origin, api, beforeSale: authorize, allowedOwners: ["a", "b"] });
  const notice = () => ({
    orderCode: sent[0].orderCode,
    amount: prices.plus,
    paymentLinkId: "a".repeat(32),
    reference: "receipt",
  });
  return { s, vn, api, sent, notice };
}

test("VND prices opt in per plan, pin catalog and reject stale snapshots and client amounts", async (t) => {
  const { s, vn, sent } = setup(t);
  assert.equal(vn.view("a"), undefined);
  assert.equal(vn.rates().version, 0);
  for (const plus of [1, 2000.3, "50000", 1e10])
    assert.throws(() => vn.publish("admin", 0, 1, { ...prices, plus }), /invalid_vnd/);
  vn.publish("admin", 0, 1, prices);
  assert.throws(() => vn.publish("admin", 0, 1, prices), /stale_catalog/);
  assert.equal(vn.view("c"), undefined);
  await assert.rejects(vn.checkout("c", buy, authorize), /disabled/);
  for (const patch of [{ amount: 2000 }, { version: 0 }, { revision: 2 }, { plan: "super" }, { amount: 0 }])
    await assert.rejects(vn.checkout("a", { ...buy, ...patch }, authorize));
  s.catalog.publish("admin", 1, s.catalog.read().plans);
  assert.equal(vn.view("a"), undefined);
  await assert.rejects(vn.checkout("a", buy, authorize), /stale_catalog/);
  assert.equal(sent.length, 0);
  vn.publish("admin", 1, 2, prices);
  assert.equal(vn.view("a").version, 2);
  assert.equal(s.catalog.read().plans[0].amount, 1900);
});

test("one verified payment grants one prepaid period at the held price and pinned allowance", async (t) => {
  const { s, vn, sent, notice } = setup(t);
  vn.publish("admin", 0, 1, prices);
  const results = await Promise.allSettled([vn.checkout("a", buy, authorize), vn.checkout("a", buy, authorize)]);
  assert.equal(results.filter((x) => x.value?.url?.startsWith("https://pay.payos.vn/web/")).length, 1);
  assert.equal(sent.length, 1);
  const { orderCode } = notice();
  assert.deepEqual(vn.view("a").pending, { plan: "plus", amount: prices.plus, orderCode });
  assert.throws(() => s.order("a", "plus"), /checkout_in_review/);
  await assert.rejects(vn.checkout("b", { orderCode }, authorize), /review/);
  vn.publish("admin", 1, 1, { ...prices, plus: 50000 });
  assert.equal(s.current("a"), undefined);
  await Promise.all([vn.webhook(notice()), vn.webhook(notice()), vn.checkout("a", { orderCode }, authorize)]);
  assert.equal(s.contract("a").renew, 0);
  assert.equal(s.contract("a").currency, "VND");
  assert.equal(vn.view("a").prepaid, true);
  assert.equal(s.active("a").credits, 15000000);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 1);
  assert.equal(s.get("SELECT count(*) n FROM ai_commissions").n, 0);
  assert.equal(vn.summary()[0].vnd, prices.plus);
  await assert.rejects(vn.webhook({ ...notice(), reference: "other" }), /review/);
  s.run("UPDATE grants SET end=?", Date.now() - 1);
  assert.equal(vn.view("a").prices.plus, 50000);
  assert.equal(s.contract("a"), undefined);
  await vn.webhook(notice());
  assert.equal(s.current("a"), undefined);
});

test("ambiguous creation, unrelated or partial transfers cannot unlock AI or cause a second POST", async (t) => {
  const { s, vn, sent, api, notice } = setup(t);
  vn.publish("admin", 0, 1, prices);
  api.create = async (order) => {
    sent.push(order);
    throw Error("lost");
  };
  await assert.rejects(vn.checkout("a", buy, authorize), /lost/);
  await assert.rejects(vn.webhook(notice()), /review/);
  await assert.rejects(vn.checkout("a", buy, authorize), /stale/);
  await assert.rejects(vn.checkout("a", { orderCode: notice().orderCode }, authorize), /review/);
  assert.equal(sent.length, 1);
  assert.equal(s.current("a"), undefined);
});

test("signed notice needs matching provider link and receipt, closed orders cannot be reused", async (t) => {
  const { s, vn, notice, api } = setup(t);
  vn.publish("admin", 0, 1, prices);
  await vn.checkout("a", buy, authorize);
  const { orderCode } = notice();
  for (const patch of [{ reference: "alien" }, { amount: 1 }, { paymentLinkId: "b".repeat(32) }])
    await assert.rejects(vn.webhook({ ...notice(), ...patch }), /review/);
  const actual = await api.get(orderCode);
  for (const patch of [
    { amountPaid: 10 },
    { id: "b".repeat(32) },
    { transactions: [] },
    { currency: "USD" },
    { status: "PENDING" },
  ]) {
    api.get = async () => ({ ...actual, ...patch });
    await assert.rejects(vn.webhook(notice()), /review/);
  }
  assert.equal(s.current("a"), undefined);
  api.get = async () => ({
    ...actual,
    status: "EXPIRED",
    amountPaid: 0,
    transactions: [],
    amountRemaining: actual.amount,
  });
  assert.deepEqual(await vn.checkout("a", { orderCode }, authorize), { closed: true });
  assert.equal(s.contract("a"), undefined);
  api.get = async () => actual;
  await assert.rejects(vn.webhook(notice()), /review/);
  assert.equal(s.current("a"), undefined);
});
test("staging verifier has no create capability, owner allowlist or sales mode", () => {
  assert.equal(payosVerifier({}), undefined);
  assert.throws(() => payosVerifier({ PAYOS_MODE: "live" }), /payos_mode/);
  assert.throws(() => payosVerifier({ PAYOS_MODE: "verify-only" }), /payos_config/);
  const v = payosVerifier({
    PAYOS_MODE: "verify-only",
    PAYOS_CLIENT_ID: "test",
    PAYOS_API_KEY: "test",
    PAYOS_CHECKSUM_KEY: "test",
  });
  assert.equal(v.api.create, undefined);
  assert.equal(v.allowedOwners, undefined);
});

test("web account accepts signed payOS events only after independent lookup, separates VND from USD", async (t) => {
  const { inference } = await import("./inference.mjs");
  const { createHmac, randomBytes, randomUUID } = await import("node:crypto");
  const { once } = await import("node:events");
  const { accountServer } = await import("./account.mjs");
  const { payosApi } = await import("./payos-api.mjs");
  const { s, vn } = setup(t);
  vn.publish("admin", 0, 1, prices);
  const signed = (data) => {
    const canonical = Object.keys(data)
      .sort()
      .map((k) => k + "=" + (Array.isArray(data[k]) ? JSON.stringify(data[k]) : data[k]))
      .join("&");
    return {
      success: true,
      code: "00",
      data,
      signature: createHmac("sha256", "fixture").update(canonical).digest("hex"),
    };
  };
  let orderCode,
    reads = 0;
  const paymentLinkId = "b".repeat(32),
    checkoutUrl = "https://pay.payos.vn/web/" + paymentLinkId;
  const api = payosApi({ clientId: "fixture", apiKey: "fixture", checksumKey: "fixture" }, async (url, init) => {
    if (init.method === "POST") {
      orderCode = JSON.parse(init.body).orderCode;
      return Response.json(
        signed({ paymentLinkId, orderCode, checkoutUrl, amount: buy.amount, currency: "VND", status: "PENDING" }),
      );
    }
    assert.ok(url.endsWith("/" + orderCode));
    reads++;
    return Response.json(
      signed({
        id: paymentLinkId,
        orderCode,
        status: "PAID",
        amount: buy.amount,
        amountPaid: buy.amount,
        amountRemaining: 0,
        transactions: [{ amount: buy.amount, reference: "sale" }],
      }),
    );
  });
  const billing = { payos: { allowedOwners: ["a"], beforeSale: authorize, api } };
  const config = { origin, admin: "admin", owners: ["a", "b", "c"] };
  const server = accountServer(
    s,
    config,
    billing,
    inference(
      s,
      {
        ...config,
        environment: "sandbox",
        management: "fixture",
        workspace: randomUUID(),
        guardrail: randomUUID(),
        master: randomBytes(32),
      },
      async () => {
        throw Error("unexpected");
      },
    ),
    {
      verifyOTP: async (email) => ({ accountToken: email }),
      me: async (email) => ({ email, id: email.split("@")[0] }),
    },
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  const post = (path, data, cookie = "") =>
    fetch(base + path, {
      method: "POST",
      headers: cookie || path === "/login" ? { cookie, origin, "Content-Type": "application/json" } : {},
      body: JSON.stringify(data),
    });
  const session = async (id) => {
    const cookie = (await post("/login", { email: id + "@example.org" })).headers.get("set-cookie").split(";")[0];
    const { view } = await (await post("/account", {}, cookie)).json();
    return (path, body = {}) => post(path, { ...body, view }, cookie);
  };
  const buyer = await session("a");
  assert.equal((await (await buyer("/payos", buy)).json()).url, checkoutUrl);
  assert.equal((await buyer("/checkout", buy)).status, 409);
  assert.equal((await buyer("/manage", { action: "portal" })).status, 409);
  const receipt = signed({
    orderCode,
    paymentLinkId,
    amount: buy.amount,
    currency: "VND",
    reference: "sale",
    code: "00",
  });
  const callback = "/webhooks/payos";
  assert.equal((await post(callback, { ...receipt, signature: "0".repeat(64) })).status, 401);
  assert.equal(reads, 0);
  assert.equal((await fetch(base + "/?status=PAID")).status, 200);
  assert.equal(s.current("a"), undefined);
  assert.equal((await post(callback, receipt)).status, 200);
  assert.equal((await post(callback, receipt)).status, 200);
  assert.equal(reads, 1);
  const account = await (await buyer("/account")).json();
  assert.equal(account.payments[0].currency, "VND");
  assert.equal(account.period.allowance, 15000000);
  assert.ok(account.payos.prepaid);
  const admin = await session("admin");
  const dashboard = await (await admin("/admin")).json();
  assert.equal(dashboard.totals.gross, 0);
  assert.equal(dashboard.totals.estimate, null);
  assert.deepEqual(dashboard.payosSummary, [{ orders: 1, status: "paid", vnd: buy.amount }]);
});
