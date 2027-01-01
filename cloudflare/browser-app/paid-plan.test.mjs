import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {appBilling} from "./billing.mjs";
import {authorize,vault} from "./auth.mjs";
import {customerForAccount} from "../billing-live/customer.mjs";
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
  state.env = env;
  state.cookie = cookie;
  state.base = {account:await digest("startupbot-web-v1/"+user.id),sessionId:sid};
  return state;
}

test("a stale email sign-in cannot overwrite a temporary workspace opened in another tab", async () => {
  const f = await usageFixture(true);
  f.env.LOGIN = {limit:()=>({success:true})};
  const origin="https://app.startupbot.ai";
  for (const step of ["start", "approve", "poll"]) {
    const request = new Request(origin+"/api/web/"+step, {method:"POST",
      headers:{origin,cookie:f.cookie,"content-type":"application/json"},body:JSON.stringify({email:f.user.email})});
    const response=await authorize(request,f.env,()=>assert.fail("unexpected dispatch"));
    assert.equal(response.status,409);
    assert.equal(response.headers.get("x-startupbot-workspace-changed"),"1");
    assert.equal(response.headers.has("set-cookie"),false);
  }
  assert.equal(f.reads,0);
  assert.equal((await f.request({path:"/api/auth/session"})).status,200);
});

test("the authenticated usage route reads only status without a provider and returns only the approved badge", async () => {
  const f = await usageFixture();
  const response = await f.request();
  assert.equal(response.status,200);
  assert.equal(response.headers.get("cache-control"),"private, no-store");
  assert.equal(response.headers.get("set-cookie"),null);
  assert.deepEqual(await response.json(),{
    ...f.base, commercial:{name:"Startup AI Plus",active:true,end:f.plan.ends},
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

test("app billing keeps the catalog, orders, credits, and invoices on the chat origin", async () => {
  const root = "https://app.startupbot.ai/billing";
  for (const suffix of ["?lang=en&entry=web","?plan=pro","?view=invoices","?view=credits"]) {
    const response = await appBilling(new Request(root + suffix), {});
    assert.equal(response.status,200);
    assert.match(response.headers.get("cache-control"),/no-store/);
    const html = await response.text();
    assert.doesNotMatch(html,/https:\/\/startupbot.ai\/billing\?|href="\/en\/(pricing|privacy)|name="password"/);
    const js = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
    assert.doesNotThrow(()=>new Function(js));
    if (suffix.includes("entry")) {
      assert.equal(html.split("<article>").length,7);
      assert.match(html,/https:\/\/app.startupbot.ai\/billing\?lang=en&amp;view=invoices/);
      assert.doesNotMatch(html, /id="(continue|invoiceLink)"[^>]+target="_blank"/);
    } else if (!suffix.includes("credits")) {
      assert.match(html,/data-hosted="true"/);
      assert.match(html,/href="\/sign-in\?billing=(pro|invoices)&amp;lang=en"/);
      assert.doesNotMatch(html,/id="password"/);
    }
  }
  for (const suffix of ["?plan=unknown","?view=invoices&plan=pro","/customer/unknown","/admin"])
    assert.equal((await appBilling(new Request(root+suffix),{})).status,404);
  const returned = await appBilling(new Request(root+"/return?plan=ultra"),{});
  assert.equal(returned.headers.get("location"),"https://app.startupbot.ai/#plan-updated");
});

test("billing uses the verified browser owner, confirms the quoted amount and rejects a changed session", async () => {
  const f = await usageFixture();
  const origin = "https://app.startupbot.ai";
  const request = (action,body,headers={}) => appBilling(new Request(origin+"/billing/customer/"+action,{
    method:"POST",headers:{origin,cookie:f.cookie,"content-type":"application/json","x-startupbot-session":f.base.sessionId,...headers},
    body:JSON.stringify(body),
  }),f.env);
  const orders = [];
  const ledger = {
    status:async()=>({eligible:true}), receipt:async()=>null,
    checkout:async(user,plan,body)=>{
      orders.push([user,plan,body.cents]);
      return {url:"https://checkout.dodopayments.com/session/cks_mock"};
    },
  };
  const config = {PRIVATE_CONFIG:"{}",MONTHLY:{getByName:()=>ledger},MONTHLY_CONFIG:"{}",MONTHLY_ENROLL:"open"};
  f.env.ACCOUNT_PLANS.customer = (user,action,body,again) => customerForAccount(config,action,user,body,again);
  const response = await request("session",{plan:"pro"});
  assert.equal(response.status,200);
  const s = await response.json();
  assert.equal(s.cents,5000);
  assert.equal(s.email,f.user.email);
  assert.equal(s.canPay,true);
  const input = {plan:"pro",email:s.email,cents:s.cents,monthly:true,agree:true,revision:s.revision};
  assert.equal((await request("checkout",input,{"x-startupbot-session":"old"})).status,401);
  assert.equal((await request("checkout",input,{origin:"https://startupbot.ai"})).status,403);
  assert.equal((await request("checkout",{...input,cents:50})).status,409);
  assert.equal((await request("checkout",{...input,email:"other@example.test"})).status,409);
  assert.equal((await request("checkout",{...input,agree:false})).status,409);
  assert.deepEqual(orders,[]);
  assert.equal((await request("checkout",input)).status,200);
  assert.deepEqual(orders,[[f.user,"pro",5000]]);
});

for (const delayed of ["poll","temporary"]) {
  test("only the first completed sign-in can write session cookies when "+delayed+" is in flight", async t => {
    const f = await usageFixture();
    f.env.LOGIN = {limit:()=>({success:true})};
    const origin = "https://app.startupbot.ai";
    const paused = Promise.withResolvers(), resume = Promise.withResolvers();
    async function wait(step) {
      if (delayed !== step) return;
      paused.resolve();
      await resume.promise;
    }
    const identity = f.env.ACCOUNTS.fetch;
    f.env.ACCOUNTS.fetch = async req => {
      const path = new URL(req.url).pathname;
      if (path === "/v1/device/start") return Response.json({code:"ABCDE00000",secret:"a".repeat(64)});
      if (path !== "/v1/device/poll") return identity(req);
      await wait("poll");
      return Response.json({}, {headers:{"set-auth-token":"private-token"}});
    };
    t.mock.method(globalThis,"fetch",async () => {
      await wait("temporary");
      return Response.json({data:[{id:"gpt-5.4-mini"}]});
    });
    const send = (step,body,cookie="") => authorize(new Request(origin+"/api/web/"+step, {
      method:"POST", headers:{origin,cookie,"content-type":"application/json"},body:JSON.stringify(body),
    }),f.env,()=>assert.fail("unexpected dispatch"));
    const start = await send("start",{email:f.user.email});
    const challenge = start.headers.get("set-cookie").split(";")[0];
    const login = {
      poll:()=>send("poll",{code:"ABCDE00000"},challenge),
      temporary:()=>send("temporary",{provider:"openai",key:"sk-"+randomBytes(24).toString("hex")},challenge),
    };
    const late = login[delayed]();
    await Promise.race([paused.promise,late.then(()=>assert.fail("request did not reach provider"))]);
    const winner = await login[delayed==="poll" ? "temporary" : "poll"]();
    resume.resolve();
    assert.equal(winner.status,200);
    assert.ok(winner.headers.getSetCookie().some(value=>value.startsWith("__Host-sb-web=")));
    const result = await late;
    assert.equal(result.status,409);
    assert.equal(result.headers.get("x-startupbot-workspace-changed"),"1");
    assert.deepEqual(result.headers.getSetCookie(),[]);
  });
}
