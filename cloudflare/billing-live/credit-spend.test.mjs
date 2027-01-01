import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { periods } from "../../apps/ai-pilot/commercial/periods.mjs";
import { inference } from "../../apps/ai-pilot/commercial/inference.mjs";
import { inferenceFixture } from "../../apps/ai-pilot/commercial/inference-fixture.mjs";
import { creditOnKey, settleInference } from "../../apps/ai-pilot/commercial/credit-usage.mjs";
import { acceptTerms, managedTermsRevision } from "../../apps/ai-pilot/commercial/managed-terms.mjs";
import { windowsFor } from "../../apps/ai-pilot/commercial/allowance.mjs";
import { creditLots } from "./credit-lots.mjs";
import { creditSpend } from "./credit-spend.mjs";
import { expiresAt } from "./credit-policy.mjs";

const day = 86400000;
const owner = "buyer", model = "openai/gpt-4.1-mini";
async function setup(t, left = 0) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2028-02-29T01:02:03Z") });
  const provider = inferenceFixture(undefined, undefined, true);
  const s = periods(new Ledger(":memory:"), "live", { followWorkspace: true, commercial: true });
  t.after(() => { provider.s.db.close(); s.db.close(); });
  const { config, options } = provider;
  const flags = { enabled: true, consent: true, total: 500, cap: 24000000 };
  const { workspace } = config;
  options.policyModels = [model + "-v2"];
  options.providers = ["openai"];
  options.rows = [{ id: model, canonical_slug: model + "-v2", context_length: 32000,
    architecture: { input_modalities: ["text"], output_modalities: ["text"] },
    supported_parameters: ["max_tokens"], pricing: { prompt: "0.0000001", completion: "0.0000004" } }];
  const ai = inference(s, { ...config, environment: "live",
    liveFunding: { workspace, ceilingMicros: 500000000, reserveMicros: 1000000 } },
    async (path, ...args) => {
      if (path === "credits") return { data: { total_credits: flags.total, total_usage: 0 } };
      if (path.endsWith("budgets/lifetime")) return { data: { workspace_id: workspace, limit_usd: 500, reset_interval: null } };
      if (path === "chat/completions") flags.onDispatch?.();
      return provider.api(path, ...args);
    });
  s.monthlyChat = true;
  const routes = await ai.refreshRoutes();
  s.availableModels = () => routes;
  s.run("UPDATE ai_controls SET paused=0");
  s.ledger.issue(owner);
  acceptTerms(s, owner, { agree: true, revision: managedTermsRevision, language: "en" });
  await ai.funding();
  s.order(owner, "starter");
  s.run("UPDATE ai_customers SET customer='dodo:cus_test'");
  s.run("UPDATE orders SET session='dodo:pay_test'");
  const start = Date.now() - 60000;
  s.grant(s.contract(owner), { payment: "dodo:pay_test", subscription: "dodo:sub_test", plan: "starter",
    start, end: start + 28 * day, fee: null, tax: 0, invoice: null });
  s.run("UPDATE ai_contracts SET state='active'");
  const g = s.active(owner);
  await ai.activate(g.id);
  assert.equal(provider.keys.length, 1);
  const key = () => s.get("SELECT * FROM ai_keys WHERE grantId=?", g.id);
  provider.keys[0].limit = flags.cap / 1e6;
  s.run("UPDATE ai_keys SET cap=? WHERE grantId=?", flags.cap, g.id);
  const lots = creditLots(s, { api: { environment: "live", businessId: "merchant" }, product: "pdt_test" });
  const wiring = { enabled: () => flags.enabled, optedIn: id => id === owner && flags.consent,
    verifiedCap: (grant, k) => grant.id === g.id && k.hash === provider.keys[0].hash && flags.cap };
  s.creditSpend = creditSpend(s, wiring);
  function lot(id, remaining = 8000000, at = start, buyer = owner, state = "paid") {
    s.run(`INSERT INTO credit_orders(id,owner,mail,cents,credits,product,revision,created,payment,state)
      VALUES(?,?,'mail',1000,8000000,'pdt_test','extra-v2',?,?,?)`,
      id, buyer, at, state === "paid" ? "pay_" + id : null, state);
    if (state === "paid")
      s.run("INSERT INTO credit_lots(id,owner,payment,start,end,credits,spent) VALUES(?,?,?,?,?,8000000,?)",
        id, buyer, "pay_" + id, at, expiresAt(at), 8000000 - remaining);
  }
  const week = () => windowsFor(s, s.active(owner))[0];
  const reserve = (id, hold, verified = key(), record) =>
    s.reserve(owner, g.id, id, model, hold, verified.cap, record, s.funding, verified);
  const settle = (id, cost, generation = "gen-" + id) =>
    s.ledger.tx(() => settleInference(s, owner, id, generation, cost, {}));
  const initial = week().limit - left;
  if (initial) { reserve("initial", initial); settle("initial", initial); }
  const available = () => lots.summary(owner).available;
  const draft = (id = randomUUID(), authorize = async () => {}) => ai.draft(owner, { id, model, task: "ask", text: "Hello" }, authorize);
  return { s, ai, flags, provider, key, g, lot, reserve, settle, week, available, initial, draft, wiring };
}

