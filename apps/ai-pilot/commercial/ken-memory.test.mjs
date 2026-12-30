import test from "node:test";
import assert from "node:assert/strict";
import {setup} from "./ken-fixture.mjs";
import {randomUUID} from "node:crypto";
import {expireCompanyUploads,profileContext} from "../opc-memory.mjs";

async function prepare(t) {
  const {body,post,f,calls,options,s,ai}=await setup(t);
  const id=body.id;
  const run=async (action,extra={},status=200)=>{
    const response=await post({action,id,...extra},0);
    const result=await response.json();
    assert.equal(response.status,status,action+" "+JSON.stringify(result.error));
    return result;
  };
  const item={key:"",revision:0,title:"Local reference",kind:"note",location:"Huế",
    note:"Design studio",approved:true,companyIds:[id],workIds:[]};
  const create=async()=> (await run("create",{version:1,profile:{name:"Studio",locale:"en",approved:true,
    version:1,stage:"new",template:"creativeMedia",goal:"Film",source:"Studio",product:"Video",audience:"Teams",consent:false}})).id;
  return {run,item,create,id,body,post,f,calls,options,s,ai};
}

test("Ken uses only the approved company extract, never legal fields, file bytes or other owners",async t=>{
  const {run,item,create,id,body,post,f,calls}=await prepare(t);
  const other=await create();
  const secret="Hidden-legal-number";
  await run("registrationSave",{revision:0,registration:{legalName:"Boss",number:secret,authority:"",issuedOn:""}});
  await run("memorySave",{item:{...item,approved:false,note:secret}});
  await run("memorySave",{id:other,item:{...item,note:"Other client",companyIds:[other]}});
  const saved=await run("memorySave",{item});
  assert.equal(saved.revision,1);
  assert.deepEqual(profileContext(f.ledger.db,"b",id),[]);
  assert.equal((await post({action:"memoryList",id})).status,409);
  await run("memorySave",{item:{...item,companyIds:[id,randomUUID()]}},409);
  await run("memorySave",{item:{...saved,revision:0}},409);
  await run("memoryDelete",{id:other,key:saved.key,revision:1},409);
  assert.equal(JSON.stringify(await run("read")).includes("Design studio"),false);
  assert.equal((await post(body,0)).status,409);
  const {ken}=await run("read");
  assert.ok(ken.memoryRevision);
  assert.equal((await post({...body,memoryRevision:ken.memoryRevision},0)).status,200);
  assert.equal(calls.length,1);
  const messages=JSON.stringify(calls[0].body.messages);
  assert.match(messages,/Design studio/);
  assert.match(messages,/Huế/);
  assert.doesNotMatch(messages,/Other client|Hidden-legal-number|Local reference/);
});

test("references are revisioned across companies and disappear when the last link is removed",async t=>{
  const {run,item,create,id,f}=await prepare(t);
  const other=await create();
  const companies=(await run("memoryList")).companies;
  const workIds=companies.map(c=>c.work[0].id);
  const shared=await run("memorySave",{item:{...item,kind:"skill",companyIds:[id,other],workIds}});
  assert.equal((await run("memoryList",{id:other})).items[0].key,shared.key);
  await run("memorySave",{item:{...shared,workIds:[randomUUID()]}},400);
  await run("memorySave",{item:{...shared,workIds:workIds.slice(0,1)}},400);
  assert.equal(profileContext(f.ledger.db,"a",other)[0].note,item.note);
  assert.deepEqual(profileContext(f.ledger.db,"a",other,randomUUID()),[]);
  await run("memorySave",{item:{...item,note:"API key: blocked example"}},400);
  await run("memorySave",{item:{...item,title:"Recovery code",note:"123456"}},400);
  await run("memorySave",{item:{...item,note:"API key: private note",approved:false}});
  const renamed=await run("memorySave",{item:{...shared,location:"Hà Nội"}});
  await run("memoryDelete",{key:shared.key,revision:1},409);
  const cookie=await f.login("a");
  const revoke={action:"revoke",id,confirm:id,revision:1,account:"a",historyGeneration:0};
  assert.equal((await f.call("/opc",cookie,revoke)).status,409);
  const {memoryRevision}=await (await f.call("/opc",cookie,{account:"a",action:"read",historyGeneration:0,id})).json();
  const revoked=await f.call("/opc",cookie,{...revoke,memoryRevision});
  assert.equal(revoked.status,200);
  const kept=(await run("memoryList",{id:other})).items[0];
  assert.deepEqual(kept.companyIds,[other]);
  assert.equal(kept.revision,renamed.revision+1);
  assert.deepEqual(profileContext(f.ledger.db,"a",id),[]);
  await run("memoryDelete",{id:other,key:kept.key,revision:kept.revision});
  assert.equal((await run("memoryList",{id:other})).items.length,0);
});

