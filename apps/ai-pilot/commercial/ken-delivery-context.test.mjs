import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import test from "node:test";
import {Fault} from "../fault.mjs";
import {mobileSessions} from "../mobile-sessions.mjs";
import {companyStore,managedPlan,managedSource} from "../opc.mjs";
import {pendingMemoryWork,planDelivery} from "../opc-delivery.mjs";
import {includeKenOffer,kenSource,kenTurn} from "../opc-ken-turn.mjs";
import {kenMemory} from "../opc-memory.mjs";
import {consumption} from "./consumption.mjs";
import {inferenceFixture} from "./inference-fixture.mjs";

function fixture(t,sourceKind) {
  const {s,ai,calls,options}=inferenceFixture();
  const {db}=s;
  t.after(()=>db.close());
  const {ken}=consumption(s,ai,["a"]);
  db.exec("CREATE TABLE mobile_history_generations(owner TEXT PRIMARY KEY,generation INTEGER)");
  const sessions=mobileSessions(db);
  const login=owner=>{
    const token=sessions.issue(null,owner,"fixture",true);
    return sessions.read({headers:{authorization:"Bearer "+token}},true);
  };
  const session=login("a");
  const pendingCompany=(owner,id)=>deliveries.pending(owner,id) || ken.held(owner,id);
  const company=companyStore(db,{pendingCompany,pendingMemory:pendingMemoryWork(db,pendingCompany,()=>ken)});
  const deliveries=planDelivery(db,company);
  const tx=work=>db.isTransaction ? work() : s.ledger.tx(work);
  const run=body=>tx(()=>company("a",body));
  const {id}=run({action:"create",version:0,profile:{version:1,approved:true,consent:false,
    locale:"en",template:"unknown",stage:"new",name:"Studio",goal:"Sales",product:"Shoes",audience:"Sports",source:"Owner"}});
  const read=()=>run({action:managedSource,id});
  const update=(action,fields={})=>run({action,id,revision:read().revision,...fields});
  function previous(fields) {
    const task=randomUUID();
    update(managedPlan,{result:{id:task,ken:true,output:"Prior draft",model:"sample",modelCalls:1,providerCostMicros:4,...fields}});
    return task;
  }
  const first=previous();
  let after=first;
  if (sourceKind==="outcome") {
    after=previous({after:first,contextFrom:first,question:"Improve it."});
    update("accept",{task:after});
    update("kenOutcome",{task:after,confirm:after,outcome:"Fewer returns."});
  }
  const {revision}=read();
  const quote=ken.offer("a",id,revision);
  const body={account:"a",id,confirm:id,revision,model:quote.models[0],period:quote.period,limit:quote.limit,
    action:sourceKind==="outcome"?"kenAdapt":"kenAsk",after,question:"What next?",
    ...(sourceKind==="outcome"?{outcomeFrom:after}:sourceKind==="draft"?{contextFrom:after}:{})};
  const turn=kenTurn(body);
  const source=()=>kenSource(read(),turn,kenMemory(db,"a",id));
  const stage=(profile,answer)=>{
    const staged=tx(()=>deliveries.stage(session,id,revision,profile,answer));
    if (!staged) throw new Fault(409,"opc_changed");
  };
  const submit=()=>ken.plan("a",body,async()=>{},source,stage,turn);
  const recover=(client=session)=>tx(()=>deliveries.restore(client,read(),ken));
  const pending=()=>deliveries.pending("a",id);
  const reject=()=>update("reject",{task:first});
  options.pending=true;
  options.reply="Follow-up answer";
  return {s,ai,calls,options,ken,session,id,revision,body,source,submit,recover,pending,read,reject,update,login,run};
}

function note(id,other) {
  return {action:"memorySave",id,item:{key:"",revision:0,title:"Details",kind:"note",note:"Original source",
    location:"",approved:true,companyIds:other?[id,other]:[id],workIds:[]}};
}

