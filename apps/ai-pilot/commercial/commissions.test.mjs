import { refreshFriendSources } from "./friend-referrals.mjs";
import { adjustments } from "./adjustments.mjs";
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
      s.run("UPDATE orders SET session=? WHERE owner=? AND sku='plus'", owner + i, owner);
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

const inviter = { code: "K7N3Q8TX52", invitedBy: null, joined: null, review: false };
const legacyProfile = { code: "A94M8DHB83", invitedBy: inviter.code, joined: Date.now(), review: true };
const referred = { ...legacyProfile, inviterOwner: "affiliate" };

test("retiring an unsynced inviter closes outstanding credit and blocks renewals", () => {
  const { s, pay } = fixture();
  const { friends } = s.referrals;
  try {
    friends.sync("a", referred, true);
    pay("a");
    assert.equal(s.get("SELECT amount FROM ai_commissions WHERE state='approved'").amount, 190);
    assert.throws(() => friends.sync("a", { ...legacyProfile, inviterRetired: "false" }, true));
    friends.sync("a", { ...legacyProfile, inviterRetired: true }, false);
    friends.sync("a", referred, true);
    pay("a", 1);
    assert.deepEqual(s.all("SELECT state FROM ai_commissions").map(r => r.state), ["withheld"]);
    assert.throws(() => friends.sync("affiliate", inviter, true), /referral_identity_changed/);
    friends.sync("b", { ...legacyProfile, code: "Q7N3Q8TX52", inviterRetired: true }, true);
    assert.equal(s.get("SELECT count(*) AS n FROM opc_referrals WHERE buyer='b'").n, 0);
  } finally { s.db.close(); }
});

test("account deletion stops an unsynced inviter before the next automatic renewal", () => {
  const { s, pay } = fixture();
  try {
    s.referrals.friends.sync("a", { ...referred, inviterOwner: "affiliate" }, true);
    pay("a");
    assert.equal(s.get("SELECT state FROM ai_commissions").state, "approved");
    s.run("INSERT INTO account_deletions VALUES(?,?,?,?)", "affiliate", "deleted", "proof", Date.now());
    pay("a", 1);
    assert.deepEqual(s.all("SELECT state FROM ai_commissions").map(r => r.state), ["withheld"]);
    assert.equal(s.get("SELECT count(*) n FROM ai_friend_sources").n, 0);
  } finally { s.db.close(); }
});

test("legacy referrals reconcile against the issuer without a buyer session", async () => {
  const { s, pay } = fixture();
  try {
    s.referrals.friends.sync("a", legacyProfile, true);
    s.run("INSERT INTO account_deletions VALUES(?,?,?,?)", "affiliate", "deleted", "proof", Date.now());
    const check = rows => refreshFriendSources(s, "https://issuer.example.test", {}, AbortSignal.timeout(5000), async (url, init) => {
      assert.equal(url, "https://issuer.example.test/v1/referral-sources");
      assert.equal(init.method, "POST");
      assert.equal(init.redirect, "error");
      assert.deepEqual(JSON.parse(init.body), [inviter.code]);
      return Response.json(rows);
    });
    await assert.rejects(check([{ code: referred.code, owner: null }]), /identity_unavailable/);
    assert.equal(s.get("SELECT count(*) n FROM ai_retired_friend_codes").n, 0);
    await check([{ code: inviter.code, owner: "affiliate" }]);
    pay("a");
    assert.equal(s.get("SELECT count(*) n FROM ai_commissions").n, 0);
    assert.equal(s.get("SELECT count(*) n FROM ai_retired_friend_codes").n, 1);
  } finally { s.db.close(); }
});

