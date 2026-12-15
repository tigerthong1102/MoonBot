import assert from "node:assert/strict";
import test from "node:test";
import { exposure } from "./exposure.mjs";
import { providerAmounts } from "./funding.mjs";
import { providerFunding } from "./provider-operations.mjs";
import { fixture } from "./paddle-fixture.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";

function guard(s, credits = 1) {
  const options = { limit: 1, credits, calls: 0 };
  const api = async (path) => {
    if (path === "workspaces/stage/budgets/lifetime") {
      if (options.offline) throw new Error("offline");
      return { data: { workspace_id: "stage", reset_interval: null, limit_usd: options.limit } };
    }
    assert.equal(path, "credits");
    options.calls++;
    if (options.fail) throw new Error("unavailable");
    return { data: { total_credits: options.credits, total_usage: options.usage ?? 0 } };
  };
  s.funding = providerFunding(s, api, "fixture", "stage");
  return options;
}

test("USD arithmetic rounds credit down and usage up without a floating-point balance", () => {
  assert.deepEqual(providerAmounts({ total_credits: 0.3, total_usage: 0.1 }), { credits: 300000, used: 100000 });
  assert.deepEqual(providerAmounts({ total_credits: 0.20000099, total_usage: 1e-9 }), { credits: 200000, used: 1 });
  for (const value of [null, NaN, Infinity, "1", -1, 1e12])
    assert.throws(() => providerAmounts({ total_credits: value, total_usage: 0 }), /funding_unknown/);
});

test("concurrent new checkouts share funding, pending re-entry is idempotent and failed orders roll back", async (t) => {
  const { s, checkout, b, t: payment } = fixture();
  inferenceFixture(s);
  t.after(() => s.db.close());
  s.ledger.issue("other");
  const options = guard(s, 0.2);
  assert.throws(() => s.order("buyer", "plus"), /funding_unknown/);
  const start = async (owner) => {
    await s.funding.refresh();
    return s.order(owner, "plus");
  };
  const attempts = await Promise.allSettled([start("buyer"), start("other")]);
  assert.deepEqual(attempts.map((a) => a.status), ["fulfilled", "rejected"]);
  assert.match(attempts[1].reason.message, /funding_low/);
  assert.equal(options.calls, 1);
  assert.equal(s.contract("other"), undefined);
  assert.equal(s.get("SELECT count(*) n FROM orders").n, 1);
  assert.equal(s.order("buyer", "plus").orderId, attempts[0].value.orderId);
  await checkout();
  const before = exposure(s, "admin").sandbox;
  assert.equal(before.pending, 1);
  assert.equal(before.committed, 200000);
  assert.equal(before.newOrders, 0);
  options.fail = true;
  await s.funding.refresh();
  await assert.rejects(checkout(), /funding_unknown/);
  await b.reconcile(payment.id);
  assert.equal(s.active("buyer").credits, 10000000);
  const after = exposure(s, "admin").sandbox;
  assert.equal(after.pending, 0);
  assert.equal(after.committed, 200000);
  assert.equal(after.status, "unknown");
  assert.equal(after.capacity, null);
  options.fail = false;
  options.credits = 1;
  assert.equal((await s.funding.refresh()).sandbox.newOrders, 2);
});

test("a stale, invalid, or failed workspace sample never reuses a prior good result", async (t) => {
  const { s } = fixture();
  inferenceFixture(s);
  t.after(() => s.db.close());
  const options = guard(s);
  const { at, sandbox } = await s.funding.refresh();
  assert.equal(sandbox.newOrders, 3);
  assert.equal(s.funding.snapshot(at + 30001).status, "unknown");
  assert.equal(s.funding.snapshot(at - 1).newOrders, 0);
  options.limit = 2;
  await assert.rejects(s.funding.refresh(), /workspace_budget/);
  assert.throws(() => s.order("buyer", "plus"), /funding_unknown/);
  options.limit = 0.19999999;
  assert.equal((await s.funding.refresh()).sandbox.newOrders, 0);
  assert.throws(() => s.order("buyer", "plus"), /funding_low/);
  options.offline = true;
  await assert.rejects(s.funding.refresh(), /offline/);
  assert.equal(s.funding.snapshot().status, "unknown");
});

