import test from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../ledger.mjs";
import { periods } from "./periods.mjs";

function setup() {
  const ledger = new Ledger(":memory:");
  const s = periods(ledger, "sandbox");
  for (const id of ["a", "b"]) ledger.issue(id);
  s.run("UPDATE ai_controls SET paused=0");
  s.referrals.attribute("a", s.referrals.code("b"));
  s.order("a", "plus");
  s.run("UPDATE ai_customers SET customer='ctm_a'");
  s.run("UPDATE orders SET session='txn_1'");
  s.run("UPDATE ai_contracts SET state='active'");
  const start = Date.now() - 10000;
  const event = {
    payment: "txn_1",
    subscription: "sub_a",
    plan: "plus",
    start,
    end: start + 30 * 86400000,
    tax: 0,
    fee: 145,
    invoice: null,
  };
  return { s, c: s.contract("a"), event };
}
test("deduplication, account, period and referral", () => {
  const { s, c, event } = setup();
  const id = s.grant(c, event);
  assert.equal(s.grant(c, event), id);
  assert.equal(s.current("b"), undefined);
  assert.equal(s.current("a", event.end), undefined);
  assert.equal(s.get("SELECT amount FROM ai_commissions").amount, 190);
  assert.throws(() => s.grant(c, { ...event, payment: "txn_2" }));
  assert.throws(() => s.reserve("b", id, "r", "openai/gpt-4.1-nano", 1, 100));
  s.reserve("a", id, "r", "openai/gpt-4.1-nano", 100, 100);
  assert.equal(s.current("a").pending, 100);
  assert.throws(() => s.reserve("a", id, "r2", "openai/gpt-4.1-nano", 1, 1000));
  s.ledger.settle("a", "r", "gen", 42);
  assert.equal(s.current("a").spent, 42);
  assert.throws(() => s.reserve("a", id, "r2", "openai/gpt-4.1-nano", 59, 100));
  s.freeze(event.payment, "refund");
  assert.throws(() => s.active("a"));
  assert.equal(s.get("SELECT state FROM ai_commissions").state, "withheld");
});
test("plan change effective only after a distinct paid renewal", () => {
  const { s, c, event } = setup();
  s.grant(c, event);
  s.run("UPDATE ai_contracts SET nextPlan='super'");
  const renewal = { ...event, payment: "txn_2", start: event.end, end: event.end + 28 * 86400000, plan: "super" };
  s.grant(c, renewal);
  assert.equal(s.current("a").credits, 15000000);
  assert.equal(s.current("a", event.end).credits, 70000000);
  assert.equal(s.get("SELECT count(*) n FROM ai_commissions").n, 1);
});
test("authority rejects pilot history and environment change", () => {
  const ledger = new Ledger(":memory:");
  ledger.issue("old");
  assert.throws(() => periods(ledger, "sandbox"), /pilot_data_refused/);
  assert.ok(ledger.authenticate(ledger.issue("old")));
  const { s } = setup();
  assert.throws(() => periods(s.ledger, "live"), /wrong_environment/);
});
