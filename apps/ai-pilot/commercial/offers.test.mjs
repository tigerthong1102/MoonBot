import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./paddle-fixture.mjs";
import { models } from "./offers.mjs";

test("catalog rejects monetary drift, stale approvals and sale of unavailable offers", async () => {
  const { s, b } = fixture();
  const { plans } = s.catalog.read();
  for (const patch of [
    { amount: 1 },
    { allowance: 100 },
    { managedCloud: true },
    { currency: "VND" },
    { interval: "year" },
    { concurrency: 4 },
    { models: [] },
    { models: ["test"] },
    { daily: 100, weekly: 90 },
    { daily: -1 },
  ]) {
    assert.throws(
      () => s.catalog.publish("founder", 1, [{ ...plans[0], ...patch }, ...plans.slice(1)]),
      /invalid_catalog/,
    );
  }
  plans[0].available = false;
  assert.equal(s.catalog.publish("founder", 1, plans), 2);
  assert.throws(() => s.catalog.publish("founder", 1, plans), /stale_catalog/);
  await assert.rejects(
    b.checkout("buyer", "buyer@example.org", "plus", async () => {}, 2),
    /sale_paused/,
  );
  assert.equal(s.contract("buyer"), undefined);
});
test("catalog change while authorizing payment prevents a stale sale", async () => {
  const { s, checkout } = fixture();
  const { plans } = s.catalog.read();
  await assert.rejects(fixtureCheckout(), /stale_catalog/);
  async function fixtureCheckout() {
    const result = checkout();
    s.catalog.publish("founder", 1, plans);
    return result;
  }
  assert.equal(s.contract("buyer"), undefined);
});
test("pinned limits count holds and actual costs, within the paid period", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { s, b, t } = fixture();
  const { plans } = s.catalog.read();
  Object.assign(plans[0], { models: [models[1]], concurrency: 2, daily: 500, weekly: 700 });
  s.catalog.publish("founder", 1, plans);
  await b.checkout("buyer", "buyer@example.org", "plus", async () => {}, 2);
  s.catalog.publish("founder", 2, s.catalog.read(1).plans);
  await b.reconcile(t.id);
  const g = s.active("buyer");
  assert.equal(g.revision, 2);
  const reserve = (id, n, model = models[1]) => s.reserve("buyer", g.id, id, model, n, g.credits);
  assert.throws(() => reserve("a", 1, models[0]), /model_unavailable/);
  reserve("a", 400);
  assert.throws(() => reserve("b", 101), /daily_limit/);
  reserve("b", 100);
  assert.throws(() => reserve("c", 1), /pending_reconciliation/);
  s.ledger.settle("buyer", "a", "gen-a", 300);
  reserve("c", 100);
  s.ledger.settle("buyer", "b", "gen-b", 100);
  ctx.mock.timers.tick(86400001);
  assert.throws(() => reserve("d", 201), /weekly_limit/);
  reserve("d", 200);
  assert.equal(s.current("buyer").spent, 700);
});
test("monthly plans carry mandatory limits even when optional limits are removed",async()=>{
  const {s}=fixture();
  const {planWindows}=await import("./offers.mjs");
  const plans=s.catalog.read().plans;
  assert.deepEqual(plans.map(p=>planWindows(p).map(w=>[w.hours,w.limit])),[
    [[5,750000],[168,3750000]],[[168,17500000]],[[168,37500000]],
  ]);
  assert.equal(planWindows({...plans[0],weekly:9000000}).at(-1).limit,3750000);
});
test("Plus denies excess, retains unresolved holds, restores settled headroom and still caps the week",async(ctx)=>{
  ctx.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const {s,b,t}=fixture();
  await b.checkout("buyer","buyer@example.org","plus",async()=>{},1);
  await b.reconcile(t.id);
  const g=s.active("buyer");
  const reserve=(id,n)=>s.reserve("buyer",g.id,id,models[0],n,g.credits);
  const windows=()=>s.catalog.windowBalances(g,s.catalog.read().plans[0]);
  const age=()=>ctx.mock.timers.tick(18000001);
  reserve("a",750000);
  age();
  assert.equal(windows()[0].remaining,0);
  assert.equal(windows()[0].nextAt,null);
  s.ledger.settle("buyer","a","gen-a",750000);
  for (let i=0;i<4;i++){
    const debit = i === 3 ? 500000 : 750000;
    reserve("b"+i,debit);
    s.ledger.settle("buyer","b"+i,"gen-b"+i,debit);
    assert.throws(()=>reserve("blocked",250001),/five_hour_limit/);
    assert.ok(windows()[0].nextAt>Date.now());
    age();
  }
  assert.throws(()=>reserve("blocked",1),/weekly_limit/);
  assert.equal(s.current("buyer").spent,3500000);
  ctx.mock.timers.setTime(g.start + 7 * 86400000);
  reserve("again",1);
  assert.equal(s.current("buyer").spent,3500001);
});
test("each owner has independent rolling usage and an unshared grant",async()=>{
  const {inferenceFixture}=await import("./inference-fixture.mjs");
  const {s}=inferenceFixture();
  const a=s.active("a"),b=s.active("b");
  assert.notEqual(a.id,b.id);
  const balances=g=>s.catalog.windowBalances(g,s.catalog.read().plans[0]).map(w=>w.remaining);
  s.reserve("a",a.id,"one",models[0],750000,a.credits);
  assert.deepEqual(balances(a),[0,2750000]);
  assert.deepEqual(balances(b),[750000,3500000]);
  assert.throws(()=>s.reserve("b",a.id,"wrong",models[0],1,b.credits),/allowance_exhausted/);
  s.reserve("b",b.id,"two",models[0],1,b.credits);
  assert.equal(s.current("b").spent,1);
  assert.equal(s.current("a").spent,750000);
});
test("recovery skips expirations that leave a legacy customer at or above the new cap",async()=>{
  const {inferenceFixture}=await import("./inference-fixture.mjs");
  const {s}=inferenceFixture();
  const g=s.active("a");
  const window=()=>s.catalog.windowBalances(g,s.catalog.read().plans[0])[0];
  const now=Date.now();
  for(const [id,amount] of [["first",100000],["second",100000],["last",750000]]){
    s.reserve("a",g.id,id,models[0],amount,g.credits);
    s.ledger.settle("a",id,"gen-"+id,amount);
    s.run("UPDATE requests SET created=? WHERE id=?",now-20000000,id);
  }
  s.run("UPDATE requests SET created=?+CASE id WHEN 'first' THEN 0 WHEN 'second' THEN 1000 ELSE 2000 END",now-3000);
  assert.equal(window().remaining,0);
  assert.equal(window().nextAt,now-1000+18000000);
  s.run("UPDATE requests SET state='held' WHERE id='last'");
  assert.equal(window().nextAt,null);
});