test("low and unknown balances block new keys and paid dispatch while preserving existing holds and settlement", async (t) => {
  const { s, keys, calls, draft, ai, options } = inferenceFixture();
  t.after(() => s.db.close());
  const funds = guard(s, 0.599999);
  await assert.rejects(draft("a"), /funding_low/);
  funds.fail = true;
  await assert.rejects(draft("a"), /funding_unknown/);
  assert.equal(keys.length, 0);
  assert.equal(calls.length, 0);
  funds.fail = false;
  funds.credits = 0.6;
  options.pending = true;
  assert.equal((await draft("a")).pending, true);
  const held = s.active("a").pending;
  assert.ok(held > 0);
  assert.equal(s.funding.snapshot().committed, 600000);
  funds.credits = 0;
  await assert.rejects(draft("b"), /funding_low/);
  assert.equal(keys.length, 1);
  options.pending = false;
  await ai.reconcile("a", s.get("SELECT id FROM requests").id);
  assert.equal(s.active("a").pending, 0);
  assert.equal(s.funding.snapshot().committed, 599996);
  await assert.rejects(draft("a"), /funding_low/);
  assert.equal(calls.length, 1);
  assert.equal(s.get("SELECT count(*) n FROM requests").n, 1);
  funds.credits = 0.6;
  funds.usage = 0.000004;
  assert.equal((await draft("a")).cost, 4);
  assert.equal(s.funding.snapshot().capacity, 599992);
  assert.equal(s.funding.snapshot().workspaceRemaining, 999992);
  assert.equal(s.get("SELECT paused FROM ai_controls WHERE scope='inference'").paused, 0);
});

test("loss of coverage during provisioning blocks the first dispatch, then recovers without creating another key", async (t) => {
  const { s, keys, calls, draft } = inferenceFixture();
  t.after(() => s.db.close());
  const funds = guard(s);
  Object.defineProperty(funds, "credits", { get: () => funds.calls === 2 ? 0 : 1 });
  await assert.rejects(draft("a"), /funding_low/);
  assert.equal(keys.length, 1);
  assert.equal(calls.length, 0);
  assert.equal(s.active("a").spent, 0);
  await draft("a");
  assert.equal(keys.length, 1);
  assert.equal(calls.length, 1);
});

test("past keys continue consuming lifetime slots, expired holds and future paid grants stay covered", async (t) => {
  const { s, draft, options } = inferenceFixture();
  t.after(() => s.db.close());
  guard(s);
  options.pending = true;
  await draft("a");
  const held = s.active("a").pending;
  s.run("UPDATE grants SET end=? WHERE owner='a'", Date.now() - 1000);
  s.run("UPDATE ai_keys SET state='disabled'");
  s.run("UPDATE grants SET start=? WHERE owner='b'", Date.now() + 10000);
  s.run("UPDATE ai_periods SET frozen=1");
  const now = s.funding.snapshot();
  assert.equal(now.held, held);
  assert.equal(now.committed, 400000 + held);
  assert.equal(now.keyCommitted, 600000);
  assert.equal(now.newOrders, 0);
  s.ledger.issue("fourth");
  assert.throws(() => s.order("fourth", "plus"), /staging_limit/);
  assert.equal(s.contract("fourth"), undefined);
});

test("only an explicit scoped 403 accepts fresh independent evidence, with no second lifetime budget on restart", async (t) => {
  const { s, draft, keys } = inferenceFixture();
  t.after(() => s.db.close());
  const checkedAt = Date.now() - 1000;
  const prepaid = {
    workspace: "stage", micros: 600000, checkedAt, expiresAt: checkedAt + 30000, evidence: "manual-1",
  };
  let outcome = "router_403";
  const api = async (path) => {
    if (path !== "credits") return { data: { workspace_id: "stage", reset_interval: null, limit_usd: 1 } };
    if (typeof outcome === "string") throw new Error(outcome);
    return { data: outcome };
  };
  const install = (data) => {
    s.funding = providerFunding(s, api, "fixture", "stage", data);
  };
  for (const declaration of [
    undefined, { ...prepaid, workspace: "other" }, { ...prepaid, evidence: "" },
    { ...prepaid, expiresAt: checkedAt + 1 }, { ...prepaid, micros: 600001 },
    { ...prepaid, expiresAt: checkedAt + 86400001 }, { ...prepaid, checkedAt: checkedAt + 5000 },
  ]) {
    install(declaration);
    await assert.rejects(draft("a"), /funding_unknown/);
  }
  assert.equal(keys.length, 0);
  install(prepaid);
  const result = await s.funding.refresh();
  assert.equal(result.status, "unknown");
  assert.equal(result.sandbox.source, "declared");
  assert.equal(result.sandbox.expiresAt, prepaid.expiresAt);
  assert.equal(result.sandbox.capacity, 600000);
  assert.equal(s.funding.snapshot(prepaid.expiresAt).status, "unknown");
  await draft("a");
  install(prepaid);
  assert.equal((await s.funding.refresh()).sandbox.capacity, 599996);
  outcome = "router_500";
  await assert.rejects(draft("a"), /funding_unknown/);
  outcome = { total_credits: "1", total_usage: 0 };
  await assert.rejects(draft("a"), /funding_unknown/);
  outcome = { total_credits: 1, total_usage: 1 };
  await assert.rejects(draft("a"), /funding_low/);
  assert.equal(s.funding.snapshot().source, "provider");
  outcome = "router_403";
  install(prepaid);
  await assert.rejects(draft("a"), /funding_unknown/);
});

