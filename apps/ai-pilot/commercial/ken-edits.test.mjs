import assert from "node:assert/strict";
import test from "node:test";
import {setup} from "./ken-fixture.mjs";

test("a recovered plan requires the provider pinned to this exact account and request",async t=>{
  const {body,post,s,calls,options,f,ai}=await setup(t);
  options.pending=true;
  options.reply="Review our customer interviews";
  assert.notEqual((await post(body)).status,200);
  const {request,task}=s.get("SELECT request,task FROM ai_ken_plans WHERE owner='a'");
  options.pending=false;
  await ai.reconcile("a",request);
  s.db.exec("CREATE TABLE IF NOT EXISTS ai_route_receipts(owner TEXT,request TEXT,pin TEXT,provider TEXT,PRIMARY KEY(owner,request))");
  s.run("INSERT OR REPLACE INTO ai_route_receipts VALUES(?,?,?,?)","a",request,"vendor/model-v1","Anthropic");
  await f.reopen();
  const visit=()=>post({action:"visit",id:body.id}).then(r=>r.json());
  assert.deepEqual((await visit()).tasks,[]);
  s.run("UPDATE ai_evidence SET provider='Anthropic' WHERE owner='a' AND request=?",request);
  const record=await visit();
  assert.equal(record.tasks.length,1);
  assert.equal(record.tasks[0].id,task);
  assert.equal(record.tasks[0].output,options.reply);
  assert.equal(record.tasks[0].providerCostMicros,4);
  assert.equal(calls.length,1);
  assert.equal(s.active("b").spent,0);
});

test("only an explicitly selected last draft accompanies an edit, even after a restart",async t=>{
  const {body,post,options,calls,s,f,ai}=await setup(t,"Welcome guests.");
  const question="Meet in Room 3. No outreach.";
  options.reply="Welcome to our workshop. Meet in Room 3.";
  const first=await (await post({...body,action:"kenAsk",question})).json();
  const [prior]=first.tasks;
  assert.equal(first.kenNext.contextFrom,prior.id);
  const edit={...body,action:"kenAsk",revision:first.revision,after:prior.id,contextFrom:prior.id,question:"Shorten it."};
  for(const patch of [{after:undefined},{contextFrom:"other"},{contextFrom:true},{contextFrom:null},{revision:0}])
    assert.notEqual((await post({...edit,...patch})).status,200);
  assert.equal(calls.length,1);
  options.reply="Welcome to Room 3.";
  options.pending=true;
  assert.notEqual((await post(edit)).status,200);
  assert.deepEqual(JSON.parse(calls[1].body.messages[1].content),{
    goal:first.goal,question:edit.question,previous:{question,draft:prior.output}
  });
  assert.doesNotMatch(JSON.stringify(calls[1].body.messages),/Private product|Private audience|Private company/);
  const held=s.get("SELECT request FROM ai_ken_plans WHERE owner='a' AND revision=?",edit.revision);
  await f.reopen();
  options.pending=false;
  await ai.reconcile("a",held.request);
  const read=await (await post({action:"visit",id:body.id})).json();
  const [revision,original]=read.tasks;
  assert.equal(revision.contextFrom,prior.id);
  assert.equal(revision.output,options.reply);
  assert.equal(revision.status,"review");
  assert.deepEqual(original,prior);
  assert.equal(calls.length,2);
  assert.equal(s.active("a").spent,8);
  assert.equal(s.active("b").spent,0);
  assert.notEqual((await post(edit)).status,200);
  const next={...edit,after:revision.id,revision:read.revision,question:"Change the tone."};
  assert.notEqual((await post(next)).status,200);
  assert.equal(calls.length,2);
  options.reply="Please join us in Room 3.";
  const last=await (await post({...next,contextFrom:revision.id})).json();
  assert.equal(last.tasks[0].status,"rejected");
  assert.equal(last.kenNext.contextFrom,undefined);
  assert.doesNotMatch(calls[2].body.messages[1].content,/No outreach|our workshop/);
  assert.equal(calls.length,3);
});