test("unresolved legacy sources earn only after confirmation, even across renewals", async () => {
  const { s, pay } = fixture();
  try {
    s.referrals.friends.sync("a", legacyProfile, true);
    pay("a");
    assert.equal(s.get("SELECT state FROM ai_commissions").state, "pending");
    const upgraded = periods(s.ledger, "sandbox");
    const states = () => upgraded.all("SELECT state FROM ai_commissions ORDER BY payment").map(r=>r.state);
    const refresh = response => refreshFriendSources(upgraded, "https://issuer.example.test", {},
      AbortSignal.timeout(5000), async () => response);
    assert.deepEqual(states(), ["pending"]);
    await assert.rejects(refresh(new Response(null, { status: 503 })), /identity_unavailable/);
    pay("a", 1);
    assert.deepEqual(states(), ["pending", "pending"]);
    await refresh(Response.json([{ code: inviter.code, owner: "affiliate" }]));
    assert.deepEqual(states(), ["approved", "approved"]);
    assert.equal(upgraded.get("SELECT sum(amount) n FROM ai_commissions").n, 380);
  } finally { s.db.close(); }
});

test("issuer retirement also reconciles a referrer who opened Billing", async () => {
  const { s, pay } = fixture();
  try {
    s.referrals.friends.sync("affiliate", inviter, true);
    s.referrals.friends.sync("a", referred, true);
    pay("a");
    await refreshFriendSources(s, "https://issuer.example.test", {}, AbortSignal.timeout(5000), async (_,init) => {
      assert.deepEqual(JSON.parse(init.body), [inviter.code]);
      return Response.json([{ code: inviter.code, owner: null }]);
    });
    pay("a", 1);
    assert.deepEqual(s.all("SELECT state FROM ai_commissions").map(r => r.state), ["withheld"]);
  } finally { s.db.close(); }
});

test("friend balances combine policies for display and retain payout detail", () => {
  const { s, pay } = fixture();
  const { friends } = s.referrals;
  try {
    friends.sync("affiliate", inviter, true);
    friends.sync("a", referred, true);
    const policy = s.referrals.policy();
    s.referrals.publish("admin", policy.version, { ...policy, minimumCents: 100 });
    friends.sync("b", { ...referred, code: "Q7N3Q8TX52" }, true);
    pay("a");
    pay("b");
    const { referrals, commissionSummary } = s.referrals.statement("affiliate");
    assert.equal(referrals.length, 2);
    assert.notEqual(referrals[0].policy, referrals[1].policy);
    assert.deepEqual(commissionSummary, [
      { friend: true, state: "approved", amount: 380, recorded: null, minimumCents: 20000 },
    ]);
    pay("b", 1);
    s.run("INSERT INTO ai_payouts VALUES('recent','affiliate',2,190,'bank_transfer','admin',?)",Date.now());
    s.run("INSERT INTO ai_payout_items VALUES('b1','recent',190)");
    s.run("UPDATE ai_commissions SET state='paid',payout=CASE payment WHEN 'b1' THEN 'recent' ELSE 'legacy-' || payment END");
    const paid = s.referrals.statement("affiliate").commissionSummary;
    assert.equal(paid.length, 1);
    assert.equal(paid[0].recorded, 570);
  } finally { s.db.close(); }
});

test("friend attribution survives a late inviter, automatically credits each payment once even for a flagged network", () => {
  const { s, pay, code } = fixture();
  const { friends } = s.referrals;
  friends.sync("a", referred, true);
  friends.sync("a", referred, true);
  assert.throws(() => s.referrals.attribute("a", code));
  assert.throws(() => friends.sync("a", { ...referred, invitedBy: "c".repeat(24) }, true));
  assert.equal(s.all("SELECT * FROM ai_commissions").length, 0);
  const before = Date.now();
  pay("a");
  pay("a", 1);
  const credited = () => s.referrals.queue({ state: "approved" }).rows;
  assert.equal(s.referrals.queue({ state: "pending" }).rows.length, 0);
  assert.equal(credited().length, 2);
  const row = credited()[0];
  assert.equal(row.amount, 190);
  assert.equal(row.eligible, 1900);
  assert.equal(row.reviewFlag, 1);
  assert.equal(row.affiliate, null);
  assert.ok(row.releaseAt >= before && row.releaseAt <= Date.now());
  friends.sync("affiliate", inviter, true);
  assert.ok(credited().every(r => r.affiliate === "affiliate"));
  assert.throws(() => s.referrals.approve("admin", "a0", true));
  assert.equal(friends.progress("affiliate").qualified, 1);
  s.freeze("a0", "refund");
  assert.equal(friends.progress("affiliate").qualified, 1);
  s.freeze("a1", "refund");
  assert.equal(friends.progress("affiliate").qualified, 0);
  assert.equal(s.get("SELECT count(*) n FROM ai_payouts").n, 0);
});

