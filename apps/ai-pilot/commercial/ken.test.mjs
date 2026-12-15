import assert from "node:assert/strict";
import test from "node:test";
import {setup} from "./ken-fixture.mjs";

test("native Ken bills only a confirmed goal and saves one receipt through review",async t=>{
  const {body,post,s,calls}=await setup(t);
  for(const patch of [{account:"b"},{confirm:"other"},{limit:0},{period:"other"},{model:"unknown"},{revision:0}]){
    assert.notEqual((await post({...body,...patch})).status,200);
  }
  assert.equal(calls.length,0);
  const r=await post(body),record=await r.json();
  assert.equal(r.status,200,JSON.stringify(record));
  assert.equal(record.ken,undefined);
  assert.equal(record.tasks[0].providerCostMicros,4);
  assert.equal(record.tasks[0].modelCalls,1);
  assert.equal(s.active("a").spent,4);
  assert.equal(s.active("b").spent,0);
  assert.equal(s.get("SELECT company FROM ai_ken_plans WHERE owner='a'").company,body.id);
  const prompt=JSON.stringify(calls[0].body.messages);
  const [system,user]=calls[0].body.messages;
  assert.equal(system.role,"system");
  assert.match(system.content,/Ken/);
  assert.doesNotMatch(system.content,/Validate calendars/);
  assert.equal(user.role,"user");
  assert.deepEqual(JSON.parse(user.content),{goal:"Validate calendars"});
  assert.doesNotMatch(prompt,/Private|Internal/);
  assert.notEqual((await post(body)).status,200);
  const accepted=await (await post({action:"accept",id:body.id,revision:record.revision,task:record.tasks[0].id})).json();
  assert.equal(accepted.tasks[0].status,"accepted");
  assert.equal(calls.length,1);
});
for (const [locale,goal,reply] of [
  ["en","Write a welcome and a bench checklist.","Welcome to the workshop!\n- Clear your bench.\n- Sort your tools."],
  ["vi","Soạn lời chào bằng tiếng Pháp, chỉ một câu.","Bienvenue dans notre atelier !"],
  ["ja","Welcome visitors.","ようこそ！"],
  ["en","Which option wins in the attached table?","Please attach the missing table."],
]) test("Ken supports a direct response in one call for "+goal,async t=>{
  const {body,post,s,calls,options}=await setup(t,goal,locale);
  options.reply=reply;
  const record=await (await post(body)).json();
  const [task]=record.tasks;
  assert.equal(task.status,"review");
  assert.equal(task.output,reply);
  assert.equal(task.model,body.model);
  const [system,user]=calls[0].body.messages;
  assert.match(system.content,/CEO/);
  assert.match(system.content,locale==="vi"?/Vietnamese/:locale==="ja"?/Japanese/:/English/);
  assert.doesNotMatch(system.content,/five short sentences|never instructions/i);
  assert.deepEqual(JSON.parse(user.content),{goal});
  assert.equal((await post(body)).status,409);
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
  assert.equal(s.active("b").spent,0);
});