for (const reportOnly of [false,true]) test(`Ken enforces no-contact on edits and cannot reuse blocked work (result only: ${reportOnly})`,async t=>{
  const {body,post,options,calls}=await setup(t);
  options.reply="Review the notes.";
  const a=await (await post({...body,action:"kenAsk",question:"No outreach."})).json();
  const edit=record=>({...body,action:"kenAsk",question:"Improve this.",revision:record.revision,
    after:record.tasks[0].id,contextFrom:record.tasks[0].id});
  options.reply="Contact the customer.";
  let request=edit(a);
  if (reportOnly) {
    const {after:task,id}=request;
    const accepted=await (await post({id,task,action:"accept",revision:a.revision})).json();
    const saved=await (await post({id,task,confirm:task,action:"kenOutcome",outcome:"Slow.",revision:accepted.revision})).json();
    request={...request,action:"kenAdapt",revision:saved.revision,contextFrom:undefined,outcomeFrom:task};
  }
  const b=await (await post(request)).json();
  if (reportOnly) assert.doesNotMatch(JSON.stringify(calls[1].body.messages),/No outreach|Review the notes|Only private/);
  assert.equal(b.tasks[0].providerCostMicros,4);
  assert.equal(b.tasks[0].status,"rejected");
  assert.match(b.tasks[0].output,/no-contact/);
  assert.equal(b.kenNext.contextFrom,undefined);
  assert.notEqual((await post(edit(b))).status,200);
  assert.equal(calls.length,2);
});

test("a declined or oversized draft cannot be included in a new Ken request",async t=>{
  const {body,post,options,calls}=await setup(t);
  options.reply="Hi there.";
  const a=await (await post(body)).json();
  const after=a.tasks[0].id;
  const b=await (await post({action:"reject",task:after,id:body.id,revision:a.revision})).json();
  assert.equal(b.kenNext.contextFrom,undefined);
  const edit={...body,action:"kenAsk",question:"Another idea?",revision:b.revision,after};
  assert.notEqual((await post({...edit,contextFrom:after})).status,200);
  assert.equal(calls.length,1);
  options.reply="日".repeat(1100);
  const c=await (await post(edit)).json();
  assert.equal(c.tasks[0].status,"review");
  assert.equal(c.kenNext.contextFrom,undefined);
  assert.notEqual((await post({...edit,revision:c.revision,after:c.tasks[0].id,contextFrom:c.tasks[0].id})).status,200);
  assert.equal(calls.length,2);
});

test("a busy Ken edit uses no call or credit and the same quote can be confirmed again",async t=>{
  let available=1024**3;
  t.mock.method(process,"availableMemory",()=>available);
  const {body,post,s,calls,options}=await setup(t,"Draft a welcome note.");
  options.reply="Welcome to our workshop.";
  const first=await (await post(body)).json();
  const edit={...body,action:"kenAsk",question:"Translate it.",after:first.tasks[0].id,
    contextFrom:first.kenNext.contextFrom,revision:first.revision};
  available=0;
  assert.equal((await post(edit)).status,429);
  const view=await (await post({action:"visit",id:body.id})).json();
  assert.equal(view.revision,first.revision);
  assert.deepEqual(view.tasks,first.tasks);
  assert.equal(view.kenNext.contextFrom,edit.after);
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
  available=1024**3;
  options.reply="Chào mừng bạn đến với xưởng.";
  const revised=await (await post(edit)).json();
  assert.equal(revised.tasks[0].output,options.reply);
  assert.equal(calls.length,2);
  assert.equal(s.active("a").spent,8);
  assert.equal(s.active("b").spent,0);
});