for (const via of ["recovery","linked memory write"]) {
  test("a second session retires only a paid invalidation through "+via,async t=>{
    const {s,ai,calls,options,ken,id,revision,body,submit,recover,pending,read,login,run}=fixture(t,"order");
    const other=login("a"),foreign=login("b");
    const profile={...read().profile,approved:true};
    const revoked=run({action:"create",version:1,profile:{...profile,name:"Removed"}});
    const sibling=run({action:"create",version:2,profile:{...profile,name:"Other"}});
    run(note(id,revoked.id));
    const prior=read().tasks;
    options.dispatch=async()=>{
      const {memoryRevision}=run({action:"read",id:revoked.id});
      run({action:"revoke",id:revoked.id,revision:revoked.revision,confirm:revoked.id,memoryRevision});
      return {id:calls[0].id,model:body.model,usage:{cost:0.0000033,is_byok:false},
        choices:[{finish_reason:"stop",message:{content:"Obsolete answer"}}]};
    };
    await assert.rejects(submit(),{message:"opc_changed"});
    const {task,request}=pending();
    const write=()=>run(note(sibling.id,id));
    assert.equal(recover(other),undefined);
    assert.throws(write,{message:"opc_busy"});
    assert.equal(read().revision,revision);
    options.pending=false;
    await ai.reconcile("a",request);
    const paid=ken.receipt("a",id,task,request);
    assert.equal(paid.providerCostMicros,4);
    assert.equal(recover(foreign),undefined);
    run(note(sibling.id));
    assert.equal(pending().request,request);
    assert.equal(read().revision,revision);
    if (via==="recovery") assert.equal(recover(other),true);
    assert.equal(write().revision,1);
    assert.equal(pending(),undefined);
    assert.equal(recover(other),undefined);
    assert.equal(recover(),undefined);
    assert.equal(read().revision,revision+1);
    assert.equal(run({action:"read",id:sibling.id}).revision,sibling.revision);
    assert.deepEqual(read().tasks,prior);
    assert.deepEqual(ken.receipt("a",id,task,request),paid);
    assert.equal(calls.length,1);
    assert.equal(s.active("a").spent,4);
  });
}

for (const kind of ["memory","draft","outcome"]) for (const via of ["recovery","linked memory write"]) {
  test("a second session retires "+kind+" withdrawn after staging through "+via,async t=>{
    const {s,ai,calls,options,ken,id,revision,body,submit,recover,pending,read,reject,login,run}=
      fixture(t,kind==="memory"?"order":kind);
    const other=login("a"),foreign=login("b");
    const profile={...read().profile,approved:true};
    const sibling=run({action:"create",version:1,profile:{...profile,name:"Other"}});
    const shared=kind==="memory" && run({action:"create",version:2,profile:{...profile,name:"Shared"}});
    if (shared) run(note(id,shared.id));
    await assert.rejects(submit(),{message:"pending_reconciliation"});
    const {task,request}=pending();
    const metadata=()=>s.get("SELECT * FROM opc_delivery_dependencies WHERE owner=? AND company=?","a",id);
    const checks=metadata();
    assert.equal(checks.revision,revision);
    assert.match(checks[kind],/^[0-9a-f]{64}$/);
    for (const text of [body.question,body.after,options.reply,"Original source","Prior draft","Fewer returns."])
      assert.equal(JSON.stringify(checks).includes(text),false);
    if (shared) {
      const {memoryRevision}=run({action:"read",id:shared.id});
      run({action:"revoke",id:shared.id,revision:shared.revision,confirm:shared.id,memoryRevision});
    } else reject();
    const before=read();
    const write=()=>run(note(sibling.id,id));
    assert.equal(recover(other),undefined);
    assert.throws(write,{message:"opc_busy"});
    assert.equal(pending().request,request);
    options.pending=false;
    await ai.reconcile("a",request);
    const paid=ken.receipt("a",id,task,request);
    assert.equal(paid.providerCostMicros,4);
    assert.equal(recover(foreign),undefined);
    run(note(sibling.id));
    assert.equal(pending().request,request);
    if (via==="recovery") assert.equal(recover(other),true);
    assert.equal(write().revision,1);
    assert.equal(pending(),undefined);
    assert.equal(metadata(),undefined);
    assert.equal(recover(),undefined);
    assert.equal(recover(other),undefined);
    assert.equal(read().revision,before.revision+Number(before.revision===revision));
    assert.equal(run({action:"read",id:sibling.id}).revision,sibling.revision);
    assert.deepEqual(read().tasks,before.tasks);
    assert.deepEqual(ken.receipt("a",id,task,request),paid);
    assert.equal(calls.length,1);
    assert.equal(s.active("a").spent,4);
    assert.equal(s.active("a").pending,0);
  });
}