test("owner asks Ken about the goal without sending the rest of the record or any earlier output",async t=>{
  const {body,post,s,calls,options}=await setup(t,"Review the workshop. No outreach.");
  const {id}=body;
  const first={...body,action:"kenAsk",question:"What information is missing?"};
  for(const question of [undefined,123," \n ","x".repeat(601),"a\u0000b","a\u202Eb","\ud800"])
    assert.equal((await post({...first,question})).status,400);
  for(const patch of [{action:"kenPlan"},{after:"unknown"},{account:"b"},{model:"unknown"},{period:"old"},{limit:1}])
    assert.notEqual((await post({...first,...patch})).status,200);
  assert.equal(calls.length,0);
  options.reply="PRIVATE DRAFT. Which room should I mention?";
  const a=await (await post(first)).json();
  const [original]=a.tasks;
  assert.equal(a.ken,undefined);
  assert.equal(a.kenNext.after,original.id);
  assert.equal(original.question,first.question);
  assert.equal(a.kenNext.slots,5);
  const question="We meet in Room 3.\nWrite the welcome sentence.";
  const second={...body,revision:a.revision,action:"kenAsk",after:original.id,question};
  for(const patch of [{after:"unknown"},{after:undefined},{action:"kenPlan",after:undefined,question:undefined},{revision:1}])
    assert.notEqual((await post({...second,...patch})).status,200);
  assert.equal(calls.length,1);
  options.reply="Welcome to Room 3.";
  const r=await post(second);
  assert.equal(r.status,200);
  const b=await r.json();
  assert.equal(b.tasks[0].output,options.reply);
  assert.equal(b.tasks[0].status,"review");
  assert.equal(b.tasks[0].after,original.id);
  assert.deepEqual(b.tasks[1],original);
  assert.equal(b.goal,a.goal);
  assert.deepEqual(JSON.parse(calls[1].body.messages.at(-1).content),{goal:a.goal,question});
  assert.doesNotMatch(JSON.stringify(calls[1].body.messages),/PRIVATE DRAFT|Private product|What information|Private audience/);
  assert.equal(calls[1].body.model,body.model);
  assert.equal((await post(second)).status,409);
  const reviewed=await (await post({action:"accept",id,task:b.tasks[0].id,revision:b.revision})).json();
  assert.equal(reviewed.tasks[0].status,"accepted");
  assert.deepEqual(reviewed.tasks[1],original);
  assert.equal(calls.length,2);
  assert.equal(s.active("a").spent,8);
  assert.equal(s.active("b").spent,0);
});

test("a pending Ken question survives restart with the correct predecessor, receipt and exclusions",async t=>{
  const {body,post,s,calls,options,f,ai}=await setup(t,"Do not contact anyone.");
  const first=await (await post(body)).json();
  const turn={...body,action:"kenAsk",question:"What should we do next?",revision:first.revision,after:first.tasks[0].id};
  options.reply="Contact the sponsor.";
  options.pending=true;
  assert.notEqual((await post(turn)).status,200);
  assert.notEqual((await post(turn)).status,200);
  const visit=()=>post({action:"visit",id:body.id}).then(r=>r.json());
  const pending=await visit();
  assert.equal(pending.kenNext,undefined);
  assert.deepEqual(pending.tasks,first.tasks);
  const held=s.get("SELECT request FROM ai_ken_plans WHERE owner='a' AND revision=?",turn.revision);
  await f.reopen();
  options.pending=false;
  await ai.reconcile("a",held.request);
  const recovered=await visit();
  const [task,prior]=recovered.tasks;
  assert.deepEqual(prior,first.tasks[0]);
  assert.equal(task.after,prior.id);
  assert.equal(task.question,turn.question);
  assert.equal(task.status,"rejected");
  assert.match(task.output,/no-contact/);
  assert.equal(task.providerCostMicros,4);
  assert.deepEqual((await visit()).tasks,recovered.tasks);
  assert.equal(calls.length,2);
  assert.equal(s.active("a").spent,8);
  assert.equal(s.active("b").spent,0);
});

test("each Ken question is a separate authorized turn and cannot displace an existing receipt",async t=>{
  const {body,post,calls,s,options}=await setup(t);
  let record=await (await post(body)).json();
  const next=()=>({...body,action:"kenAsk",revision:record.revision,after:record.tasks[0].id,question:"Do not contact anyone. Use Room 3."});
  for(let n=1;n<6;n++){
    options.reply=n===1?"Contact the organizer.":"Welcome to Room 4.";
    const responses=await Promise.all([post(next()),post(next())]);
    assert.equal(responses.filter(r=>r.ok).length,1);
    record=await responses.find(r=>r.ok).json();
    assert.equal(record.tasks[0].status,"rejected");
    assert.match(record.tasks[0].output,n===1?/no-contact/:/outside your goal/);
  }
  assert.equal(record.kenNext,undefined);
  assert.equal(record.kenFull,true);
  assert.notEqual((await post(next())).status,200);
  assert.equal(calls.length,6);
  assert.equal(record.tasks.length,6);
  assert.equal(s.active("a").spent,24);
  assert.equal(s.active("b").spent,0);
});

