import { once } from "node:events";
import { accountServer } from "./account.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { periods } from "./periods.mjs";

function fixture() {
  const s = periods(new Ledger(":memory:"), "sandbox");
  for (const user of ["a", "b", "affiliate", "other", "admin"]) s.ledger.issue(user);
  s.run("UPDATE ai_controls SET paused=0");
  const terms = {
    ...s.referrals.policy(),
    periods: 2,
    renewals: true,
    holdDays: 0,
    minimumCents: 300,
    methods: ["bank_transfer"],
  };
  const code = s.referrals.code("affiliate");
  const start = Date.now() - 60000;
  function pay(owner, i = 0) {
    if (i === 0) {
      s.order(owner, "plus");
      s.run("UPDATE ai_customers SET customer=? WHERE owner=?", owner, owner);
      s.run("UPDATE orders SET session=? WHERE owner=?", owner + i, owner);
    }
    return s.grant(s.contract(owner), {
      payment: owner + i,
      subscription: owner,
      plan: "plus",
      start: start + i * 30 * 86400000,
      end: start + (i + 1) * 30 * 86400000,
      tax: 190,
      invoice: null,
      fee: null,
    });
  }
  return { s, terms, code, pay };
}

test("attribution pins policy and limits renewals to the approved count", () => {
  const { s, terms, code, pay } = fixture();
  s.referrals.attribute("a", code, 1);
  assert.equal(s.referrals.publish("admin", 1, terms), 2);
  assert.throws(() => s.referrals.attribute("b", code, 1), /stale/);
  s.referrals.attribute("b", code, 2);
  s.referrals.publish("admin", 2, { ...terms, eligiblePlans: [] });
  for (const owner of ["a", "b"]) for (const i of [0, 1, 2]) pay(owner, i);
  const rows = s.all("SELECT * FROM ai_commissions ORDER BY payment");
  assert.deepEqual(
    rows.map((r) => [r.payment, r.amount, r.policy]),
    [
      ["a0", 190, 1],
      ["b0", 190, 2],
      ["b1", 190, 2],
    ],
  );
  assert.throws(() => s.referrals.approve("admin", "a0", true), /commission_review/);
  assert.throws(() => s.referrals.approve("admin", "b0", false), /fraud_review/);
  assert.throws(() => s.referrals.publish("admin", 2, terms), /stale/);
  assert.throws(() => s.referrals.publish("admin", 3, { ...terms, periods: Infinity }), /invalid_referral_policy/);
});

test("batch payment checks method, threshold, approval, reference and subsequent reversal", () => {
  const { s, terms, code, pay } = fixture();
  s.referrals.publish("admin", 1, terms);
  s.referrals.attribute("a", code, 2);
  pay("a");
  pay("a", 1);
  const batch = { payments: ["a0", "a1"], method: "bank_transfer", reference: "settled_01", amount: 380 };
  s.referrals.approve("admin", "a0", true);
  assert.throws(() => s.referrals.record("admin", batch));
  assert.throws(() => s.referrals.record("admin", { ...batch, payments: ["a0"], amount: 190 }), /payout_amount/);
  s.referrals.approve("admin", "a1", true);
  assert.throws(() => s.referrals.record("admin", { ...batch, method: "paypal" }), /payout_method/);
  assert.throws(() => s.referrals.record("admin", { ...batch, payments: ["a0", "a0"] }));
  assert.throws(() => s.referrals.record("admin", { ...batch, amount: 381 }));
  assert.equal(s.get("SELECT count(*) n FROM ai_payout_items").n, 0);
  s.referrals.record("admin", batch);
  assert.throws(() => s.referrals.record("admin", batch));
  s.freeze("a0", "refund");
  s.freeze("a0", "duplicate");
  assert.equal(s.get("SELECT state FROM ai_commissions WHERE payment='a0'").state, "recover");
  assert.equal(s.get("SELECT state FROM ai_commissions WHERE payment='a1'").state, "paid");
  assert.equal(s.get("SELECT sum(amount) n FROM ai_payout_items").n, 380);
});

