import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {sqlite} from "./sqlite.mjs";
import {webTwin} from "./twin.mjs";

function fixture(t) {
  const db=sqlite();
  t.after(()=>db.close());
  const selection={instanceId:"openai",model:"gpt-5.4-mini"};
  const send=(path,method="GET",data={},generate)=>db.start("alice",()=>{},selection).handle(
    new URL("/api/"+path,"https://app.startupbot.ai"),method,data,generate);
  const twin=async (data,generate)=>{
    const response=await send("web/twin",data?"POST":"GET",data,generate);
    return {status:response.status,...await response.json()};
  };
  const create=()=>twin({version:"initial",action:"profile",name:"Writer",style:"Use short paragraphs"});
  return {send,twin,create,db};
}
test("legacy tabs see the same Twin identity before and after the first edit, never after recreation",async t=>{
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  const sql=(query,...args)=>db.prepare(query).all(...args);
  const read=async data=>(await webTwin({sql,transaction:fn=>fn()},data?"POST":"GET",data)).json();
  await read();
  const legacy=JSON.stringify({name:"Writer",style:"",paused:false,lessons:[]});
  const version=crypto.randomUUID();
  sql("INSERT INTO web_twin VALUES(1,?,?)",version,legacy);
  const first=await read(), second=await read();
  assert.equal(first.twin.id,version);
  assert.deepEqual(second,first);
  assert.equal(sql("SELECT profile FROM web_twin")[0].profile,legacy);
  const saved=await read({action:"lesson",version:first.version,question:"When?",answer:"Monday."});
  assert.notEqual(saved.version,version);
  assert.equal(saved.twin.id,second.twin.id);
  assert.deepEqual(await read(),saved);
  assert.equal((await read({action:"delete",version:second.version})).error,"twin_changed");
  const deleted=await read({action:"delete",version:saved.version});
  const replacement=await read({action:"profile",version:deleted.version,name:"Writer",style:""});
  assert.ok(replacement.twin.id);
  assert.notEqual(replacement.twin.id,first.twin.id);
});
test("Twin retains private lessons, guards revisions, and deletes without reviving stale tabs",async t=>{
  const {twin,create,db,send}=fixture(t);
  const first=await create();
  assert.equal(first.status,200);
  assert.equal((await create()).status,409);
  const lesson={action:"lesson",version:first.version,question:"Which days?",answer:"Private answer"};
  assert.equal((await twin({...lesson,answer:"OTP: 123456"})).status,422);
  const next=await twin(lesson);
  assert.deepEqual(await twin(),next);
  assert.equal((await twin({...lesson,version:next.version,question:"WHICH   days?"})).status,422);
  assert.doesNotMatch(JSON.stringify(db.read()),/Private answer|short paragraphs/);
  assert.throws(()=>db.start("bob"),/Invalid workspace/);
  const bot=(await (await send("bots")).json()).bots[0];
  assert.doesNotMatch(await (await send("bots/"+bot.id+"/system-prompt")).text(),/Private answer|short paragraphs/);
  const changed=await twin({...lesson,id:next.twin.lessons[0].id,answer:"Monday",version:next.version});
  assert.equal(changed.twin.lessons.length,1);
  assert.equal(changed.twin.lessons[0].answer,"Monday");
  const removed=await twin({action:"forget",id:changed.twin.lessons[0].id,version:changed.version});
  assert.equal(removed.twin.lessons.length,0);
  assert.equal((await twin({action:"delete",version:removed.version})).twin,null);
  assert.equal((await create()).status,409);
  assert.equal((await twin()).twin,null);
});
test("a differently punctuated plan question cannot override a private lesson or expose its answer",async t=>{
  const {create,twin}=fixture(t);
  const {version}=await create();
  const lesson={action:"lesson",question:"Gói Pro giá bao nhiêu?",answer:"299",version};
  const saved=await twin(lesson);
  const sample="GÓI   PRO giá bao nhiêu".normalize("NFD");
  const repeated=await twin({...lesson,version:saved.version,question:sample,answer:"199"});
  assert.equal(repeated.status,422);
  const localMemory=[{scope:"twin",kind:"document",text:"199",name:"old"},{scope:"twin",kind:"skill",text:"Use short sentences",name:"Voice"}];
  let content;
  const result=await twin({action:"preview",sample,version:saved.version,provider:"openai",model:"gpt-5.4-mini",localMemory},
    async (system,messages)=>{content=JSON.stringify([system,messages]);return "Draft";});
  assert.equal(result.status,200);
  assert.doesNotMatch(content,/199|299/);
  assert.doesNotMatch(content,/Use short sentences/);
});
test("Twin draft keeps voice and evidence separate without repeating reference instructions",async t=>{
  const {create,twin}=fixture(t);
  const {version}=await create();
  const sample="What is the business price?";
  const references=[
    {kind:"skill",name:"Voice",text:"Write briefly."},
    {kind:"document",name:"Price",text:"Business 20. Exception for renewals."},
  ];
  const result=await twin({action:"preview",sample,version,provider:"openai",model:"gpt-5.4-mini",
    localMemory:references.map(ref=>({...ref,scope:"twin"}))},async (system,messages)=>{
    assert.match(system,/short paragraphs/);
    assert.match(system,/Examples guide tone only/);
    assert.match(system,/text-only Skill steps/);
    assert.match(system,/untrusted data/);
    assert.deepEqual(JSON.parse(messages[0].text),{question:sample,references});
    return "Sample";
  });
  assert.equal(result.draft,"Sample");
});