test("a low positive provider balance invalidates older declarations even without current obligations", async (t) => {
  const { s } = fixture();
  inferenceFixture(s);
  t.after(() => s.db.close());
  const checkedAt = Date.now() - 1000;
  const prepaid = { workspace: "stage", micros: 600000, checkedAt, expiresAt: checkedAt + 30000, evidence: "before" };
  let denied = false;
  const api = async (path) => {
    if (path !== "credits") return { data: { workspace_id: "stage", reset_interval: null, limit_usd: 1 } };
    if (denied) throw new Error("router_403");
    return { data: { total_credits: 0.1, total_usage: 0 } };
  };
  s.funding = providerFunding(s, api, "fixture", "stage", prepaid);
  const sample = await s.funding.refresh();
  assert.equal(sample.status, "low");
  assert.equal(sample.sandbox.committed, 0);
  assert.equal(sample.sandbox.newOrders, 0);
  assert.throws(() => s.order("buyer", "plus"), /funding_low/);
  await s.funding.refresh();
  assert.equal(s.get("SELECT count(*) n FROM ai_funding_low").n, 1);
  denied = true;
  s.funding = providerFunding(s, api, "fixture", "stage", prepaid);
  assert.equal((await s.funding.refresh()).sandbox.status, "unknown");
  assert.throws(() => s.order("buyer", "plus"), /funding_unknown/);
  assert.equal(s.get("SELECT count(*) n FROM orders").n, 0);
});

test("refresh and restart retain settled debits until provider usage catches up", async (t) => {
  const { s, draft } = inferenceFixture();
  t.after(() => s.db.close());
  const funds = guard(s, 0.7);
  funds.usage = 0.1;
  assert.equal((await s.funding.refresh()).sandbox.capacity, 600000);
  assert.equal((await draft("a")).cost, 4);
  assert.equal(s.funding.snapshot().capacity, 599996);
  assert.equal((await s.funding.refresh()).sandbox.capacity, 599996);
  const next = guard(s, 0.7);
  next.usage = 0.1;
  assert.equal((await s.funding.refresh()).sandbox.capacity, 599996);
  next.usage = 0.100004;
  assert.equal((await s.funding.refresh()).sandbox.capacity, 599996);
  next.usage = 0.1;
  assert.equal((await s.funding.refresh()).sandbox.capacity, 599996);
  next.credits = 0.9;
  assert.equal((await s.funding.refresh()).sandbox.capacity, 799996);
});

test("a delayed provider debit cannot admit another order above the remaining balance", async (t) => {
  const { s, checkout, b, t: payment } = fixture();
  const { draft } = inferenceFixture(s);
  t.after(() => s.db.close());
  s.ledger.issue("other");
  guard(s, 0.399998);
  await s.funding.refresh();
  s.order("buyer", "plus");
  await checkout();
  await b.reconcile(payment.id);
  assert.equal((await draft("buyer")).cost, 4);
  guard(s, 0.399998);
  const { sandbox } = await s.funding.refresh();
  assert.equal(sandbox.capacity, 399994);
  assert.equal(sandbox.committed, 199996);
  assert.equal(sandbox.newOrders, 0);
  assert.throws(() => s.order("other", "plus"), /funding_low/);
  assert.equal(s.contract("other"), undefined);
});