test("pending and paid credits reserve funding once, including held funds after lot expiry", async t => {
  const { s, lot, reserve, settle, g } = await setup(t);
  const before = s.funding.snapshot();
  lot("pending", 0, Date.now(), "other", "pending");
  assert.equal(s.funding.snapshot().pending, before.pending + 8000000);
  s.run("UPDATE credit_orders SET state='expired' WHERE id='pending'");
  lot("one", 1100);
  assert.equal(s.funding.snapshot().paid, before.paid + 1100);
  reserve("mixed", 900);
  assert.equal(s.funding.snapshot().committed, before.committed + 1100);
  assert.equal(s.funding.snapshot().held, 900);
  assert.equal(s.funding.snapshot(expiresAt(g.start)).committed, 900);
  settle("mixed", 712);
  const after = s.funding.snapshot();
  assert.equal(after.capacity, before.capacity - 712);
  assert.equal(after.committed, before.committed + 388);
  assert.equal(after.held, 0);
  assert.equal(after.renewals, before.renewals);
  s.run("UPDATE credit_lots SET spent=-1");
  assert.throws(() => s.funding.snapshot(), /funding_unknown/);
});

test("weekly money first, then paid lots in expiry order, with one actual debit and no cross-owner use", async t => {
  const { s, reserve, settle, lot, week, g, initial } = await setup(t, 100);
  lot("other", 10000, Date.now() - 9 * day, "other");
  lot("later", 900);
  lot("early", 300, Date.now() - 2 * day);
  const rows = () => s.all("SELECT lotId,held,used FROM credit_spend ORDER BY position").map(r => [r.lotId, r.held, r.used]);
  reserve("turn", 750);
  assert.equal(s.active(owner).spent, initial + 100);
  assert.deepEqual(rows(), [["early", 300, null], ["later", 350, null]]);
  assert.throws(() => reserve("second", 1), /pending_reconciliation/);
  settle("turn", 475);
  settle("turn", 475);
  assert.deepEqual(rows(), [["early", 300, 300], ["later", 350, 75]]);
  assert.equal(s.active(owner).spent, initial + 100);
  assert.equal(creditOnKey(s, g), 375);
  assert.equal(week().remaining, 0);
  assert.throws(() => settle("turn", 476), /cost_conflict/);
  assert.throws(() => settle("turn", 475, "gen-other"), /generation_conflict/);
  assert.throws(() => reserve("turn", 1));
  assert.equal(creditOnKey(s, g), 375);
  t.mock.timers.tick(7 * day);
  assert.equal(week().remaining, 2000000);
});

