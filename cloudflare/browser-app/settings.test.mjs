import {fixtureBindings} from "./session-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {authorize} from "./auth.mjs";
import {sqlite} from "./sqlite.mjs";

const origin="https://app.startupbot.ai";
const secret=()=>randomBytes(24).toString("hex");
test("keys are session-only, retained on add, replaced independently and cleared on logout",async t=>{
  const openai={provider:"openai",key:"sk-proj-"+secret()};
  const claude={provider:"anthropic",key:"sk-ant-"+secret()};
  const alternate={...claude,key:"sk-ant-"+secret()};
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    if(new URL(url).hostname==="api.openai.com"){
      assert.equal(init.headers.authorization,"Bearer "+openai.key);
      return Response.json({data:[{id:"gpt-5.4-mini"}]});
    }
    assert.equal(new URL(url).hostname,"api.anthropic.com");
    return Response.json({data:[{id:"claude-sonnet-4-6"}]});
  });
  const allow={limit:()=>({success:true})};
  const env={WORKSPACES:fixtureBindings(),WEB_SECRET:randomBytes(32).toString("base64"),LOGIN:allow,MUTATE:allow};
  const jar=new Map();
  let sid,connections;
  async function request(path,method="GET",data,session=sid){
    const cookie=[...jar].map(([name,value])=>name+"="+value).join("; ");
    const response=await authorize(new Request(origin+path,{method,headers:{origin,cookie,"x-startupbot-session":session||""},...(data ? {body:JSON.stringify(data)} : {})}),env,
      c=>{connections=c.connections;return Response.json({});});
    for(const entry of response.headers.getSetCookie()){
      assert.match(entry,/Secure; HttpOnly; SameSite=Strict/);
      const pair=entry.split(";")[0],name=pair.split("=")[0];
      if(pair.endsWith(name+"=")) jar.delete(name);
      else jar.set(name,pair.slice(name.length+1));
    }
    const text=await response.text();
    for(const item of [openai,claude,alternate])assert.ok(![text,...jar.values()].join("").includes(item.key));
    if(response.ok && method!=="GET")sid=JSON.parse(text).id;
    return response.status;
  }
  const path="/api/web/provider";
  assert.equal(await request("/api/web/temporary","POST",openai),200);
  const first=sid;
  assert.equal(await request(path,"POST",{...claude,manage:"add"}),200);
  assert.notEqual(sid,first);
  assert.equal(await request("/api/bots","GET",undefined,first),401);
  assert.equal(await request(path,"POST",{...alternate,manage:"add"}),409);
  await request("/api/bots");
  assert.equal(connections.length,2);
  assert.ok(connections[0].key===openai.key && connections[1].key===claude.key);
  const beforeSlot=sid;
  assert.equal(await request(path,"POST",{...alternate,manage:"another"}),200);
  assert.equal(await request("/api/bots","GET",undefined,beforeSlot),401);
  await request("/api/bots");
  assert.ok(connections[1].key===claude.key && !connections[1].slots);
  assert.equal(await request(path,"POST",{...alternate,manage:"another"}),409);
  const use={provider:claude.provider,manage:"activate",slot:2};
  assert.equal(await request(path,"POST",{...use,slot:8}),409);
  assert.equal(await request(path,"POST",use),200);
  await request("/api/bots");
  assert.ok(connections[1].key===alternate.key && connections[0].key===openai.key);
  assert.equal(await request(path,"POST",{...use,slot:1}),200);
  assert.equal(await request(path,"POST",{...use,manage:"forget"}),200);
  assert.equal(await request(path,"POST",use),409);
  const extra="__Host-sb-key-anthropic",old=jar.get(extra);
  assert.equal(await request(path,"POST",{...alternate,manage:"replace"}),200);
  await request("/api/bots");
  assert.ok(connections[0].key===openai.key && connections[1].key===alternate.key);
  const saved=jar.get(extra);
  jar.set(extra,old);
  await request("/api/bots");
  assert.equal(connections.length,1);
  jar.set(extra,saved);
  assert.equal(await request(path+"?provider=unknown","DELETE"),404);
  assert.equal(await request(path+"?provider=openai","DELETE"),200);
  assert.ok(!jar.has(extra));
  await request("/api/bots");
  assert.equal(connections.length,1);
  assert.ok(connections[0].key===alternate.key);
  await request(path,"POST",{...openai,manage:"add"});
  assert.equal(await request("/api/auth/logout","POST",{}),200);
  assert.deepEqual([...jar], [["__Host-sb-referrals", "off"]]);
  assert.equal(await request("/api/bots"),401);
});

