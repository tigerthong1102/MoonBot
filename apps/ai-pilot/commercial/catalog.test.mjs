import test from "node:test";
import assert from "node:assert/strict";
import {plans, scenario, planFor} from "./catalog.mjs";
test("monthly AI only, cents and micros",()=>{
  assert.deepEqual(plans.map(p=>[p.id,p.amount,p.allowance]),[["plus",1900,10000000],["super",9900,70000000],["ultra",19900,150000000]]);
  assert.ok(plans.every(p=>p.interval==="month" && p.currency==="USD" && !p.managedCloud));
  assert.throws(()=>planFor("annual"));
});
test("full use, funded upfront, referred",()=>{
  assert.deepEqual(plans.map(p=>scenario(p.id).contribution),[510,980,1040]);
  assert.deepEqual(plans.map(p=>scenario(p.id,{fundingBps:800}).contribution),[485,805,665]);
  assert.equal(scenario("ultra",{refund:19900}).contribution,-16870);
  assert.equal(scenario("ultra",{tax:500,refund:400,fxBps:200,gateway:100,support:800}).contribution,-1068);
  assert.throws(()=>scenario("plus",{use:101}));
});

test("preview and catalog use the same cost model, including the cents retained after a refund", async () => {
  const { estimatePeriod } = await import("./economics.js");
  for (const plan of plans)
    for (const use of [25, 50, 75, 100])
      for (const fundingBps of [550, 800]) {
        const inputs = { use, fundingBps, gateway: 100, support: 800, fxBps: 200 };
        assert.deepEqual(estimatePeriod(plan, inputs), scenario(plan.id, inputs));
      }
  const draft = { amount: 2295, allowance: 21400000 };
  assert.equal(estimatePeriod(draft, { refund: 2295 }).referral, 0);
  assert.equal(estimatePeriod(draft, { refund: 1000 }).referral, 129);
  assert.equal(estimatePeriod({ amount: 101, allowance: 10000 }, { use: 25 }).inference, 1);
  assert.equal(estimatePeriod(draft).contribution, -357);
});
