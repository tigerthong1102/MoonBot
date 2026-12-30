import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { registerHooks } from "node:module";
import { createHash, randomUUID } from "node:crypto";

// Replace only the Workers runtime and its Durable Object storage binding in
// this test process. All network calls terminate at explicit local fixtures.
async function workerFixture(t) {
  const native = globalThis.fetch;
  globalThis.fetch = () => { throw Error("unexpected network"); };
  t.after(() => { globalThis.fetch = native; });
  const modules = new Map([
    ["cloudflare:workers", "export class WorkerEntrypoint {constructor(ctx,env){this.ctx=ctx;this.env={...env}}} export class DurableObject extends WorkerEntrypoint {}"],
    ["node:sqlite", "export class DatabaseSync { constructor(storage) {return storage.db} }"],
  ]);
  const hooks = registerHooks({
    resolve(specifier,context,next) {
      if (modules.has(specifier)) return { shortCircuit:true, url:"data:text/javascript,"+encodeURIComponent(modules.get(specifier)) };
      return next(specifier,context);
    },
  });
  t.after(()=>hooks.deregister());
  const { Acceptance } = await import("./local-only.mjs");
  const { managedTermsRevision } = await import("../../apps/ai-pilot/commercial/managed-terms.mjs");
  const db = new DatabaseSync(":memory:");
  t.after(()=>db.close());
  db.tx = fn => {
    if (db.isTransaction) return fn();
    db.exec("BEGIN IMMEDIATE");
    try { const result=fn(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  };
  const tasks=[];
  let wake=null;
  const ctx={storage:{db,getAlarm:async()=>wake,setAlarm:async at=>{wake=at},deleteAlarm:async()=>{wake=null}},waitUntil:p=>tasks.push(p)};
  const object=new Acceptance(ctx,{});
  const user={id:"buyer",email:"buyer@example.org",emailVerified:true};
  return {ctx,object,user,tasks,db,managedTermsRevision,wake:()=>wake,
    restart:()=>Object.assign(new Acceptance(ctx,{}),{http:object.http})};
}

test("paid worker from private checkout through verified Auto stream and settlement", async t => {
  const {ctx,object,user,tasks,db,managedTermsRevision}=await workerFixture(t);
  const { AccountPlans, default:worker } = await import("./production.mjs");
  const { smartAuto } = await import("../../apps/ai-pilot/commercial/pass-chat.mjs");
  const { reviewed } = await import("./pass-routes.mjs");
  object.env.PASS_CATALOG="verified-v1";
  const env={...object.env,ACCOUNTS:{fetch:async()=>Response.json({user})},ACCEPT:{getByName:()=>object}};
  const app=new AccountPlans(ctx,env);
  const original=object.http;
  const actual=reviewed.find(r=>r.id==="deepseek/deepseek-v4.1-flash-1214");
  const shape={context_length:32000,supported_parameters:["max_tokens"],pricing:{prompt:"0.000000015",completion:"0.00000006"}};
  let calls=0,receiptReads=0,releaseReceipt;
  const receiptAvailable=new Promise(resolve=>{releaseReceipt=resolve});
  object.http=async(url,opts)=>{
    const path=new URL(url).pathname;
    const data=value=>Response.json({data:value});
    if (path.endsWith("/models")) return data([{id:actual.id,canonical_slug:actual.pin,...shape,
      architecture:{input_modalities:["text"],output_modalities:["text"]}}]);
    if (path.endsWith("/endpoints")) return data({id:actual.id,endpoints:[{...shape,
      status:0,provider_name:actual.provider,model_id:actual.id,tag:actual.tag}]});
    if (path.includes("/model-availability/")) return data({id:JSON.parse(env.PRIVATE_CONFIG).router.guardrail,
      policy_type:"model_availability",config:{allowed_models:[actual.pin],allowed_providers:[actual.tag]}});
    if (path.endsWith("/chat/completions")) {
      calls++;
      const body=JSON.parse(opts.body);
      assert.equal(body.model,smartAuto);
      assert.equal(body.reasoning,undefined);
      assert.equal(body.service_tier,undefined);
      assert.equal(body.plugins,undefined);
      assert.equal(body.provider.only,undefined);
      assert.equal(body.provider.allow_fallbacks,undefined);
      assert.equal(body.messages.at(-2).content,"A449");
      assert.equal(body.messages.at(-1).content,"Hello");
      const frame=extra=>"data: "+JSON.stringify({id:"gen-mock",model:actual.id,provider:actual.provider,...extra})+"\n\n";
      return new Response(frame({choices:[{delta:{content:"Answer"}}]})+
        frame({choices:[{delta:{},finish_reason:"stop"}],usage:{cost:0.00000078,prompt_tokens:40,completion_tokens:3}})+
        "data: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
    }
    if (path.endsWith("/generation")) {
      assert.equal(opts.method,"GET");
      await receiptAvailable;
      if (++receiptReads===1)return Response.json({error:"not ready"},{status:404});
    }
    if (path.endsWith("/generation")) return data({id:"gen-mock",external_user:createHash("sha256").update(user.id).digest("hex"),
      model:actual.pin,provider_name:actual.provider,is_byok:false,total_cost:0.00000078,native_tokens_prompt:40,native_tokens_completion:3});
    return original(url,opts);
  };
  const plan=()=>app.lookup(user,"status",{});
  assert.equal((await plan()).ready,false);
  await object.request("purchase",user,{cents:50,kind:"pass50",agree:true,revision:managedTermsRevision});
  assert.equal((await plan()).ready,false);
  object.pay();
  await object.tick();
  assert.equal((await plan()).defaultModel,smartAuto);
  await assert.rejects(app.lookup({...user,id:"different"},"status",{}),/identity/);
  assert.equal((await app.lookup({...user,email:"other@example.org"},"status",{})).ready,false);
  assert.equal((await app.lookup(user,"draft",{model:smartAuto,prepare:true})).prepared,true);
  await Promise.all(tasks);
  assert.equal(calls,0);
  const input={id:randomUUID(),model:smartAuto,text:"Hello",stream:true,history:Array.from({length:450},(_,i)=>({question:"Q"+i,answer:"A"+i}))};
  input.history[0].answer+="a".repeat(65536-Buffer.byteLength(JSON.stringify(input)));
  const nativeRequest=()=>new Request("https://billing.startupbot.ai/v1/plan/draft",{method:"POST",body:JSON.stringify(input),
    headers:{authorization:"Bearer synthetic-only","content-type":"application/json"}});
  // This file fits its upload envelope but not the serialized model prompt.
  // The client must be able to edit it without an uncertain delivery warning.
  input.attachments={documents:['"'.repeat(4700)]};
  const tooLarge=await worker.fetch(nativeRequest(),env);
  assert.deepEqual(JSON.parse(await tooLarge.text()),{error:"too_large"});
  assert.equal(calls,0);
  assert.equal(object.init().s.current(user.id).pending,0);
  delete input.attachments;
  const res=await worker.fetch(nativeRequest(),env);
  assert.match(res.headers.get("content-type"),/ndjson/);
  assert.deepEqual((await res.text()).trim().split("\n").map(JSON.parse),[{text:"Answer"},
    {done:true,model:actual.id,provider:actual.provider,historyTruncated:true}]);
  // A complete answer is visible while verification is still outstanding.
  assert.ok(object.init().s.current(user.id).pending>0);
  const pending=object.request("status",user,{});
  setTimeout(releaseReceipt,5);
  const fresh=await pending;
  assert.equal(receiptReads,2);
  assert.equal(fresh.settling,false);
  assert.equal(fresh.reconciling,false);
  await Promise.all(tasks);
  assert.equal(object.init().s.current(user.id).spent,1);
  assert.equal(object.init().s.current(user.id).pending,0);
  assert.match(await (await worker.fetch(nativeRequest(),env)).text(),/unavailable/);
  assert.equal(calls,1);
  assert.ok(await object.receipt(user));
  const end=object.init().s.current(user.id).end;
  t.mock.method(Date,"now",()=>end+1);
  assert.equal((await object.request("status",user,{})).review,false);
  assert.ok(await object.receipt(user));
  db.exec("UPDATE ai_periods SET frozen=1");
  assert.equal((await object.request("status",user,{})).review,true);
  assert.equal(await object.receipt(user),null);
});

async function paidPass(t,intercept) {
  const f=await workerFixture(t);
  const {object,user,managedTermsRevision,db}=f;
  const http=object.http;
  const calls={creates:0,patches:0};
  object.http=async(url,init)=>{
    const path=new URL(url).pathname;
    if(path.endsWith("/keys")&&init.method==="POST")calls.creates++;
    if(path.includes("/keys/")&&init.method==="PATCH")calls.patches++;
    await intercept?.(object,path,init.method);
    return http(url,init);
  };
  await object.request("purchase",user,{cents:50,kind:"pass50",agree:true,revision:managedTermsRevision});
  object.pay();
  return {...f,calls,state:()=>db.prepare("SELECT state FROM ai_keys").get().state};
}

test("cold prepaid pass cleans up an interrupted assignment before expiry",async t=>{
  const f=await paidPass(t);
  await f.object.tick();
  f.db.exec("UPDATE ai_keys SET state='assigning'");
  await f.ctx.storage.deleteAlarm();
  const restarted=f.restart();
  await restarted.request("status",f.user,{});
  await Promise.all(f.tasks);
  assert.ok(f.wake()>0&&f.wake()<=Date.now()+60000);
  await restarted.alarm();
  assert.equal(f.state(),"disabled");
  await restarted.tick();
  assert.deepEqual(f.calls,{creates:1,patches:1});
});

for(const fail of ["GET","PATCH"])test("prepaid pass retries failed "+fail+" after assignment fails",async t=>{
  let now=Date.now(),failed=false,attempts=0;
  t.mock.method(Date,"now",()=>now);
  const f=await paidPass(t,async(_,path,method)=>{
    if(path.includes("/assignments/")&&method==="PUT"){
      failed=true;
      throw Error("assignment failed");
    }
    if(failed&&path.includes("/keys/")&&method===fail&&++attempts===1)throw Error("cleanup unavailable");
  });
  await f.object.alarm();
  assert.equal(f.wake(),now+60000);
  assert.equal(f.state(),"disabling");
  now=f.wake();
  await f.object.alarm();
  assert.equal(f.state(),"disabled");
  assert.equal(f.wake(),null);
  await f.object.tick();
  assert.deepEqual(f.calls,{creates:1,patches:fail==="GET"?1:2});
});

test("concurrent prepaid tick leaves a live assignment alone",async t=>{
  let during;
  const f=await paidPass(t,async(object,path,method)=>{
    if(path.includes("/assignments/")&&method==="PUT"){
      await object.tick();
      during=f.state();
    }
  });
  await f.object.tick();
  assert.equal(during,"assigning");
  assert.equal(f.state(),"ready");
  assert.deepEqual(f.calls,{creates:1,patches:0});
});

test("unknown prepaid creation remains in review after restart without another POST",async t=>{
  const f=await paidPass(t,async(_,path,method)=>{
    if(path.endsWith("/keys")&&method==="POST")throw Error("creation outcome unknown");
  });
  await f.object.alarm();
  assert.equal(f.state(),"creating");
  const restarted=f.restart();
  await restarted.alarm();
  assert.equal(f.state(),"creating");
  assert.deepEqual(f.calls,{creates:1,patches:0});
});