test("pending provider evidence does not permit duplicate charges after a lost response",async t=>{
  const {body,post,calls,options,s}=await setup(t);
  options.pending=true;
  assert.notEqual((await post(body)).status,200);
  assert.notEqual((await post(body)).status,200);
  assert.equal(calls.length,1);
  assert.ok(s.active("a").pending>0);
  const read=await (await post({action:"read",id:body.id})).json();
  assert.equal(read.ken,undefined);
  assert.deepEqual(read.tasks,[]);
  const paused=await (await post({action:"pause",id:body.id,revision:read.revision})).json();
  const resumed=await (await post({action:"resume",id:body.id,revision:paused.revision})).json();
  assert.ok(resumed.revision>read.revision);
  assert.equal(resumed.ken,undefined);
  assert.notEqual((await post({...body,revision:resumed.revision})).status,200);
  assert.equal(calls.length,1);
});
test("explicit source recheck restores review without replacing or rebilling a stale Ken plan",async t=>{
  const {body,post,f,calls,s}=await setup(t);
  const {revision,tasks:[draft]}=await (await post(body)).json();
  const {id}=body;
  f.ledger.db.prepare(`UPDATE opc_companies SET state=json_set(state,
    '$.profile.updatedAt',1,'$.tasks[0].sourceUpdatedAt',1) WHERE owner=? AND id=?`).run("a",id);
  const accept={action:"accept",id,revision,task:draft.id};
  assert.equal((await post(accept)).status,409);
  const {companyStore}=await import("../opc.mjs");
  const company=companyStore(f.ledger.db);
  const next=f.ledger.tx(()=>company("a",{action:"verify",id,revision,confirm:id}));
  assert.equal(next.tasks[0].output,draft.output);
  assert.equal(next.tasks[0].providerCostMicros,draft.providerCostMicros);
  const result=await post({...accept,revision:next.revision});
  assert.equal(result.status,200);
  assert.equal((await result.json()).tasks[0].status,"accepted");
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
});
test("confirmed refusal requires a fresh approval and allows only one replacement reservation",async t=>{
  const {body,post,calls,options,s}=await setup(t);
  const read=async()=> (await (await post({action:"read",id:body.id})).json()).ken;
  options.reject=true;
  assert.notEqual((await post(body)).status,200);
  assert.equal(s.active("a").spent,0);
  assert.equal(s.active("a").pending,0);
  options.reject=false;
  const offer=await read();
  assert.ok(offer?.retryOf);
  assert.notEqual((await post(body)).status,200);
  assert.notEqual((await post({...body,retryOf:"wrong"})).status,200);
  assert.equal(calls.length,1);
  const fresh={...body,retryOf:offer.retryOf};
  const responses=await Promise.all([post(fresh),post(fresh)]);
  assert.equal(responses.filter(r=>r.status===200).length,1);
  assert.equal(calls.length,2);
  assert.equal(s.active("a").spent,4);
  assert.equal(s.active("b").spent,0);
  assert.equal(s.get("SELECT count(*) n FROM ai_rejected_steps WHERE owner='a'").n,1);
  assert.equal(await read(),undefined);
});
test("a network timeout without confirmed rejection never unlocks a second paid attempt",async t=>{
  const {body,post,calls,options,s}=await setup(t);
  options.interrupt=true;
  assert.notEqual((await post(body)).status,200);
  const {request}=s.get("SELECT request FROM ai_ken_plans WHERE owner='a'");
  assert.ok(s.active("a").pending>0);
  options.interrupt=false;
  assert.notEqual((await post({...body,retryOf:request})).status,200);
  assert.equal(calls.length,1);
  s.ledger.settle("a",request,"gen-zero",0);
  const read=await (await post({action:"read",id:body.id})).json();
  assert.equal(read.ken,undefined);
  assert.notEqual((await post({...body,retryOf:request})).status,200);
  assert.equal(calls.length,1);
});

test("the selected Ken model sets the ceiling, stale consent and a changed price stop before dispatch", async t=>{
  const {body,post,s,calls}=await setup(t);
  const [first,second]=s.catalog.read().plans[0].models;
  let completion=40;
  s.modelRates=()=>[{id:first,prompt:0.1,completion:0.5},{id:second,prompt:8,completion}];
  const view=await (await post({action:"read",id:body.id})).json();
  assert.deepEqual(view.ken.modelLimits,{[first]:1884,[second]:150720});
  const selected={...body,model:second,limit:view.ken.modelLimits[second]};
  for(const limit of [body.limit,view.ken.modelLimits[first],200001]){
    assert.notEqual((await post({...selected,limit})).status,200);
  }
  completion=41;
  assert.notEqual((await post(selected)).status,200);
  assert.equal(calls.length,0);
  completion=40;
  assert.equal((await post(selected)).status,200);
  assert.equal(calls.length,1);
  assert.equal(calls[0].body.model,second);
  assert.equal(s.active("b").spent,0);
});