test("chunked license is private, invalid content cannot replace it and retries never append",async t=>{
  const {run,item,f,id}=await prepare(t);
  const bytes=Buffer.from("%PDF-1.4\n"+("receipt\n".repeat(1800))+"%%EOF");
  const file={name:"company.pdf",type:"application/pdf",size:bytes.length};
  const upload=randomUUID(), data=bytes.subarray(0,12288).toString("base64");
  await run("memoryPart",{upload,part:1,data},409);
  await run("memoryPart",{upload,part:0,data});
  await run("memoryPart",{upload,part:0,data},409);
  const command={upload,file,item:{...item,approved:false,kind:"license"}};
  await run("memorySave",command,400);
  await run("memoryPart",{upload,part:1,data:bytes.subarray(12288).toString("base64")});
  await run("memorySave",{...command,file:{...file,name:"a.png",type:"image/png"}},400);
  const {key,revision}=await run("memorySave",command);
  assert.equal((await run("memoryFile",{key,revision,part:0})).data,data);
  await run("memoryFile",{key,revision:0,part:0},409);
  assert.deepEqual(profileContext(f.ledger.db,"a",id),[]);
  await run("memoryDelete",{key,revision});
  assert.equal(f.ledger.db.prepare("SELECT COUNT(*) n FROM opc_memory_files").get().n,0);
});

test("reconfirm changes before billing and omit withdrawn information on follow-ups",async t=>{
  const {run,item,body,post,calls,options}=await prepare(t);
  const saved=await run("memorySave",{item});
  const first=(await run("read")).ken.memoryRevision;
  const revised=await run("memorySave",{item:{...saved,note:"June orders 47"}});
  const {ken}=await run("read");
  assert.notEqual(first,ken.memoryRevision);
  assert.equal((await post({...body,memoryRevision:first},0)).status,409);
  assert.equal(calls.length,0);
  options.reply="June orders 47.";
  const a=await run("kenPlan",{...body,memoryRevision:ken.memoryRevision});
  assert.equal(a.tasks[0].status,"review");
  const after=a.tasks[0].id;
  assert.equal(a.kenNext.contextFrom,after);
  const scoped=await run("memorySave",{item:{...item,note:"Other assignment only",workIds:[after]}});
  await run("memoryDelete",{key:revised.key,revision:revised.revision});
  const list=await run("memoryList");
  assert.deepEqual(list.items,[scoped]);
  assert.ok(!list.companies[0].work.some(work=>work.id===after));
  await run("memorySave",{item:{...item,note:"Another assignment",workIds:[after]}},400);
  const current=(await run("read")).kenNext;
  assert.equal(current.contextFrom,undefined);
  const next={...body,action:"kenAsk",revision:a.revision,after,memoryRevision:current.memoryRevision,question:"What can I try next?"};
  assert.equal((await post({...next,contextFrom:after},0)).status,409);
  assert.equal(calls.length,1);
  options.reply="Write a draft.";
  assert.equal((await post(next,0)).status,200);
  assert.equal(calls.length,2);
  assert.doesNotMatch(JSON.stringify(calls[1].body.messages),/Other assignment|June orders|companyMemory/);
});