test("an expired mobile trial never counts as a paid referral or consumes the first AI commission", () => {
  const { s, pay } = fixture();
  const { friends } = s.referrals;
  s.ledger.tx(() => s.ledger.claimMobileTrialInTransaction("a", {
    mobileTrial: { creditMicros: 1000, days: 1, maxAccounts: 5 },
    managedLimits: { enabled: true }, version: 1, currency: "USD",
  }));
  s.run("UPDATE grants SET start=start-172800000,end=end-172800000 WHERE owner='a'");
  assert.equal(s.get("SELECT count(*) n FROM grants WHERE owner='a'").n, 1);
  friends.sync("affiliate", inviter, true);
  friends.sync("a", referred, true);
  assert.equal(s.get("SELECT payment FROM ai_friend_conversions WHERE buyer='a'").payment, null);
  pay("a");
  pay("a", 1);
  assert.deepEqual(s.referrals.queue({ state: "approved" }).rows.map(row => [row.payment, row.affiliate, row.amount]),
    [["a0", "affiliate", 190], ["a1", "affiliate", 190]]);
  assert.equal(s.get("SELECT count(payment) n FROM ai_friend_conversions WHERE buyer='a'").n, 2);
});

test("a paused program, unsafe policy, self-referral or an earlier order cannot earn a friend commission", () => {
  const { s, pay, terms } = fixture();
  const { friends } = s.referrals;
  friends.sync("affiliate", inviter, false);
  assert.throws(() => friends.sync("a", { ...referred, code: inviter.code }, true));
  friends.sync("a", referred, false);
  pay("a");
  friends.sync("a", referred, true);
  s.referrals.publish("admin", 1, terms);
  friends.sync("b", { ...referred, code: "c".repeat(24) }, true);
  pay("b");
  assert.equal(s.get("SELECT count(*) n FROM ai_commissions").n, 0);
  assert.equal(s.get("SELECT count(DISTINCT buyer) n FROM ai_friend_conversions WHERE payment IS NOT NULL").n, 2);
});

test("ten independently cleared buyers only reach a disabled milestone and a reversal removes it", () => {
  const { s, pay } = fixture();
  const { friends } = s.referrals;
  friends.sync("affiliate", inviter, true);
  for (let i = 0; i < 10; i++) {
    const buyer = "friend" + i;
    s.ledger.issue(buyer);
    friends.sync(buyer, { ...referred, code: String(i).repeat(24) }, true);
    pay(buyer);
    assert.equal(s.get("SELECT state FROM ai_commissions WHERE payment=?", buyer + "0").state, "approved");
  }
  assert.deepEqual(friends.progress("affiliate"), {
    members: 10, qualified: 10, enabled: false, reached: true, creditCents: 1000,
  });
  assert.equal(s.get("SELECT count(*) n FROM ai_payouts").n, 0);
  s.freeze("friend00", "chargeback");
  assert.equal(friends.progress("affiliate").reached, false);
});

test("retirement excludes approved but unpaid commissions from payout", () => {
  for (const owner of ["a", "affiliate"]) {
    const { s, pay } = fixture();
    s.referrals.friends.sync("affiliate", inviter, true);
    s.referrals.friends.sync("a", referred, true);
    pay("a");
    assert.equal(s.get("SELECT state FROM ai_commissions WHERE payment='a0'").state, "approved");
    s.run("INSERT INTO account_deletions VALUES(?,?,?,?)", owner, "unique-id", "proof", Date.now());
    assert.equal(s.get("SELECT state FROM ai_commissions WHERE payment='a0'").state, "withheld");
  }
});

