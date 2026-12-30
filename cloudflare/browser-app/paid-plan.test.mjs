import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {authorize,vault} from "./auth.mjs";
import {digest} from "./notes.mjs";
import {fixtureBindings} from "./session-fixture.mjs";

async function usageFixture(temporary = false) {
  const origin = "https://app.startupbot.ai", sid = crypto.randomUUID();
  const user = {id:"verified-owner", email:"owner@example.test", emailVerified:true};
  const state = {
    user, reads:0, calls:[], lookup:()=>state.plan,
    plan:{via:"app", ready:true, email:user.email, plan:"plus", ends:Date.now()+60000,
      chatScope:"private", remaining:40, models:["openrouter/auto"], token:"never return raw status"},
  };
  const env = {
    WEB_SECRET:randomBytes(32).toString("base64"), WORKSPACES:fixtureBindings(), MUTATE:{limit:()=>({success:true})},
    ACCOUNTS:{fetch:async req => {
      if (new URL(req.url).pathname === "/api/auth/sign-out") return Response.json({});
      assert.equal(new URL(req.url).pathname,"/v1/me");
      assert.equal(req.headers.get("authorization"),"Bearer private-token");
      state.reads++;
      return Response.json({user:state.user});
    }},
    ACCOUNT_PLANS:{lookup:async (...args) => { state.calls.push(args); return state.lookup(); }},
  };
  const sealed = await vault(env,new Request(origin)).set(new Response(),"__Host-sb-web",
    {id:sid, userId:user.id, ...(temporary ? {temporary:true} : {token:"private-token"})},900);
  const cookie = sealed.headers.get("set-cookie").split(";")[0];
  state.request = ({headers,method,query="",signal,path="/api/account-usage"}={}) =>
    authorize(new Request(origin+path+query, {
      method, signal, headers:{cookie,origin,"x-startupbot-session":sid,...headers},
    }),env,()=>assert.fail("unexpected workspace dispatch"));
  state.base = {account:await digest("startupbot-web-v1/"+user.id),sessionId:sid};
  return state;
}

test("the authenticated usage route reads only status without a provider and returns only the approved badge", async () => {
  const f = await usageFixture();
  const response = await f.request();
  assert.equal(response.status,200);
  assert.equal(response.headers.get("cache-control"),"private, no-store");
  assert.equal(response.headers.get("set-cookie"),null);
  assert.deepEqual(await response.json(),{
    ...f.base, commercial:{name:"StartupBot Plus",active:true,end:f.plan.ends},
  });
  assert.equal(f.reads,2);
  assert.deepEqual(f.calls,[[f.user,"status",{}]]);
  const plan = f.plan;
  for (const change of [{ready:false},{via:"purchase"},{email:"other@example.test"},{ends:1},{plan:"unknown"}]) {
    f.plan = {...plan,...change};
    assert.deepEqual(await (await f.request()).json(),f.base);
  }
  f.lookup = () => { throw Error("private service message"); };
  const failed = await f.request();
  assert.equal(failed.status,503);
  assert.deepEqual(await failed.json(),{});
});

test("usage rejects guests, temporary accounts, stale sessions and caller selectors before the private lookup", async () => {
  const f = await usageFixture(), temp = await usageFixture(true);
  assert.equal((await temp.request()).status,403);
  assert.equal(temp.calls.length,0);
  for (const [options,status] of [
    [{headers:{cookie:""}},401], [{headers:{"x-startupbot-session":""}},403],
    [{headers:{"x-startupbot-session":"stale"}},401], [{query:"?account=another"},404], [{method:"POST"},404],
    [{headers:{origin:"https://other.example"}},403], [{headers:{"sec-fetch-site":"same-site"}},403],
    [{signal:AbortSignal.abort()},401],
  ]) assert.equal((await f.request(options)).status,status);
  f.user = {...f.user,emailVerified:false};
  assert.equal((await f.request()).status,401);
  assert.equal(f.calls.length,0);
});

test("usage rechecks the issuer and browser grant after a delayed plan lookup", async () => {
  for (const change of ["issuer","logout","abort"]) {
    const f = await usageFixture(), plan = f.plan, controller = new AbortController();
    const started = Promise.withResolvers(), pending = Promise.withResolvers();
    f.lookup = () => { started.resolve(); return pending.promise; };
    const reading = f.request({signal:controller.signal});
    await started.promise;
    if (change === "issuer") f.user = {...f.user,id:"another"};
    if (change === "logout") assert.equal((await f.request({method:"POST",path:"/api/auth/logout"})).status,200);
    if (change === "abort") controller.abort();
    pending.resolve(plan);
    const response = await reading;
    assert.equal(response.status,401);
    assert.equal((await response.json()).commercial,undefined);
    assert.equal(f.calls.length,1);
  }
});