test("changing the browser default keeps an explicit conversation pick across reloads",async t=>{
  const db=sqlite();
  t.after(()=>db.close());
  const first={instanceId:"openai",model:"gpt-5.4-mini"};
  const next={...first,model:"gpt-5.4"};
  const pinned={instanceId:"anthropic",model:"claude-haiku-4-5"};
  const options={openai:[first.model,next.model],anthropic:[pinned.model]};
  const w=db.start("owner",()=>{},first,options);
  const run=(path="",method="GET",data={})=>w.handle(new URL("/api/bots"+path,origin),method,data);
  const [bot]=(await (await run()).json()).bots;
  const base="/"+bot.id, threadId=bot.threadId;
  assert.equal((await run(base+"/tasks/"+threadId,"PATCH",{modelSelection:pinned})).status,200);
  assert.equal((await run(base,"PATCH",{threadId,modelSelection:next,keepThreadModels:true})).status,200);
  const reload=db.start("owner",()=>{},first,options);
  const [after]=(await (await reload.handle(new URL("/api/bots",origin),"GET",{})).json()).bots;
  assert.deepEqual(after.modelSelection,next);
  assert.deepEqual(after.tasks.find(t=>t.threadId===threadId).modelSelection,pinned);
  assert.equal((await run(base,"PATCH",{threadId,modelSelection:first})).status,200);
  assert.equal((await (await run()).json()).bots[0].tasks[0].followsBotModel,true);
});

test("changing a thread cannot switch the bot, old tabs or copied conversations to a different billing provider",async t=>{
  const db=sqlite();
  t.after(()=>db.close());
  const primary={instanceId:"openai",model:"gpt-5.4-mini"};
  const other={instanceId:"anthropic",model:"claude-haiku-4-5"};
  const options={openai:[primary.model],anthropic:[other.model]};
  const w=db.start("owner",()=>{},primary,options);
  const sent=[];
  const run=(path,method="GET",data={})=>w.handle(new URL("/api/bots"+path,origin),method,data,async(_i,_h,pick)=>{sent.push(pick);return "ok"});
  const list=async()=> (await (await run("")).json()).bots;
  const [bot]=await list(), base="/"+bot.id, task=base+"/tasks/"+bot.threadId;
  assert.equal((await run(task,"PATCH",{modelSelection:{...other,model:primary.model}})).status,422);
  assert.equal((await run(task,"PATCH",{modelSelection:other})).status,200);
  const [after]=await list();
  assert.deepEqual(after.modelSelection,primary);
  assert.deepEqual(after.tasks[0].modelSelection,other);
  const send=webSelection=>run(base+"/messages","POST",{sendId:crypto.randomUUID(),text:"check",webSelection});
  assert.equal((await send(primary)).status,409);
  assert.equal((await send(undefined)).status,409);
  assert.deepEqual(sent,[]);
  assert.equal((await send(other)).status,200);
  assert.deepEqual(sent,[other]);
  assert.equal((await run(task,"PATCH",{modelSelection:primary})).status,200);
  assert.equal((await send(other)).status,409);
  assert.equal((await send(primary)).status,200);
  assert.deepEqual(sent,[other,primary]);
  assert.equal((await list())[0].tasks[0].followsBotModel,true);
});