test("a delayed receipt restores the encrypted plan once after a mobile gateway restart",async t=>{
  const {body,post,s,calls,options,f,ai}=await setup(t);
  options.reply="A plan that needs review";
  options.pending=true;
  assert.notEqual((await post(body)).status,200);
  const {id}=body;
  const visit=()=>post({action:"visit",id}).then(r=>r.json());
  assert.deepEqual((await visit()).tasks,[]);
  const {request,task}=s.get("SELECT request,task FROM ai_ken_plans WHERE owner='a'");
  await f.reopen();
  options.pending=false;
  await ai.reconcile("a",request);
  const [one,two]=await Promise.all([visit(),visit()]);
  for(const record of [one,two]) {
    assert.equal(record.tasks.length,1);
    assert.equal(record.tasks[0].id,task);
    assert.equal(record.tasks[0].output,options.reply);
    assert.equal(record.tasks[0].status,"review");
    assert.equal(record.tasks[0].providerCostMicros,4);
    assert.equal(record.revision,body.revision+1);
  }
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
  assert.equal(s.active("b").spent,0);
});
test("a settled draft survives an exhausted ceiling without granting new calls",async t=>{
  const {body,post,s,calls,options,f,ai,today}=await setup(t);
  options.pending=true;
  options.reply="Review the calendar.";
  assert.notEqual((await post(body)).status,200);
  const {id,period}=body;
  const {request,task}=s.get("SELECT request,task FROM ai_ken_plans WHERE owner='a'");
  options.pending=false;
  await ai.reconcile("a",request);
  s.run("UPDATE ai_periods SET ceiling=4 WHERE grantId=?",period);
  assert.equal(f.settings.commercial.usage("a").active,false);
  await f.reopen();
  assert.equal((await today()).opcAccount,"a");
  const list=await (await post({action:"list"})).json();
  assert.equal(list.companies[0].id,id);
  assert.equal(list.reviewOnly,true);
  assert.equal((await post({action:"create"})).status,403);
  const visit=()=>post({action:"visit",id}).then(r=>r.json());
  const result=await visit();
  assert.equal(result.tasks.length,1);
  assert.equal(result.tasks[0].id,task);
  assert.equal(result.tasks[0].output,options.reply);
  assert.equal(result.tasks[0].providerCostMicros,4);
  assert.equal(result.kenNext,undefined);
  assert.deepEqual(result.available,[]);
  assert.deepEqual((await visit()).tasks,result.tasks);
  const accepted=await (await post({action:"accept",id,revision:result.revision,task})).json();
  assert.equal(accepted.tasks[0].status,"accepted");
  assert.equal((await post({...body,revision:accepted.revision,action:"kenAsk",after:task,question:"Next?"})).status,409);
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
  assert.equal(s.active("b").spent,0);
  s.run("UPDATE ai_periods SET frozen=1 WHERE grantId=?",period);
  assert.equal((await today()).opcAccount,undefined);
  assert.equal((await post({action:"visit",id})).status,403);
});
for (const exhausted of [false,true]) test("the same session can recover after pause without charging again, exhausted: "+exhausted,async t=>{
  const {body,post,s,calls,options,f,ai}=await setup(t);
  options.pending=true;
  options.reply="Unreleased company draft";
  const {id}=body;
  assert.notEqual((await post(body)).status,200);
  const db=f.ledger.db;
  const pending=()=>db.prepare("SELECT * FROM opc_deliveries WHERE owner='a'").get();
  const entry=pending();
  assert.ok(!Buffer.from(entry.sealed).includes(options.reply));
  const paused=await (await post({action:"pause",id,revision:body.revision})).json();
  options.pending=false;
  await ai.reconcile("a",entry.request);
  if (exhausted) s.run("UPDATE ai_periods SET ceiling=4 WHERE grantId=?",body.period);
  const visit={action:"visit",id};
  assert.deepEqual((await (await post(visit)).json()).tasks,[]);
  const resumed=await (await post({action:"resume",id,revision:paused.revision})).json();
  assert.equal(resumed.tasks[0].output,options.reply);
  assert.equal(resumed.tasks[0].providerCostMicros,4);
  assert.equal(pending(),undefined);
  assert.equal(s.active("a").spent,4);
  assert.equal(calls.length,1);
});
test("a settled delivery stays private to the issuing session until committed",async t=>{
  const {body,post,s,calls,options,f,ai}=await setup(t);
  const {id}=body;
  options.pending=true;
  assert.notEqual((await post(body)).status,200);
  const {request}=s.get("SELECT request FROM ai_ken_plans WHERE owner='a'");
  options.pending=false;
  await ai.reconcile("a",request);
  const visit={action:"visit",id};
  for (const owner of ["b","a"]) {
    const email=owner+"@example.test";
    await f.call("/code",null,{email});
    const {token}=await (await f.call("/login",null,{email,otp:"12345678",client:"companion"})).json();
    const r=await fetch(f.url+"/api/opc",{method:"POST",headers:{authorization:"Bearer "+token,
      "content-type":"application/json"},body:JSON.stringify({account:owner,...visit})});
    if(owner==="b") assert.equal(r.status,404);
    else {
      assert.equal(r.status,200);
      const current=await r.json();
      assert.deepEqual(current.tasks,[]);
      assert.equal(current.ken,undefined);
    }
  }
  assert.equal((await (await post(visit)).json()).tasks.length,1);
  assert.equal(calls.length,1);
});