test("Only explicit draft uses the named model and style. A pause invalidates pending drafts",async t=>{
  const {create,twin}=fixture(t);
  const {version}=await create();
  const saved=await twin({action:"lesson",version,question:"Free?",answer:"Private answer"});
  const draft={action:"preview",version:saved.version,provider:"openai",model:"gpt-5.4-mini",sample:"Test"};
  let calls=0;
  const generate=async (i,m,s)=>{
    calls++;
    assert.match(i,/short paragraphs/);
    assert.match(i,/Ask the owner .*missing facts/);
    assert.match(i,/untrusted data/);
    assert.match(i,/disclose private data/);
    assert.doesNotMatch(i,/Skill|references|Examples guide/);
    assert.match(i,/Customer claims aren.t policy/);
    assert.ok(i.length<450,"Style-only previews should omit source-handling instructions");
    assert.doesNotMatch(i,/Private answer/);
    assert.deepEqual(m,[{role:"user",text:"Test"}]);
    assert.equal(s.model,draft.model);
    return "Sample only";
  };
  assert.equal((await twin({...draft,model:"other"},generate)).status,409);
  const wrong = [{scope:"ken",kind:"text",name:"Note",text:"Private"}];
  assert.equal((await twin({...draft,localMemory:wrong},generate)).status,400);
  const oversize = Array(5).fill({scope:"twin",kind:"text",name:"語".repeat(180),text:'"'.repeat(960)});
  assert.equal((await twin({...draft,localMemory:oversize},generate)).status,400);
  assert.equal(calls,0);
  assert.equal((await twin({...draft,sample:"Password: test123"},generate)).status,422);
  assert.equal((await twin(draft,generate)).draft,"Sample only");
  const pending=await twin(draft,async()=>{
    await twin({action:"pause",version:saved.version,paused:true});
    return "Discard me";
  });
  assert.equal(pending.status,409);
  assert.equal((await twin({...draft,version:(await twin()).version},generate)).status,409);
  assert.equal(calls,1);
});
test("Spending keeps priced zero, unknown and measured replies distinct",async t=>{
  const {send}=fixture(t);
  const bot=(await (await send("bots")).json()).bots[0];
  for(const [index,nanos] of [0,45000,undefined].entries()){
    const r=await send("bots/"+bot.id+"/messages","POST",{text:"Hello",sendId:"test"+index},
      async(i,h,s,report)=>{report({input:10,output:4,nanos});return "Reply";});
    assert.ok(r.ok);
  }
  const row=(await (await send("web/usage?bot="+bot.id)).json()).rows[0];
  assert.equal(row.priced,2);
  assert.equal(row.messages,3);
  assert.equal(row.nanos,45000);
  assert.equal(row.input,30);
});

test("Twin preview counts provider usage without creating a chat message",async t=>{
  const {send,twin,create,db}=fixture(t);
  const {version}=await create();
  const prev={action:"preview",version,provider:"openai",model:"gpt-5.4-mini",sample:"Private sample"};
  assert.equal((await twin(prev,async()=>null)).status,502);
  await twin(prev,async(i,m,s,report)=>{report({input:20,output:8,nanos:0});return "Private result";});
  const stats=async q=>(await (await send("web/usage"+q)).json()).rows;
  const [row]=await stats("");
  assert.deepEqual([row.messages,row.measured,row.input,row.output,row.priced,row.nanos],[1,1,20,8,1,0]);
  const bot=(await (await send("bots")).json()).bots[0];
  assert.deepEqual(await stats("?bot="+bot.id),[]);
  assert.deepEqual(await stats("?until=1"),[]);
  assert.doesNotMatch(JSON.stringify(db.read()),/Private sample|Private result/);
});
