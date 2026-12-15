import assert from "node:assert/strict";
import test from "node:test";
import {setup} from "./ken-fixture.mjs";

for (const action of ["revoke","delete","logout","history","replace"]) {
  test("discard staged Ken content on "+action,async t=>{
    const {body,post,s,calls,options,f,ai}=await setup(t);
    const {id,revision}=body;
    options.pending=true;
    assert.notEqual((await post(body)).status,200);
    const db=f.ledger.db;
    const entry=()=>db.prepare("SELECT * FROM opc_deliveries WHERE owner='a'").get();
    const {request,session}=entry();
    if(action==="logout") db.prepare("DELETE FROM mobile_sessions WHERE handle=?").run(session);
    else if(action==="history") db.prepare("INSERT OR REPLACE INTO mobile_history_generations VALUES('a',1)").run();
    else {
      const cookie=await f.login("a");
      const profile={version:1,approved:true,name:"New",stage:"new",template:"saas",goal:"Another goal",
        product:"New",audience:"New",source:"New",locale:"en",consent:false};
      const result=await f.call("/opc",cookie,{account:"a",action,id,revision,confirm:id,profile});
      assert.equal(result.status,200);
    }
    assert.equal(entry(),undefined);
    options.pending=false;
    await ai.reconcile("a",request);
    const visit=await post({action:"visit",id});
    if(visit.status===200) assert.deepEqual((await visit.json()).tasks,[]);
    assert.equal(s.active("a").spent,4);
    assert.equal(calls.length,1);
  });
}
for(const action of ["pause","revoke","marketing"]) {
  test("company changes in flight preserve the receipt and respect "+action,async t=>{
    const {body,post,s,calls,options,f}=await setup(t);
    const {id,revision}=body;
    const cookie=await f.login("a");
    let updated;
    options.dispatch=async()=>{
      const result=action==="marketing" ? await post({action:"draft",kind:"marketing",id,revision}) :
        await f.call("/opc",cookie,{account:"a",action,id,revision,confirm:id});
      updated=await result.json();
      return {id:calls[0].id,model:body.model,usage:{cost:0.0000033,is_byok:false},
        choices:[{finish_reason:"stop",message:{content:"Original answer"}}]};
    };
    assert.notEqual((await post(body)).status,200);
    assert.ok(updated.revision>revision);
    assert.equal(s.active("a").spent,4);
    assert.equal(s.active("a").pending,0);
    const reload=await post({action:action==="pause"?"resume":"visit",id,revision:updated.revision});
    assert.equal(reload.status,200);
    const record=await reload.json();
    if(action==="revoke") {
      assert.equal(record.revoked,true);
      assert.deepEqual(record.tasks,[]);
    } else {
      assert.equal(record.tasks.find(t=>t.ken).output,"Original answer");
      assert.equal(record.tasks.length,action==="marketing"?2:1);
    }
    assert.equal(f.ledger.db.prepare("SELECT count(*) n FROM opc_deliveries").get().n,0);
    assert.equal(calls.length,1);
  });
}
test("company access alone cannot restore a frozen grant, and expired handoffs are discarded",async t=>{
  const {body,post,s,options,f,ai}=await setup(t);
  const {id}=body;
  options.pending=true;
  assert.notEqual((await post(body)).status,200);
  const {request,period}=s.get("SELECT request,period FROM ai_ken_plans WHERE owner='a'");
  options.pending=false;
  await ai.reconcile("a",request);
  f.settings.opcOwners=["a"];
  s.run("UPDATE ai_periods SET frozen=1 WHERE grantId=?",period);
  const load=async()=> {
    const result=await post({action:"visit",id});
    assert.equal(result.status,200);
    return result.json();
  };
  assert.deepEqual((await load()).tasks,[]);
  const db=f.ledger.db;
  db.prepare("UPDATE opc_deliveries SET expires=1 WHERE owner='a'").run();
  s.run("UPDATE ai_periods SET frozen=0 WHERE grantId=?",period);
  const refreshed=await load();
  assert.deepEqual(refreshed.tasks,[]);
  assert.equal(refreshed.ken,undefined);
  assert.equal(db.prepare("SELECT count(*) n FROM opc_deliveries").get().n,0);
});
for (const order of ["brief-first","ken-first","during-reconciliation"]) {
  test("a free daily brief and a metered plan are independent: "+order,async t=>{
    const {body,post,s,calls,options,ai,f}=await setup(t);
    const {id}=body;
    const visit=async()=> (await post({action:"visit",id})).json();
    const schedule=async()=>{
      const db=f.ledger.db;
      db.prepare(`UPDATE opc_companies SET state=json_set(state,'$.schedule',json(?)) WHERE id=?`)
        .run(JSON.stringify({time:"08:00",timeZone:"UTC",nextAt:1}),id);
      return visit();
    };
    if(order==="brief-first"){
      const record=await schedule();
      assert.equal(record.tasks[0].kind,"brief");
      assert.ok(record.ken);
      body.revision=record.revision;
    }
    options.pending=order==="during-reconciliation";
    const r=await post(body);
    if(options.pending){
      assert.notEqual(r.status,200);
      assert.equal((await schedule()).tasks[0].kind,"brief");
      options.pending=false;
      await ai.reconcile("a",s.get("SELECT request FROM ai_ken_plans WHERE owner='a'").request);
    } else assert.equal(r.status,200);
    if(order==="ken-first") await schedule();
    const record=await visit();
    assert.deepEqual(record.tasks.map(t=>t.kind).sort(),["brief","ken"]);
    const ken=record.tasks.find(t=>t.ken);
    const brief=record.tasks.find(t=>t.kind==="brief");
    assert.equal(ken.providerCostMicros,4);
    assert.equal(brief.providerCostMicros,0);
    assert.equal(record.ken,undefined);
    const result=await post({action:"accept",id,revision:record.revision,task:ken.id});
    assert.equal(result.status,200);
    const next=await result.json();
    assert.equal(next.tasks.find(t=>t.id===brief.id).status,"review");
    assert.equal(next.tasks.find(t=>t.id===ken.id).status,"accepted");
    assert.equal((await post({action:"draft",id,revision:next.revision,kind:"ken"})).status,400);
    assert.equal(calls.length,1);
    assert.equal(s.active("a").spent,4);
  });
}
test("legacy pilot Ken briefs retain their receipts and no longer displace a daily draft",async t=>{
  const {body,post,f,calls}=await setup(t);
  const {id}=body;
  const original=await (await post(body)).json();
  f.ledger.db.prepare(`UPDATE opc_companies SET state=json_set(state,'$.tasks[0].kind','brief') WHERE id=?`).run(id);
  const record=await (await post({action:"read",id})).json();
  assert.ok(record.available.includes("brief"));
  assert.equal(record.ken,undefined);
  assert.deepEqual(record.tasks,original.tasks);
  const draft=await (await post({action:"draft",id,revision:record.revision,kind:"brief"})).json();
  assert.deepEqual(draft.tasks.map(t=>t.kind),["brief","ken"]);
  assert.equal(draft.tasks[1].providerCostMicros,4);
  assert.equal(calls.length,1);
});