test("a new task reference needs a fresh quote but keeps a draft and its transitive sources after recovery",async t=>{
  const {run,item,id,body,post,f,calls,options,s,ai}=await prepare(t);
  const original=await run("memorySave",{item:{...item,workIds:["goal:"+id]}});
  options.reply="Plan the studio launch.";
  const first=await run("kenPlan",{...body,memoryRevision:(await run("read")).ken.memoryRevision});
  const after=first.tasks[0].id;
  const added=await run("memorySave",{item:{...item,workIds:[after],note:"Choose a gallery"}});
  const {kenNext}=await run("read");
  assert.equal(kenNext.contextFrom,after);
  assert.notEqual(kenNext.memoryRevision,first.kenNext.memoryRevision);
  const edit={...body,action:"kenAsk",question:"Where?",after,contextFrom:after,revision:first.revision};
  assert.equal((await post({...edit,memoryRevision:first.kenNext.memoryRevision},0)).status,409);
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
  options.pending=true;
  options.reply="Try the gallery.";
  assert.notEqual((await post({...edit,memoryRevision:kenNext.memoryRevision},0)).status,200);
  const content=JSON.parse(calls[1].body.messages[1].content);
  assert.equal(content.previous.draft,first.tasks[0].output);
  assert.deepEqual(content.companyMemory,[{kind:item.kind,note:added.note,location:item.location}]);
  const {request}=s.get("SELECT request FROM ai_ken_plans WHERE owner='a' AND revision=?",edit.revision);
  await f.reopen();
  options.pending=false;
  await ai.reconcile("a",request);
  const second=await run("read",{recoverKen:true});
  assert.equal(second.tasks[0].output,options.reply);
  const web=await (await f.call("/opc",await f.login("a"),{account:"a",action:"read",id,historyGeneration:0})).json();
  for (const payload of [calls.map(call=>call.body),second,web]) {
    const value=JSON.stringify(payload);
    assert.ok(!value.includes(original.key) && !value.includes(added.key) && !value.includes("memorySources"));
  }
  const task=second.tasks[0].id;
  const accepted=await run("accept",{task,revision:second.revision});
  const reported=await run("kenOutcome",{task,confirm:task,outcome:"Venue booked.",revision:accepted.revision});
  const scoped=await run("memorySave",{item:{...item,workIds:[task],note:"Invite artists"}});
  const next=(await run("read")).kenNext;
  assert.equal(next.outcomeFrom,task);
  assert.equal(next.contextFrom,task);
  const adapt={...body,action:"kenAdapt",revision:reported.revision,after:task,outcomeFrom:task,question:"Now what?"};
  options.reply="Prepare the guest list.";
  const third=await run("kenAdapt",{...adapt,memoryRevision:next.memoryRevision});
  const reply=JSON.parse(calls[2].body.messages[1].content);
  assert.equal(reply.outcome,"Venue booked.");
  assert.equal(reply.previous,undefined);
  assert.deepEqual(reply.companyMemory.map(row=>row.note),[scoped.note]);
  assert.equal(third.kenNext.contextFrom,third.tasks[0].id);
  await run("memorySave",{item:{...original,approved:false}});
  const blocked=(await run("read")).kenNext;
  assert.equal(blocked.contextFrom,undefined);
  const latest=third.tasks[0].id;
  await run("kenAsk",{...edit,after:latest,contextFrom:latest,revision:third.revision,memoryRevision:blocked.memoryRevision},409);
  assert.equal(calls.length,3);
});

