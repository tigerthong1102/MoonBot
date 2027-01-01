import assert from "node:assert/strict";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { windowsFor } from "./allowance.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import { inference, models } from "./inference.mjs";
import { periods } from "./periods.mjs";
import { applyPaidUpgrade, upgradeCarryUsed } from "./upgrade-allowance.mjs";

const day = 86400000;
const week = 7 * day;
const start = Date.parse("2026-02-22T11:01:33.410Z");
const buyer = "buyer";
const subscription = "dodo:sub_one";

async function setup(t, { live = false, referrals = false, aiBps } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: start + day });
  const s = periods(new Ledger(":memory:"), live ? "live" : "sandbox", { commercial: true });
  t.after(() => s.db.close());
  s.run("UPDATE ai_controls SET paused=0");
  let provider;
  if (live) {
    const { config, api, keys, calls, options, s: fixture } = inferenceFixture();
    fixture.db.close();
    options.limit = options.credits.total_credits = 500;
    const ai = inference(s, {
      ...config, environment: "live",
      liveFunding: { workspace: config.workspace, ceilingMicros: 500000000, reserveMicros: 1000000 },
    }, api);
    await ai.funding();
    provider = { ai, keys, calls };
  }
  s.ledger.issue(buyer);
  if (referrals) {
    s.ledger.issue("affiliate");
    s.referrals.publish("admin", 1, {
      ...s.referrals.policy(), periods: 2, renewals: true, eligiblePlans: ["plus", "plus"],
    });
    s.referrals.attribute(buyer, s.referrals.code("affiliate"), 2);
  }
  const revision = aiBps === undefined ? 1 : s.catalog.publish("admin", 1, s.catalog.read().plans, aiBps);
  s.order(buyer, "plus", revision);
  s.run("UPDATE ai_customers SET customer='dodo:cus_buyer'");
  s.run("UPDATE orders SET session='dodo:pay_original'");
  const receipt = {
    payment: "dodo:pay_original", subscription, plan: "plus",
    start, end: start + 30 * day, tax: 100, fee: null, invoice: null,
  };
  const grantId = s.grant(s.contract(buyer), receipt);
  s.run("UPDATE ai_contracts SET state='active',renew=1");
  const upgrade = {
    grantId, payment: "dodo:pay_extra", subscription, amount: 1033, tax: 103, plan: "plus",
    start: Date.now(), end: Date.now() + 30 * day,
  };
  const reserve = (id, amount, grant = s.active(buyer)) =>
    s.reserve(buyer, grant.id, id, models[0], amount, grant.credits);
  const pay = (id, amount) => {
    reserve(id, amount);
    s.ledger.settle(buyer, id, "gen-" + id, amount);
  };
  const plan = name => s.catalog.read().plans.find(p => p.id === name);
  const balance = () => windowsFor(s, s.active(buyer)).at(-1);
  return { s, receipt, upgrade, reserve, pay, plan, balance, ...provider };
}
import {upgradePrice} from "./upgrade-pricing.mjs";
import {monthlyJobs} from "../../../cloudflare/billing-live/monthly-jobs.mjs";
for(const consumed of [false,true])test("same account upgrades Plus to Pro with "+(consumed?"two used windows":"time credit"), async t=>{
 const {ai,keys,s,upgrade,plan,pay}=await setup(t,{live:true});
 s.db.exec(`CREATE TABLE monthly_pending(orderId TEXT PRIMARY KEY,nextAt INTEGER,attempts INTEGER,review INTEGER);
 CREATE TABLE hosted_payment_notices(payment TEXT PRIMARY KEY,orderId TEXT,observed INTEGER);
 CREATE TABLE hosted_events(state TEXT,nextAt INTEGER);
 CREATE TABLE monthly_retry(grantId TEXT PRIMARY KEY,nextAt INTEGER DEFAULT 0,attempts INTEGER DEFAULT 0);`);
 await ai.activate(upgrade.grantId);
 assert.equal(keys[0].limit,16);
 const spend=()=>pay(crypto.randomUUID(),windowsFor(s,s.active(buyer)).find(x=>x.fixed).remaining);
 if(consumed)spend();
 t.mock.timers.tick(week);
 await ai.funding();
 if(consumed)spend();
 const old=s.active(buyer),quote=upgradePrice(old,plan('plus'),plan('pro'),Date.now());
 assert.equal(old.plan,'plus');assert.equal(keys[0].disabled,false);
 assert.equal(keys.length,1);
 const paid={...upgrade,plan:'pro',amount:quote.amount,start:Date.now(),end:Date.now()+30*day,carryUsed:upgradeCarryUsed(old,plan('pro'),quote.amount)};
 const id=applyPaidUpgrade(s,paid);
 assert.equal(id,applyPaidUpgrade(s,paid));
 assert.equal(s.active(buyer).plan,'pro');
 s.availableModels=()=>models; const jobs=monthlyJobs(s,{drain:async()=>{}},ai,()=>0);
 await jobs.tick();await jobs.tick();
 assert.equal(keys.length,2);
 assert.equal(keys[0].disabled,true);assert.equal(keys[1].disabled,false);
 assert.notEqual(keys[0].hash,keys[1].hash);
 assert.equal(keys[1].limit,40);
 assert.equal(Date.parse(keys[1].expires_at),paid.end);
 assert.equal(windowsFor(s,s.active(buyer)).find(x=>x.fixed).nextAt,paid.start+week);
 console.log({spent:old.spent,additional:quote.amount,newLimit:keys[1].limit,oldDisabled:keys[0].disabled});
});