test("older encrypted deliveries without checks remain bound to their original session",async t=>{
  const {s,ai,calls,options,id,submit,recover,pending,read,reject,login,run}=fixture(t,"draft");
  const other=login("a");
  await assert.rejects(submit(),{message:"pending_reconciliation"});
  const {request}=pending();
  s.run("DELETE FROM opc_delivery_dependencies WHERE owner=? AND company=?","a",id);
  reject();
  const before=read();
  options.pending=false;
  await ai.reconcile("a",request);
  assert.equal(recover(other),undefined);
  assert.throws(()=>run(note(id)),{message:"opc_busy"});
  assert.equal(pending().request,request);
  assert.equal(recover(),true);
  assert.deepEqual(read(),before);
  assert.equal(calls.length,1);
});

test("a second session cannot restore or discard a paid answer by writing memory",async t=>{
  const {ai,calls,options,id,submit,recover,pending,read,login,run}=fixture(t,"order");
  const other=login("a");
  await assert.rejects(submit(),{message:"pending_reconciliation"});
  const {request,task}=pending();
  options.pending=false;
  await ai.reconcile("a",request);
  assert.equal(recover(other),undefined);
  assert.throws(()=>run(note(id)),{message:"opc_busy"});
  assert.equal(pending().request,request);
  assert.equal(recover(),true);
  assert.equal(read().tasks[0].id,task);
  assert.equal(read().tasks[0].output,options.reply);
  assert.equal(calls.length,1);
});

for (const kind of ["draft","outcome"]) for (const timing of ["during inference","after staging"]) {
  test("rejecting the source of a Ken "+kind+" "+timing+" keeps only its paid receipt",async t=>{
    const {s,ai,calls,options,ken,session,id,revision,body,source,submit,recover,pending,read,reject}=fixture(t,kind);
    if (timing==="during inference") options.dispatch=async()=>{
      reject();
      return {id:calls[0].id,model:body.model,usage:{cost:0.0000033,is_byok:false},
        choices:[{finish_reason:"stop",message:{content:options.reply}}]};
    };
    await assert.rejects(submit(),{message:timing==="during inference"?"opc_changed":"pending_reconciliation"});
    const {task,request,expires,sealed}=pending();
    if (timing==="after staging") reject();
    else assert.deepEqual(JSON.parse(session.open(["opc-delivery-v2",id,task,request,expires],sealed)),
      {invalidated:true,quotedRevision:revision});
    const rejected=read();
    assert.throws(source,{message:"opc_changed"});
    assert.equal(recover(),undefined);
    assert.equal(pending().request,request);
    options.pending=false;
    await ai.reconcile("a",request);
    const receipt=()=>ken.receipt("a",id,task,request);
    const paid=receipt();
    assert.equal(paid.providerCostMicros,4);
    assert.equal(recover(),true);
    assert.equal(pending(),undefined);
    assert.equal(recover(),undefined);
    assert.deepEqual(read(),rejected);
    const view={id,revision:rejected.revision};
    includeKenOffer(view,rejected,ken,"a",kenMemory(s.db,"a",id));
    assert.ok(view.kenNext);
    assert.equal(view.kenNext.contextFrom,undefined);
    assert.equal(view.kenNext.outcomeFrom,undefined);
    await assert.rejects(submit(),{message:"work_changed"});
    assert.deepEqual(receipt(),paid);
    assert.equal(calls.length,1);
    assert.equal(s.active("a").spent,4);
    assert.equal(s.active("a").pending,0);
  });
}

for (const kind of ["order","draft","outcome"]) {
  test("Ken "+kind+" recovery survives an unrelated change without another call",async t=>{
    const {s,ai,calls,options,id,submit,recover,pending,read,reject,update,login,run}=fixture(t,kind);
    await assert.rejects(submit(),{message:"pending_reconciliation"});
    const {task,request}=pending();
    if (kind==="order") reject();
    else if (kind==="draft") update("draft",{kind:"marketing"});
    else update("pause");
    options.pending=false;
    await ai.reconcile("a",request);
    if (kind==="outcome") {
      assert.equal(recover(),undefined);
      update("resume");
    }
    const prior=read().tasks;
    assert.equal(recover(login("a")),undefined);
    assert.throws(()=>run(note(id)),{message:"opc_busy"});
    assert.equal(pending().request,request);
    assert.equal(recover(),true);
    assert.equal(recover(),undefined);
    const result=read().tasks;
    assert.equal(result[0].id,task);
    assert.equal(result[0].output,options.reply);
    assert.deepEqual(result.slice(1),prior);
    assert.equal(calls.length,1);
    assert.equal(s.active("a").spent,4);
  });
}