test("separate affiliates cannot share a transfer or record a held commission", () => {
  const { s, terms, code, pay } = fixture();
  s.referrals.publish("admin", 1, terms);
  s.referrals.attribute("a", code, 2);
  s.referrals.attribute("b", s.referrals.code("other"), 2);
  for (const owner of ["a", "b"]) {
    pay(owner);
    s.referrals.approve("admin", owner + "0", true);
  }
  const batch = { payments: ["a0", "b0"], method: "bank_transfer", reference: "settled_02", amount: 380 };
  assert.throws(() => s.referrals.record("admin", batch));
  s.freeze("a0", "chargeback");
  assert.throws(() => s.referrals.approve("admin", "a0", true));
  assert.equal(s.get("SELECT count(*) n FROM ai_payouts").n, 0);
});

test("affiliate statement separates approved batches by original policy and reflects method pauses", async (t) => {
  const { s, terms, code, pay } = fixture();
  const { ai } = inferenceFixture(s);
  const origin = "https://account.example.test";
  const config = { origin, owners: ["affiliate", "other"], admin: "admin" };
  const server = accountServer(s, config, {}, ai, {
    verifyOTP: async (email) => ({ accountToken: email }),
    me: async (email) => ({ id: email.split("@")[0], email }),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    s.db.close();
  });
  const post = (path, body, cookie = "") =>
    fetch("http://127.0.0.1:" + server.address().port + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", origin, cookie },
      body: JSON.stringify(body),
    });
  async function reader(owner) {
    const login = await post("/login", { email: owner + "@example.test", otp: "12345678" });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    return async () => {
      const result = await post("/account", {}, cookie);
      assert.equal(result.status, 200);
      return (await result.json()).referrals;
    };
  }
  const read = await reader("affiliate");
  const other = await reader("other");
  for (const [buyer, version, minimumCents] of [["a", 2, 300], ["b", 3, 350]]) {
    s.referrals.publish("admin", version - 1, { ...terms, minimumCents });
    s.referrals.attribute(buyer, code, version);
    pay(buyer);
    s.referrals.approve("admin", buyer + "0", true);
  }
  const batch = { payments: ["a0", "b0"], method: "bank_transfer", reference: "batch_01", amount: 380 };
  assert.throws(() => s.referrals.record("admin", batch), /commission_review/);
  for (const payment of batch.payments)
    assert.throws(() => s.referrals.record("admin", { ...batch, payments: [payment], amount: 190 }), /payout_amount/);
  assert.deepEqual(await other(), []);
  const approved = { n: 1, amount: 190, recorded: null, state: "approved", methods: ["bank_transfer"] };
  assert.deepEqual(await read(), [
    { ...approved, policy: 3, minimumCents: 350 },
    { ...approved, policy: 2, minimumCents: 300 },
  ]);
  pay("a", 1);
  s.referrals.approve("admin", "a1", true);
  const payment = { ...batch, payments: ["a0", "a1"] };
  s.referrals.publish("admin", 3, { ...terms, methods: ["paypal"] });
  assert.throws(() => s.referrals.record("admin", payment), /payout_method/);
  assert.deepEqual((await read()).map((r) => r.methods), [[], []]);
  s.referrals.publish("admin", 4, { ...terms, minimumCents: 500 });
  s.referrals.record("admin", payment);
  assert.deepEqual((await read())[1], {
    ...approved,
    policy: 2,
    minimumCents: 300,
    n: 2,
    amount: 380,
    state: "paid",
    recorded: 380,
  });
  s.freeze("a0", "refund");
  assert.deepEqual((await read()).map((r) => [r.policy, r.state, r.recorded]), [
    [3, "approved", null], [2, "paid", 190], [2, "recover", 190],
  ]);
});

test("rate changes only affect new attributions and cents are rounded down after applying the rate", () => {
  const { s, code, terms, pay } = fixture();
  try {
    for (const basisPoints of [-1, 0, 0.25, NaN, "625", 10001])
      assert.throws(() => s.referrals.publish("admin", 1, { ...terms, basisPoints }), /invalid_referral_policy/);
    assert.equal(s.referrals.policy(1).basisPoints, 1000);
    s.referrals.attribute("a", code, 1);
    s.referrals.publish("admin", 1, { ...terms, basisPoints: 625 });
    s.referrals.attribute("b", code, 2);
    s.referrals.publish("admin", 2, { ...terms, basisPoints: 500 });
    pay("a");
    pay("b");
    pay("b", 1);
    assert.deepEqual(s.all("SELECT amount FROM ai_commissions ORDER BY payment").map(r => r.amount), [190,118,118]);
  } finally { s.db.close(); }
});