test("a retired party cannot earn again through renewal, adjustment replay or partial release", () => {
  for (const owner of ["a","affiliate"]) for (const partial of [false,true]) {
    const { s, pay } = fixture();
    s.referrals.friends.sync("affiliate", inviter, true);
    s.referrals.friends.sync("a", referred, true);
    pay("a");
    s.run("INSERT INTO account_deletions VALUES(?,?,?,?)",owner,"id","proof",Date.now());
    const subtotal = partial ? 950 : 1900;
    const totals = n => ({currency_code:"USD", subtotal:String(n), tax:"0", total:String(n)});
    const adjust = adjustments(s);
    const txn = {id:"a0", customer_id:"customer", subscription_id:"a",
      details:{totals:totals(1900),adjusted_totals:totals(subtotal)},
      adjustments:[{id:"adj_"+"a".repeat(26),action:"refund",status:partial?"approved":"rejected",
        customer_id:"customer",subscription_id:"a",transaction_id:"a0",currency_code:"USD",
        updated_at:new Date().toISOString(),totals:totals(950)}]};
    adjust.apply(txn,{amount:1900});
    if (partial) adjust.release("a0",s.get("SELECT evidence FROM ai_retained WHERE payment='a0'").evidence,"reviewer");
    adjust.apply(txn,{amount:1900});
    assert.equal(s.get("SELECT state FROM ai_commissions WHERE payment='a0'").state,"withheld");
    if (owner==="affiliate") {
      pay("a",1);
      assert.ok(s.get("SELECT 1 FROM grants WHERE payment='a1'"));
      assert.equal(s.get("SELECT count(*) n FROM ai_commissions").n,1);
    }
  }
});

test("referral reports separate active Ultra, expired access and unrelated buyers", async () => {
  const { referralReport, checkReportKey } = await import("./referral-report.mjs");
  const { s } = fixture();
  try {
    const code = "K7N3Q8TX52", member = "A94M8DHB83";
    const before = Date.now() - 60_000, end = before + 30 * 86_400_000;
    s.referrals.friends.sync("b", {code:member, invitedBy:code, inviterOwner:"affiliate", joined:before-1, review:false}, true);
    const data = {code, members:[member]};
    assert.deepEqual(referralReport(s,data), {paid:0,rows:[{plan:"free",commission:"noCommission",amountCents:0}],rewards:{earnedCents:0,balanceCents:0,minimumCents:20000}});
    s.order("b","ultra");
    s.run("UPDATE ai_customers SET customer='b' WHERE owner='b'");
    s.run("UPDATE orders SET session='ultra-payment' WHERE owner='b'");
    s.grant(s.contract("b"), { payment:"ultra-payment", subscription:"ultra-subscription", plan:"ultra",
      start:before, end, tax:0, invoice:null, fee:null });
    s.run("UPDATE ai_contracts SET state='active' WHERE owner='b'");
    const report = referralReport(s,data);
    assert.equal(report.paid,1);
    assert.equal(report.rows[0].plan,"ultra");
    assert.deepEqual(report.rows[0],{plan:"ultra",commission:"approved",amountCents:1990});
    assert.deepEqual(report.rewards,{earnedCents:1990,balanceCents:1990,minimumCents:20000});
    assert.equal(referralReport(s,{...data,code:"ca".repeat(12)}).rows[0].plan,"free");
    assert.equal(referralReport(s,data,end).paid,0);
    assert.equal(referralReport(s,data,end).rows[0].plan,"free");
    assert.throws(()=>referralReport(s,{...data,members:Array(21).fill(member)}));
    const key = "k".repeat(32);
    const headers = {"content-type":"application/json","x-startupbot-friend-report":key};
    checkReportKey(headers,key);
    assert.throws(()=>checkReportKey({...headers,cookie:"app=x"},key));
    assert.throws(()=>checkReportKey({...headers,origin:"https://app.startupbot.ai"},key));
    assert.throws(()=>checkReportKey(headers,"z".repeat(32)));
    assert.throws(()=>checkReportKey(headers,undefined));
  } finally { s.db.close(); }
});