test("verified web plan binds the account, streams long mixed-model context and fences stale sessions", async () => {
  const origin="https://app.startupbot.ai", id="test-owner", sid=crypto.randomUUID();
  const owner={id,email:"owner@example.test",emailVerified:true};
  const calls=[];
  let identity = () => Response.json({user:owner});
  const env={
    WEB_SECRET:randomBytes(32).toString("base64"),
    WORKSPACES:fixtureBindings(), MUTATE:{limit:()=>({success:true})},
    ACCOUNTS:{fetch:async()=>identity()},
    ACCOUNT_PLANS:{lookup:async(subject,action,input)=>{
      calls.push({subject,action,input});
      return input.stream ? new Response('{"text":"yes"}\n{"done":true}\n',{headers:{"content-type":"application/x-ndjson"}}) : {ready:true,plan:"max"};
    }},
  };
  const res=await vault(env,new Request(origin)).set(new Response(),"__Host-sb-web",{token:"fixture",id:sid,userId:id},900);
  const cookie=res.headers.get("set-cookie").split(";")[0];
  const send=(body,session=sid,files=false)=>authorize(new Request(origin+"/api/web/startupbot-plan",{
    headers:{cookie,...(files?{"x-startupbot-files":"1"}:{}),"x-startupbot-session":session,origin,"content-type":"application/json"},
    ...(body&&{method:"POST",body:JSON.stringify(body)}),
  }),env);
  assert.equal((await send(undefined,"")).status,403);
  assert.equal((await send(undefined,"old")).status,401);
  assert.deepEqual(await (await send()).json(),{ready:true,plan:"max"});
  const history=Array.from({length:6},(_,i)=>({question:"Q"+i,answer:"Đ".repeat(900)}));
  const draft={history,text:"A",model:"openrouter/auto",id:crypto.randomUUID(),stream:true};
  const response=await send(draft);
  assert.match(response.headers.get("content-type"),/ndjson/);
  assert.match(await response.text(),/yes/);
  assert.deepEqual(calls[1],{subject:owner,action:"draft",input:draft});
  assert.equal((await send({...draft,text:"Đ".repeat(32768)})).status,400);
  assert.equal(calls.length,2);
  const media={...draft,attachments:{images:["data:image/jpeg;base64,/9j/"+ "a".repeat(65536)]}};
  assert.equal((await send(media)).status,400);
  assert.equal((await send(media,"old",true)).status,401);
  assert.equal((await send(media,sid,true)).status,200);
  assert.equal(calls.length,3);
  assert.deepEqual(calls[2],{subject:owner,action:"draft",input:media});
  const source=async (list=false)=>{
    const key=await vault(env,new Request(origin)).set(new Response(),"__Host-sb-key",
      {sid,id:"openai",key:"test",model:"test",slots:{active:1,others:list?[{slot:2,key:"alternate",model:"test"}]:[]}},900);
    const auth=await authorize(new Request(origin+"/api/web/provider",{headers:{
      cookie:cookie+"; "+key.headers.get("set-cookie").split(";")[0],origin,"x-startupbot-session":sid,"x-startupbot-backup":"1"
    }}),env);
    return auth.json();
  };
  assert.deepEqual(await source(),{provider:"openai",model:"test",connected:true,singleSource:true});
  assert.equal((await source(true)).singleSource,false);

  // A separate device can revoke or change the issuer identity without clearing the browser grant.
  for (const after of [null, {...owner,id:"different"}, {...owner,email:"new@example.test"}, {...owner,emailVerified:false}]) {
    let reads=0;
    identity=()=> ++reads===1 ? Response.json({user:owner}) :
      after ? Response.json({user:after}) : new Response(null,{status:401});
    assert.equal((await send(media,sid,true)).status,401);
    assert.equal(reads,2);
    assert.equal(calls.length,3,"changed issuer credentials must not reach billing");
  }
  identity=()=>Response.json({user:owner});
  let writer, cancelled=false;
  env.ACCOUNT_PLANS.lookup=async()=>new Response(new ReadableStream({
    start(controller){writer=controller},
    cancel(){cancelled=true},
  }),{headers:{"content-type":"application/x-ndjson"}});
  const live=await send(draft);
  assert.equal(live.status,200);
  const reader=live.body.getReader();
  writer.enqueue(new TextEncoder().encode('{"text":"before"}\n'));
  assert.match(new TextDecoder().decode((await reader.read()).value),/before/);
  const nextFrame=reader.read();
  env.ACCOUNT_PLANS.lookup=async()=>assert.fail("revoked session reached billing");
  // Revoke the browser grant after authorization, while its upload is still in flight.
  const {promise:reading,resolve:started}=Promise.withResolvers();
  let upload;
  const body=new ReadableStream({
    start(controller){upload=controller},
    pull(){started()},
  },{highWaterMark:0});
  const pending=authorize(new Request(origin+"/api/web/startupbot-plan",{
    method:"POST",duplex:"half",body,
    headers:{cookie,origin,"x-startupbot-session":sid,"x-startupbot-files":"1","content-type":"application/json"}
  }),env);
  await reading;
  const logout=await authorize(new Request(origin+"/api/auth/logout",{
    method:"POST",headers:{cookie,origin,"x-startupbot-session":sid}
  }),env);
  assert.equal(logout.status,200);
  writer.enqueue(new TextEncoder().encode('{"text":"after"}\n'));
  assert.deepEqual(await nextFrame,{done:true,value:undefined});
  assert.equal(cancelled,true);
  upload.enqueue(new TextEncoder().encode(JSON.stringify({...media,id:crypto.randomUUID()})));
  upload.close();
  assert.equal((await pending).status,401);
  assert.equal(calls.length,3,"an invalidated upload must never reach billing");
});