test("editing a used source blocks draft and outcome reuse, while a fresh question has no inherited dependency",async t=>{
  const {run,item,body,calls}=await prepare(t);
  const original=await run("memorySave",{item});
  const first=await run("kenPlan",{...body,memoryRevision:(await run("read")).ken.memoryRevision});
  const task=first.tasks[0].id;
  const accepted=await run("accept",{task,revision:first.revision});
  const report=await run("kenOutcome",{task,confirm:task,outcome:"Done.",revision:accepted.revision});
  await run("memorySave",{item:{...original,note:"New scope",workIds:[task]}},409);
  assert.deepEqual((await run("memoryList")).items,[original]);
  assert.equal((await run("read")).kenNext.outcomeFrom,task);
  const scoped=await run("memorySave",{item:{...item,note:"New scope",workIds:[task]}});
  await run("memorySave",{item:{...original,note:"Revised details"}});
  const {kenNext}=await run("read");
  assert.equal(kenNext.contextFrom,undefined);
  assert.equal(kenNext.outcomeFrom,undefined);
  const question={...body,action:"kenAdapt",question:"New plan?",after:task,revision:report.revision,memoryRevision:kenNext.memoryRevision};
  await run("kenAdapt",{...question,outcomeFrom:task},409);
  assert.equal(calls.length,1);
  const fresh=await run("kenAsk",{...question,action:"kenAsk"});
  assert.match(JSON.stringify(calls[1].body.messages),/Revised details/);
  assert.doesNotMatch(JSON.stringify(calls[1].body.messages),/New scope|Design studio|Done\./);
  await run("memoryDelete",{key:scoped.key,revision:scoped.revision});
  assert.equal((await run("read")).kenNext.contextFrom,fresh.tasks[0].id);
});

test("legacy drafts with unknown source keys still require the original approval set",async t=>{
  const {run,item,id,body,f,calls}=await prepare(t);
  await run("memorySave",{item});
  const first=await run("kenPlan",{...body,memoryRevision:(await run("read")).ken.memoryRevision});
  const after=first.tasks[0].id;
  f.ledger.db.prepare("UPDATE opc_companies SET state=json_remove(state,'$.tasks[0].memorySources') WHERE owner=? AND id=?").run("a",id);
  assert.equal((await run("read")).kenNext.contextFrom,after);
  await run("memorySave",{item:{...item,workIds:[after],note:"New venue"}},409);
  assert.equal((await run("read")).kenNext.contextFrom,after);
  await run("memorySave",{item:{...item,workIds:["goal:"+id],note:"New venue"}});
  const {kenNext}=await run("read");
  assert.equal(kenNext.contextFrom,undefined);
  await run("kenAsk",{...body,action:"kenAsk",question:"Where?",after,contextFrom:after,revision:first.revision,memoryRevision:kenNext.memoryRevision},409);
  assert.equal(calls.length,1);
});

test("a shared source changed by revocation cannot restore a staged answer on its old quote",async t=>{
  const {run,item,create,id,body,post,f,calls,options,s,ai}=await prepare(t);
  const other=await create();
  await run("memorySave",{item:{...item,companyIds:[id,other]}});
  const {ken}=await run("read");
  options.pending=true;
  assert.notEqual((await post({...body,memoryRevision:ken.memoryRevision},0)).status,200);
  const {request}=s.get("SELECT request FROM ai_ken_plans WHERE owner='a'");
  const cookie=await f.login("a");
  const web={account:"a",historyGeneration:0,id:other};
  const {memoryRevision,revision}=await (await f.call("/opc",cookie,{...web,action:"read"})).json();
  assert.equal((await f.call("/opc",cookie,{...web,action:"revoke",confirm:other,revision,memoryRevision})).status,200);
  const pending=()=>f.ledger.db.prepare("SELECT request FROM opc_deliveries WHERE owner=? AND company=?").get("a",id);
  assert.deepEqual((await run("read",{recoverKen:true})).tasks,[]);
  assert.equal(pending().request,request);
  options.pending=false;
  await ai.reconcile("a",request);
  assert.deepEqual((await run("read",{recoverKen:true})).tasks,[]);
  assert.equal(pending(),undefined);
  assert.equal(s.get("SELECT state FROM requests WHERE owner=? AND id=?","a",request).state,"settled");
  assert.equal(s.active("a").spent,4);
  await run("memorySave",{item:{...item,note:"Fresh note"}});
  assert.equal(calls.length,1);
});