test("a documented legacy friend payout removes the first minimum even after recovery", async () => {
  const { referralReport } = await import("./referral-report.mjs");
  const { s, pay, code } = fixture();
  try {
    s.referrals.friends.sync("affiliate", inviter, true);
    s.referrals.friends.sync("a", referred, true);
    s.referrals.attribute("b", code);
    pay("b");
    s.run("UPDATE ai_commissions SET state='paid', payout='checkout' WHERE payment='b0'");
    pay("a");
    pay("a",1);
    const minimum = store => referralReport(store,{code:inviter.code,members:[]}).rewards.minimumCents;
    assert.equal(minimum(s),20000);
    const invalid = [null, "", "   ", "\t", "\r\n", "\u00a0", "short", "a".repeat(81), "legacy a0", "legacy-a0\0x"];
    for (const state of ["recover", "paid"]) {
      for (const reference of invalid) {
        s.run("UPDATE ai_commissions SET state=?, payout=? WHERE payment='a0'", state, reference);
        assert.equal(minimum(s),20000,JSON.stringify({state,reference}));
      }
    }
    for (const reference of ["a_B9-0", "a".repeat(80), "legacy-a0"]) {
      s.run("UPDATE ai_commissions SET state='paid', payout=? WHERE payment='a0'", reference);
      assert.equal(minimum(s),0);
    }
    const reopened = periods(s.ledger,"sandbox");
    const rows = reopened.referrals.statement("affiliate").referrals.filter(row=>row.friend);
    assert.equal(rows.length,2);
    for (const row of rows) assert.equal(row.minimumCents,0);
    assert.equal(minimum(reopened),0);
    reopened.freeze("a0","chargeback");
    assert.equal(minimum(reopened),0);
  } finally { s.db.close(); }
});

test("the first friend payout requires USD 200 and verification, without changing legacy terms", async () => {
  const { s, pay } = fixture();
  try {
    s.referrals.publish("admin", 1, { ...s.referrals.policy(), methods:["bank_transfer"], holdDays:0, fraudReview:false });
    s.referrals.friends.sync("affiliate", inviter, true);
    s.referrals.friends.sync("a", referred, true);
    pay("a");
    const payout = { payments:["a0"], method:"bank_transfer", reference:"request_01", amount:190 };
    const minimum = () => s.referrals.statement("affiliate").referrals[0].minimumCents;
    assert.equal(minimum(),20000);
    assert.throws(() => s.referrals.record("admin", payout), /payout_amount/);
    s.run("UPDATE ai_commissions SET eligible=200000, amount=20000 WHERE payment='a0'");
    assert.throws(() => s.referrals.record("admin", { ...payout, amount:20000, kyc:true, aml:true, twoFactor:true }),
      /payout_verification_required/);
    assert.equal(s.get("SELECT count(*) n FROM ai_payouts").n,0);
    s.run("INSERT INTO ai_payouts VALUES('settled_01','affiliate',2,20000,'bank_transfer','admin',?)",Date.now());
    s.run("INSERT INTO ai_payout_items VALUES('a0','settled_01',20000)");
    s.run("UPDATE ai_commissions SET state='paid' WHERE payment='a0'");
    assert.equal(minimum(),0);
    s.referrals.friends.sync("b", { ...referred, code:"B123456789" }, true);
    pay("b");
    assert.throws(() => s.referrals.record("admin", { ...payout, payments:["b0"] }), /payout_verification_required/);
    s.freeze("a0","chargeback");
    assert.equal(minimum(),0);
    assert.throws(() => s.referrals.record("admin", { ...payout, payments:["b0"] }), /commission_recovery/);
  } finally { s.db.close(); }
});