for (const delayed of [false,true])
  test("a cut-off Ken plan cannot be approved or billed twice, delayed receipt: "+delayed,async t=>{
    const {body,post,s,calls,options,f,ai}=await setup(t);
    options.reply="Promise delivery tomorrow and apply a discount of";
    options.truncated=true;
    options.pending=delayed;
    const r=await post(body);
    const visit=()=>post({action:"visit",id:body.id}).then(r=>r.json());
    if (delayed) {
      assert.notEqual(r.status,200);
      assert.deepEqual((await visit()).tasks,[]);
      const {request}=s.get("SELECT request FROM ai_ken_plans WHERE owner='a'");
      await f.reopen();
      options.pending=false;
      await ai.reconcile("a",request);
    } else assert.equal(r.status,200);
    const record=delayed?await visit():await r.json();
    assert.equal(record.tasks.length,1);
    const [task]=record.tasks;
    assert.equal(task.status,"rejected");
    assert.equal(task.incomplete,true);
    assert.match(task.output,/incomplete/i);
    assert.doesNotMatch(task.output,/discount/);
    assert.equal(task.modelCalls,1);
    assert.equal(task.providerCostMicros,4);
    assert.equal(record.ken,undefined);
    const accept=await post({action:"accept",id:body.id,revision:record.revision,task:task.id});
    assert.equal(accept.status,409);
    assert.notEqual((await post(body)).status,200);
    assert.deepEqual((await visit()).tasks,[task]);
    assert.equal(calls.length,1);
    assert.equal(s.active("a").spent,4);
    assert.equal(s.active("b").spent,0);
  });

for (const [reason,choice] of [
  ["empty", {finish_reason:"stop",message:{content:null}}],
  ["whitespace", {finish_reason:"stop",message:{content:"  "}}],
  ["missing finish", {message:{content:"Partial answer"}}],
  ["filtered", {finish_reason:"content_filter",message:{content:"Partial answer"}}],
  ["refusal", {finish_reason:"stop",message:{content:"Partial answer",refusal:"Refused"}}],
]) test("Ken keeps the charge but withholds unusable text: "+reason,async t=>{
  const {body,post,s,calls,options}=await setup(t);
  options.dispatch=async()=>({id:calls[0].id,model:body.model,usage:{cost:0.0000033,is_byok:false},choices:[choice]});
  const response=await post(body);
  assert.equal(response.status,200);
  const [task]=(await response.json()).tasks;
  assert.equal(task.status,"rejected");
  assert.match(task.output,/incomplete/i);
  assert.doesNotMatch(task.output,/Partial answer/);
  assert.equal(task.providerCostMicros,4);
  assert.equal(s.active("a").spent,4);
  assert.equal(s.active("a").pending,0);
  assert.equal(calls.length,1);
});

test("a legacy pending handoff cannot prove completion after upgrade, even if the text looks like a new envelope",async t=>{
  const {body,post,s,calls,options,f,ai,session}=await setup(t);
  options.pending=true;
  assert.notEqual((await post(body)).status,200);
  const db=f.ledger.db;
  const row=db.prepare("SELECT * FROM opc_deliveries WHERE owner='a'").get();
  const purpose=["opc-delivery-v1",row.company,row.task,row.request,row.expires];
  const old=session.seal(purpose,JSON.stringify({output:"Legacy partial answer",incomplete:false}));
  db.prepare("UPDATE opc_deliveries SET sealed=? WHERE owner='a'").run(old);
  await f.reopen();
  options.pending=false;
  await ai.reconcile("a",row.request);
  const visit=()=>post({action:"visit",id:body.id}).then(r=>r.json());
  const record=await visit();
  const [task]=record.tasks;
  assert.equal(task.status,"rejected");
  assert.match(task.output,/could not be verified/);
  assert.doesNotMatch(task.output,/Legacy partial/);
  assert.equal(task.providerCostMicros,4);
  assert.deepEqual((await visit()).tasks,[task]);
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
});