test("a leap day lot whose anniversary comes first is used before an older purchase", async t => {
  const { s, reserve, lot } = await setup(t);
  lot("feb28", 100, Date.now() - day);
  lot("feb29", 100, Date.now() - 60000);
  reserve("leap", 20);
  assert.equal(s.get("SELECT lotId FROM credit_spend").lotId, "feb29");
});

test("a low receipt releases all extra holds, failures roll back and unknowns stay pending", async t => {
  const { s, reserve, settle, lot, available, week, initial } = await setup(t, 100);
  lot("one", 1000);
  assert.throws(() => reserve("failed", 600, undefined, () => { throw Error("audit failed"); }), /audit failed/);
  assert.equal(available(), 1000);
  assert.equal(week().remaining, 100);
  reserve("cheap", 600);
  settle("cheap", 7);
  assert.equal(available(), 1000);
  assert.equal(s.active(owner).spent, initial + 7);
  assert.equal(week().remaining, 93);
  reserve("unknown", 400);
  assert.throws(() => settle("unknown", 401), /pending_reconciliation/);
  assert.equal(available(), 693);
  assert.equal(s.active(owner).pending, 400);
  s.creditSpend = undefined;
  settle("unknown", 0);
  assert.equal(available(), 1000);
  assert.equal(week().remaining, 93);
});

test("consent, additional verified cap, subscription, pause, expiry, disputes and funding all fail closed", async t => {
  const { s, lot, key, reserve, flags, g, available, wiring } = await setup(t);
  lot("expired", 1000000, Date.now() - 367 * day);
  lot("valid", 4000);
  assert.equal(available(), 4000);
  s.creditSpend = creditSpend(s);
  assert.throws(() => reserve("off", 1), /weekly_limit/);
  s.creditSpend = creditSpend(s, wiring);
  flags.consent = false;
  assert.throws(() => reserve("consent", 1), /weekly_limit/);
  flags.consent = true;
  flags.cap = g.credits;
  assert.throws(() => reserve("unverified", 1), /weekly_limit/);
  s.run("UPDATE ai_keys SET cap=?", g.credits);
  assert.throws(() => reserve("none", 1), /weekly_limit/);
  flags.cap = g.credits + 300;
  s.run("UPDATE ai_keys SET cap=?", flags.cap);
  assert.throws(() => reserve("over", 301), /weekly_limit/);
  assert.throws(() => reserve("switched", 1, { ...key(), hash: "0".repeat(64) }), /weekly_limit/);
  s.run("UPDATE ai_periods SET ceiling=?", g.credits);
  assert.throws(() => reserve("custom", 1), /weekly_limit/);
  s.run("UPDATE ai_periods SET ceiling=NULL, frozen=1");
  assert.throws(() => reserve("paused", 1), /no_active_period/);
  s.run("UPDATE ai_periods SET frozen=0");
  s.run("UPDATE credit_lots SET frozen=1");
  assert.throws(() => reserve("dispute", 1), /weekly_limit/);
  s.run("UPDATE credit_lots SET frozen=0");
  s.run("UPDATE credit_orders SET state='review'");
  assert.throws(() => reserve("review", 1), /weekly_limit/);
  s.run("UPDATE credit_orders SET state='paid'");
  flags.total = 1;
  await s.funding.refresh();
  assert.throws(() => reserve("funds", 1), /funding_low/);
  assert.equal(available(), 4000);
});

test("actual inference path reserves before dispatch, verifies provider usage and reconciles late exactly once", async t => {
  const { s, ai, flags, provider, lot, draft, available, g, initial } = await setup(t, 2);
  lot("credit");
  flags.onDispatch = () => {
    assert.ok(available() < 8000000);
    assert.ok(s.active(owner).pending > 2);
  };
  provider.options.pending = true;
  const request = randomUUID();
  assert.equal((await draft(request)).pending, true);
  provider.options.pending = false;
  assert.equal(await ai.reconcile(owner, request), 4);
  assert.equal(await ai.reconcile(owner, request), 4);
  assert.equal(available(), 7999998);
  assert.equal(s.active(owner).spent, initial + 2);
  assert.equal(creditOnKey(s, g), 2);
  await assert.rejects(draft(request));
  assert.equal(provider.calls.length, 1);
  provider.keys[0].usage = (initial + 4) / 1e6;
  provider.options.reject = true;
  await assert.rejects(draft());
  assert.equal(provider.calls.length, 2);
  assert.equal(available(), 7999998);
  provider.keys[0].usage += .0001;
  await assert.rejects(draft(), /key_review/);
  assert.equal(provider.calls.length, 2);
});