test("commission labels share the 69 dashboard editions, region aliases and English fallback", async () => {
  const { referralLabels } = await import("../../../shared/friend-invites/rewards.mjs");
  const { default: registry } = await import("../../../shared/localization/registry.json", {with:{type:"json"}});
  assert.equal(registry.length, 69);
  for (const {id,tag,dir} of registry) {
    const labels = referralLabels(tag);
    assert.equal(labels.tag,tag);
    assert.equal(labels.dir,dir);
    assert.equal(labels.commission==="Hoa hồng",id==="vi");
    assert.match(labels.freeNote,/Free/);
    assert.match(labels.payoutRequirements,/2FA/);
  }
  assert.equal(referralLabels("vi-VN").commission,"Hoa hồng");
  assert.equal(referralLabels("not-a-locale").commission,"Commission");
});

test("every friend renewal earns once, including after a reversal, without multiplying buyer counts", async () => {
  const { referralReport } = await import("./referral-report.mjs");
  const { s, pay } = fixture();
  try {
    s.referrals.friends.sync("affiliate", inviter, true);
    s.referrals.friends.sync("a", referred, true);
    const report = () => referralReport(s,{code:inviter.code,members:[referred.code]});
    pay("a");
    for (let i=1; i<=12; i++) {
      const payment = pay("a", i);
      assert.equal(pay("a", i), payment);
    }
    assert.equal(report().rows[0].amountCents, 13*190);
    assert.equal(report().rewards.balanceCents, 13*190);
    assert.equal(s.referrals.friends.progress("affiliate").qualified, 1);
    s.run("UPDATE ai_commissions SET state='paid' WHERE payment='a0'");
    s.freeze("a12","refund");
    assert.equal(report().rows[0].commission,"approved");
    assert.equal(report().rows[0].amountCents,12*190);
    assert.equal(report().rewards.balanceCents,11*190);
    pay("a",13);
    assert.equal(report().rewards.earnedCents,13*190);
    assert.equal(s.referrals.statement("affiliate").referrals.find(row=>row.state==="approved").amount,12*190);
  } finally { s.db.close(); }
});

test("settled friend rewards survive buyer deletion without retaining buyer details or unpaid renewals", async () => {
  const { referralReport } = await import("./referral-report.mjs");
  const { s, pay } = fixture();
  try {
    const code = inviter.code, now = Date.now(), key = "k".repeat(32);
    const report = () => referralReport(s, {code, members:[referred.code]});
    const rank = elapsed => referralReport(s, {code, action:"ownerLeaders"}, now + elapsed, key).leaders;
    s.referrals.friends.sync("a", referred, true);
    pay("a");
    assert.equal(rank(0)[0].cents,190);
    assert.equal(report().rewards.balanceCents,190);
    s.referrals.friends.sync("affiliate", inviter, true);
    pay("a",1);
    s.run("INSERT INTO ai_payouts VALUES('prior_friend','affiliate',1,190,'bank_transfer','admin',?)",now);
    s.run("INSERT INTO ai_payout_items VALUES('a0','prior_friend',190)");
    s.run("UPDATE ai_commissions SET state='paid',payout='prior_friend' WHERE payment='a0'");
    assert.equal(report().rewards.earnedCents,380);
    s.run("INSERT INTO account_deletions VALUES(?,?,?,?)","a","retired","proof",now);
    const after = report();
    assert.equal(after.paid,0);
    assert.deepEqual(after.rows,[{plan:"free",commission:"noCommission",amountCents:0}]);
    assert.deepEqual(after.rewards,{earnedCents:190,balanceCents:0,minimumCents:0});
    assert.equal(s.referrals.statement("affiliate").referrals.find(row=>row.state==="paid").amount,190);
    assert.deepEqual(rank(15000).map(row=>[row.source,row.cents]),[[code,190]]);
    s.freeze("a0","chargeback");
    assert.equal(report().rewards.earnedCents,0);
    assert.deepEqual(rank(30000),[]);
  } finally { s.db.close(); }
});