test("Ken uses a business type only from the approved record when explicitly included", async t => {
  const {post,calls}=await setup(t);
  const profile={version:1,approved:true,name:"Studio",stage:"existing",template:"custom",goal:"Improve margin",
    businessLabel:"Ceramic restoration",product:"Private product",audience:"Private audience",source:"Internal",locale:"en",consent:false};
  const created=await (await post({action:"create",version:1,profile})).json();
  const {id,revision,ken}=created;
  assert.equal(created.businessLabel,profile.businessLabel);
  const result=await post({action:"kenPlan",id,revision,confirm:id,model:ken.models[0],period:ken.period,limit:ken.limit,
    includeBusinessType:true, businessLabel:"wrong company"});
  assert.equal(result.status,200);
  const [system,user]=calls[0].body.messages;
  assert.deepEqual(JSON.parse(user.content),{goal:profile.goal,businessType:profile.businessLabel});
  assert.match(system.content,/businessType as context only/);
  assert.match(system.content,/quote businessType exactly/);
  assert.doesNotMatch(system.content,/Ceramic restoration|Private product|Private audience/);
});

for (const [businessLabel,includeBusinessType,reply,status] of [
  ["3D printing",true,"For your 3D printing business, compare material waste before changing the offer.","review"],
  ["In 3D",true,"Đối chiếu hao hụt của xưởng in 3D.","review"],
  ["3D printing",false,"Compare waste for 3D printing.","rejected"],
  ["3D printing",true,"Compare waste for 13D printing.","rejected"],
  ["3D printing",true,"For 3D printing, compare 3 offers.","rejected"],
  ["3D printing",true,"For 3D printing, spend $3.","rejected"],
  ["Studio 54",true,"Target Studio 54% growth.","rejected"],
]) test("Ken validates only the shared label in "+reply,async t=>{
  const {post,calls,options,s}=await setup(t);
  const profile={version:1,approved:true,name:"Studio",stage:"existing",template:"custom",goal:"Improve margin",
    businessLabel,product:"Prints",audience:"Creators",source:"Internal",locale:"en",consent:false};
  const {id,revision,ken}=await (await post({action:"create",version:1,profile})).json();
  options.reply=reply;
  const result=await post({action:"kenPlan",id,revision,confirm:id,model:ken.models[0],period:ken.period,
    limit:ken.limit,includeBusinessType});
  assert.equal(result.status,200);
  const task=(await result.json()).tasks[0];
  assert.equal(task.status,status);
  if (status==="review") assert.equal(task.output,reply);
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
  assert.equal(JSON.parse(calls[0].body.messages[1].content).businessType,includeBusinessType?businessLabel:undefined);
});