test("revocation and key changes during authorization stop the turn before a provider call", async t => {
  const { draft, lot, flags, provider, available, s, key } = await setup(t);
  lot("one");
  let calls = 0;
  await assert.rejects(draft(randomUUID(), async () => {
    if (++calls === 2) flags.consent = false;
  }), /weekly_limit/);
  flags.consent = true;
  calls = 0;
  const prior = key();
  await assert.rejects(draft(randomUUID(), async () => {
    if (++calls === 2) s.run("UPDATE ai_keys SET cap=?", prior.cap - 100);
  }), /key_review/);
  s.run("UPDATE ai_keys SET cap=?", prior.cap);
  provider.keys[0].limit -= 1;
  await assert.rejects(draft(), /key_review/);
  provider.keys[0].limit += 1;
  calls = 0;
  await assert.rejects(draft(randomUUID(), async () => {
    if (++calls === 2) s.run("UPDATE credit_lots SET frozen=1");
  }), /weekly_limit/);
  s.run("UPDATE credit_lots SET frozen=0");
  assert.equal(provider.calls.length, 0);
  assert.equal(available(), 8000000);
  assert.equal(s.get("SELECT count(*) AS n FROM credit_spend").n, 0);
});

test("a late verified receipt cannot revive frozen or expired funds or debit the next week", async t => {
  const { lot, reserve, settle, s, week, available, g, initial } = await setup(t);
  lot("last", 200, Date.parse("2027-03-01T00:00:00Z"));
  lot("dispute", 900);
  reserve("stream", 1000);
  s.run("UPDATE credit_lots SET frozen=1 WHERE id='dispute'");
  s.run("UPDATE credit_orders SET state='review' WHERE id='dispute'");
  t.mock.timers.tick(7 * day);
  settle("stream", 430);
  settle("stream", 430);
  assert.equal(s.get("SELECT spent FROM credit_lots WHERE id='last'").spent, 8000000);
  assert.equal(s.get("SELECT frozen FROM credit_lots WHERE id='dispute'").frozen, 1);
  assert.equal(available(), 0);
  assert.equal(week().remaining, week().limit);
  assert.equal(s.active(owner).spent, initial);
  assert.equal(creditOnKey(s, g), 430);
});

test("credits never reduce the next weekly allowance and require separate room even on the last day", async t => {
  const { lot, reserve, settle, s, week, g, available, flags } = await setup(t);
  lot("one");
  flags.cap = g.credits + 400;
  s.run("UPDATE ai_keys SET cap=?", flags.cap);
  reserve("first", 300);
  settle("first", 240);
  for (let n = 1; n <= 3; ++n) {
    t.mock.timers.tick(7 * day);
    await s.funding.refresh();
    assert.equal(week().remaining, 2000000);
    reserve("week" + n, 2000000);
    settle("week" + n, 2000000);
  }
  t.mock.timers.tick(6 * day);
  await s.funding.refresh();
  assert.equal(s.active(owner).spent, g.credits);
  assert.equal(s.creditSpend.available(s.active(owner)), 160);
  assert.throws(() => reserve("excess", 161), /weekly_limit/);
  reserve("last", 160);
  settle("last", 160);
  assert.equal(s.active(owner).spent, g.credits);
  assert.equal(s.creditSpend.available(s.active(owner)), 0);
  assert.equal(available(), 7999600);
  assert.throws(() => reserve("cap", 1), /allowance_exhausted/);
});