test("upgrading attributes only documented friend payouts for buyers deleted before migration", async () => {
  const { referralReport } = await import("./referral-report.mjs");
  const { s, pay, code } = fixture();
  try {
    const now = Date.now();
    s.referrals.friends.sync("affiliate", inviter, true);
    s.referrals.friends.sync("a", referred, true);
    s.referrals.attribute("b", code);
    for (const buyer of ["a", "b"]) {
      pay(buyer);
      s.run("INSERT INTO ai_payouts VALUES(?,'affiliate',1,190,'bank_transfer','admin',?)",buyer,now);
      s.run("INSERT INTO ai_payout_items VALUES(?,?,190)",buyer+"0",buyer);
      s.run("UPDATE ai_commissions SET state='paid' WHERE payment=?",buyer+"0");
      s.run("INSERT INTO account_deletions VALUES(?,?,?,?)",buyer,buyer,buyer,now);
    }
    s.run("DELETE FROM ai_friend_rewards");
    s.run("INSERT INTO ai_history(at,action,subject,detail) VALUES(?,'friend_attributed','b',?)",now,'{"policy":2}');
    for (let i=0; i<2; i++) {
      const upgraded = periods(s.ledger,"sandbox");
      const report = referralReport(upgraded, {code:inviter.code,members:[]});
      assert.deepEqual(report.rewards,{earnedCents:190,balanceCents:0,minimumCents:0});
      assert.deepEqual(upgraded.all("SELECT payment FROM ai_friend_rewards").map(row=>row.payment),["a0"]);
      assert.equal(upgraded.get("SELECT count(*) n FROM ai_friend_profiles").n,1);
    }
  } finally { s.db.close(); }
});

test("only real friend earnings rank, with viewer-specific markers, ties and rotating aliases", async () => {
  const { referralReport } = await import("./referral-report.mjs");
  const { s, pay, code } = fixture();
  try {
    const now = Date.UTC(2027,0,10);
    const key = "secret".repeat(8);
    const read = (viewer, elapsed=0) => referralReport(s,{action:"leaders",code:viewer},now+elapsed,key).leaders;
    const other = "Z123456789";
    s.referrals.friends.sync("affiliate", inviter, true);
    s.referrals.friends.sync("a", referred, true);
    s.referrals.friends.sync("other", { ...inviter, code:other }, true);
    s.referrals.friends.sync("b", { ...referred, code:"C123456789", invitedBy:other, inviterOwner:"other" }, true);
    s.referrals.attribute("admin",code);
    pay("admin");
    s.run("UPDATE ai_commissions SET state='approved' WHERE payment='admin0'");
    assert.deepEqual(read(other),[]);
    pay("a");
    pay("b");
    const identified = referralReport(s,{action:"ownerLeaders",code:inviter.code},now+15000,key).leaders;
    assert.deepEqual(identified.map(row=>row.source),[inviter.code,other]);
    const tie = read(inviter.code,15000);
    assert.deepEqual(tie.map(row=>[row.rank,row.cents,row.mine]),[[1,190,true],[1,190,false]]);
    assert.deepEqual(read(other,15000).map(r=>r.mine),[false,true]);
    assert.notEqual(tie[0].alias,tie[1].alias);
    for (const row of tie) {
      assert.deepEqual(Object.keys(row).sort(),["alias","cents","mine","rank"]);
      assert.match(row.alias,/^[A-F0-9]{8}$/);
    }
    for (const secret of [inviter.code, other, referred.code, "affiliate", key]) assert.ok(!JSON.stringify(tie).includes(secret));
    pay("b",1);
    const leaders = read(other,30000);
    assert.deepEqual(leaders.map(row=>[row.rank,row.cents,row.mine]),[[1,380,true],[2,190,false]]);
    assert.equal(leaders[0].alias,tie[1].alias);
    s.freeze("b0","refund");
    s.freeze("b1","chargeback");
    assert.deepEqual(read(other,45000).map(r=>r.cents),[190]);
    assert.notEqual(read(other,32*86400000)[0].alias,tie[0].alias);
    assert.throws(()=>referralReport(s,{action:"leaders",code:other}), /invalid_request/);
    assert.throws(()=>read("not a code"),/invalid_request/);
  } finally { s.db.close(); }
});