test("replacing a goal cannot grant access to its old sources",async t=>{
  const {run,item,f,id}=await prepare(t);
  const {profile}=await (await f.call("/opc",await f.login("a"),{action:"read",id,account:"a",historyGeneration:0})).json();
  const workIds=["goal:"+id];
  await run("memorySave",{item:{...item,workIds}});
  assert.equal(profileContext(f.ledger.db,"a",id).length,1);
  delete profile.updatedAt;
  const replace={action:"replace",id,account:"a",historyGeneration:0,revision:1,profile:{...profile,approved:true,goal:"Another client"}};
  assert.equal((await f.call("/opc",await f.login("a"),replace)).status,200);
  assert.deepEqual(profileContext(f.ledger.db,"a",id),[]);
  await run("memorySave",{item:{...item,workIds}},400);
});

test("preserves Persian word spelling without relaxing identifiers, filenames or control character rules",async t=>{
  const {run,item}=await prepare(t);
  const name="شرکت نرم\u200cافزاری";
  const registration={legalName:name,authority:name,number:"QA-42",issuedOn:""};
  await run("registrationSave",{registration,revision:0});
  assert.deepEqual((await run("registrationRead")).registration,registration);
  await run("registrationSave",{registration:{...registration,number:name},revision:1},400);
  const saved=await run("memorySave",{item:{...item,title:name,note:name,location:name}});
  assert.equal(saved.title,name);
  assert.equal(saved.location,name);
  assert.equal(saved.note,name);
  for (const note of ["\u200c"+name,name+"\u200c",name+"\u202e","a\u200c\nb","a\u200c\u200cb"]) {
    await run("memorySave",{item:{...item,note}},400);
  }
  const upload=randomUUID();
  await run("memoryPart",{upload,part:0,data:Buffer.from("ok").toString("base64")});
  await run("memorySave",{item,upload,file:{name:name+".txt",size:2,type:"text/plain"}},400);
});

test("a maximum-size original round trips in fewer than 120 requests and staging expires without another upload",async t=>{
  const {run,item,f}=await prepare(t);
  const bytes=Buffer.alloc(4*1024*1024,97),width=7*12288,upload=randomUUID();
  const file={name:"record.txt",type:"text/plain",size:bytes.length};
  let requests=0;
  const ranges=[];
  for (let offset=0;offset<bytes.length;offset+=width) {
    const chunk=bytes.subarray(offset,offset+width);
    const batch={part:offset/12288,count:Math.ceil(chunk.length/12288)};
    ranges.push(batch);
    const receipt=await run("memoryPart",{upload,...batch,data:chunk.toString("base64")});
    assert.equal(receipt.count,batch.count);
    requests++;
  }
  const {key,revision}=await run("memorySave",{upload,file,item:{...item,kind:"file",approved:false}});
  const output=[];
  for (const batch of ranges) {
    const receipt=await run("memoryFile",{key,revision,...batch});
    output.push(Buffer.from(receipt.data,"base64"));
    requests++;
  }
  assert.ok(requests+1<120);
  assert.ok(Buffer.concat(output).equals(bytes));
  await run("memoryFile",{key,revision,part:0,count:8},400);
  const part={upload:randomUUID(),part:0,data:"YWJj"};
  await run("memoryPart",{...part,count:8},400);
  await run("memoryPart",part);
  const staged=()=>f.ledger.db.prepare("SELECT COUNT(*) n FROM opc_memory_uploads").get().n;
  assert.equal(staged(),1);
  await run("memoryPart",{upload:part.upload,discard:true});
  assert.equal(staged(),0);
  await run("memoryPart",part);
  expireCompanyUploads(f.ledger.db,Date.now()+3600001);
  assert.equal(staged(),0);
  assert.equal((await run("memoryList")).items[0].key,key);
});