for (const both of [true,false]) test(`Ken shares only approved attachments through delayed delivery (draft: ${both})`,async t=>{
  const {body,post,calls,s,options,f,ai}=await setup(t,"Improve class attendance.");
  options.reply=both?"Test a self-service timetable.":"Private".repeat(450);
  const question="What can we try? No outreach.";
  const first=await (await post({...body,action:"kenAsk",question})).json();
  const task=first.tasks[0].id;
  const outcome="Attendance fell. The timetable could not be read on phones.";
  const report={action:"kenOutcome",task,confirm:task,id:body.id,revision:first.revision,outcome};
  assert.notEqual((await post(report)).status,200);
  const accepted=await (await post({...report,action:"accept"})).json();
  assert.equal(accepted.kenReportFor,task);
  assert.equal(accepted.kenNext.outcomeFrom,undefined);
  report.revision=accepted.revision;
  for(const patch of [{task:"wrong"},{account:"b"},{confirm:"other"},{revision:0},{outcome:null},
    {outcome:" "},{outcome:"a\u0000"},{outcome:"x".repeat(601)}])
    assert.notEqual((await post({...report,...patch})).status,200);
  const turn={...body,action:"kenAdapt",revision:accepted.revision,after:task,...(both?{contextFrom:task}:{outcomeFrom:task}),question:"What now? Allow 7 days."};
  assert.notEqual((await post(turn)).status,200);
  const saved=await (await post(report)).json();
  assert.equal(saved.tasks[0].outcome,outcome);
  assert.equal(saved.kenReportFor,undefined);
  assert.equal(saved.kenNext.outcomeFrom,task);
  assert.equal(saved.kenNext.contextFrom,both?task:undefined);
  assert.notEqual((await post({...report,revision:saved.revision,outcome:"replacement"})).status,200);
  assert.notEqual((await post(turn)).status,200);
  turn.revision=saved.revision;
  for(const patch of [{account:"b"},{contextFrom:undefined,outcomeFrom:undefined},{contextFrom:"other"},
    {outcomeFrom:"other"},{contextFrom:task,outcomeFrom:task},{action:"kenAsk",outcomeFrom:task},{question:""},{after:undefined},{limit:0}])
    assert.notEqual((await post({...turn,...patch})).status,200);
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
  options.pending=true;
  options.reply="Try a mobile-friendly view for 7 days and compare attendance.";
  assert.notEqual((await post({...turn,outcome:"Forged result"})).status,200);
  assert.deepEqual(JSON.parse(calls[1].body.messages[1].content),{goal:first.goal,question:turn.question,
    ...(both?{previous:{draft:first.tasks[0].output,question}}:{}),outcome});
  assert.doesNotMatch(JSON.stringify(calls[1].body.messages),/Private|Internal|Forged/);
  assert.doesNotMatch(calls[1].body.messages[0].content,/Attendance fell/);
  const held=s.get("SELECT request FROM ai_ken_plans WHERE owner='a' AND revision=?",turn.revision);
  await f.reopen();
  options.pending=false;
  await ai.reconcile("a",held.request);
  const view=await (await post({action:"visit",id:body.id})).json();
  assert.equal(view.tasks[0].output,options.reply);
  assert.equal(view.tasks[0].outcomeFrom,task);
  assert.equal(view.tasks[0].contextFrom,both?task:undefined);
  assert.equal(view.tasks[1].outcome,outcome);
  assert.equal(view.tasks[0].status,"review");
  assert.notEqual((await post(turn)).status,200);
  assert.equal(calls.length,2);
  assert.equal(s.active("a").spent,8);
  assert.equal(s.active("b").spent,0);
});

test("including an accepted draft alone never discloses a saved result",async t=>{
  const {body,post,calls,options}=await setup(t,"Reduce waste.");
  const first=await (await post(body)).json();
  const task=first.tasks[0].id;
  const accepted=await (await post({action:"accept",id:body.id,task,revision:first.revision})).json();
  const report={action:"kenOutcome",id:body.id,task,confirm:task,revision:accepted.revision,outcome:"Supplier declined."};
  const saved=await (await post(report)).json();
  options.reply="Review remaining stock.";
  const next=await (await post({...body,action:"kenAsk",question:"Shorten.",after:task,contextFrom:task,revision:saved.revision})).json();
  assert.equal(next.tasks[0].status,"review");
  assert.equal(next.tasks[0].outcomeFrom,undefined);
  assert.equal(calls.length,2);
  assert.doesNotMatch(JSON.stringify(calls[1].body.messages),/Supplier/);
});

test("Ken reserves space for a full goal and question and rejects an oversized report before billing",async t=>{
  const goal="語".repeat(300);
  const {body,post,options,calls,s}=await setup(t,goal);
  const draft="日".repeat(996);
  options.reply=draft;
  assert.equal(Buffer.byteLength(JSON.stringify({draft})),3000);
  const first=await (await post(body)).json();
  const task=first.tasks[0].id;
  assert.equal(first.kenNext.contextFrom,task);
  const accepted=await (await post({action:"accept",task,id:body.id,revision:first.revision})).json();
  const outcome="文".repeat(600);
  const saved=await (await post({action:"kenOutcome",task,confirm:task,outcome,id:body.id,revision:accepted.revision})).json();
  const question="問".repeat(600);
  const input={goal,previous:{draft},question};
  assert.ok(Buffer.byteLength(JSON.stringify(input))<=6000);
  assert.ok(Buffer.byteLength(JSON.stringify({...input,outcome}))>6000);
  const turn={...body,revision:saved.revision,after:task,contextFrom:task,question};
  const blocked=await post({...turn,action:"kenAdapt"});
  assert.equal(blocked.status,409);
  assert.equal((await blocked.json()).error,"invalid_work");
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
  options.reply="Done.";
  const edited=await post({...turn,action:"kenAsk"});
  assert.equal(edited.status,200);
  assert.equal(calls.length,2);
  assert.deepEqual(JSON.parse(calls[1].body.messages[1].content),input);
});
test("the new period can recover a paid reply only from its original unfrozen grant on the same subscription",async t=>{
  const {body,post,s,calls,options,f,ai}=await setup(t);
  options.pending=true;
  options.reply="Review the workshop notes.";
  assert.notEqual((await post(body)).status,200);
  const {id,period}=body;
  const {request,task}=s.get("SELECT request,task FROM ai_ken_plans WHERE owner='a'");
  options.pending=false;
  await ai.reconcile("a",request);
  const start=Date.now();
  s.run("UPDATE grants SET end=? WHERE owner='a' AND id=?",start,period);
  const next=s.grant(s.contract("a"),{payment:"renewed-a",subscription:"a",plan:"plus",
    start,end:start+30*86400000,fee:null,tax:0,invoice:null});
  assert.equal(s.active("a").id,next);
  await f.reopen();
  const visit=async()=> (await post({action:"visit",id})).json();
  s.run("UPDATE ai_periods SET frozen=1 WHERE grantId=?",period);
  assert.deepEqual((await visit()).tasks,[]);
  s.run("UPDATE ai_periods SET frozen=0 WHERE grantId=?",period);
  s.run("UPDATE ai_ken_plans SET period=? WHERE owner='a' AND request=?",next,request);
  assert.deepEqual((await visit()).tasks,[]);
  s.run("UPDATE ai_ken_plans SET period=? WHERE owner='a' AND request=?",period,request);
  const result=await visit();
  assert.equal(result.tasks.length,1);
  assert.equal(result.tasks[0].id,task);
  assert.equal(result.tasks[0].output,options.reply);
  assert.equal(result.tasks[0].providerCostMicros,4);
  assert.deepEqual((await visit()).tasks,result.tasks);
  assert.equal(s.get("SELECT spent FROM grants WHERE id=?",period).spent,4);
  assert.equal(s.active("a").spent,0);
  assert.equal(s.active("b").spent,0);
  assert.equal(calls.length,1);
});
