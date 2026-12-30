import { defaultRouter } from "./default-router.mjs";
import { receiptDirectory } from "./auto-receipts.mjs";
import {streamFailure} from "../../apps/ai-pilot/commercial/pass-chat.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inferenceFixture } from "../../apps/ai-pilot/commercial/inference-fixture.mjs";
import { inference } from "../../apps/ai-pilot/commercial/inference.mjs";
import { enabledModels } from "../../apps/ai-pilot/commercial/allowance.mjs";
import { smartAuto, paidDefault } from "../../apps/ai-pilot/commercial/pass-chat.mjs";
import { routeInventory, reviewed } from "./pass-routes.mjs";
import { maximumCost } from "../../apps/ai-pilot/router.mjs";
import { digest } from "../../apps/ai-pilot/ledger.mjs";

const small = "openai/gpt-6-luna", large = "anthropic/claude-sonnet-5.6";
const rules = [small,large].map(id => reviewed.find(row => row.id === id));
const defaults = { cost: 0.0000033, prompt_tokens: 40, completion_tokens: 3, total_tokens: 43, is_byok: false };

test("Restricted paid inventories share the default without adding any concrete entitlement", async () => {
  const r=reviewed.find(row=>row.id==="openai/gpt-6.3-astra");
  const inventory=routeInventory({guardrail:"guard"});
  const read=inventory.limitAPI(async ()=>({data:{id:"guard",policy_type:"model_availability",
    config:{allowed_models:[r.pin],allowed_providers:[r.tag]}}}));
  await read("guardrails/policies/model-availability/guard");
  assert.deepEqual(await inventory.list({refreshRoutes:async()=>[r.id]}),[smartAuto,r.id]);
  assert.deepEqual(inventory.autoCandidates(),[r.id]);
  assert.deepEqual(inventory.autoCandidates([]),[]);
  assert.equal(paidDefault([r.id]),undefined);
});

// Real SQLite reservation, key checks, route inventory, stream parser and
// reconciler. Only the upstream HTTP responses are synthetic.
async function fixture(t, native=false, vision=false) {
  const f = inferenceFixture(undefined, undefined, true);
  const { s, options, config, calls } = f;
  // Keep the synthetic organization above the unchanged $1 workspace ceiling
  // even after the first receipt has settled.
  options.credits.total_credits = 2;
  t.after(() => s.db.close());
  const inventory = routeInventory(config, ids => enabledModels(s, ids, ids));
  const routes = new Map();
  options.rows = rules.map(({id,pin,prompt,completion,input,provider,tag}) => {
    const pricing = { prompt: String(prompt / 1e6), completion: String(completion / 1e6), input_cache_write: String(input / 1e6) };
    const data = { pricing, supported_parameters: ["max_tokens"], context_length: 32000 };
    routes.set(id, { id, endpoints: [{...data, status:0, max_completion_tokens:8192, model_id:id, provider_name:provider, tag}] });
    return { ...data, id, canonical_slug:pin, architecture:{input_modalities:vision && id===small ? ["text","image"] : ["text"],output_modalities:["text"]} };
  });
  options.endpointFor = id => routes.get(id);
  options.policyModels = rules.map(r => r.pin);
  options.providers = rules.map(r => r.tag);
  options.receiptModel = rules[0].pin;
  const response = { model:small, provider:"OpenAI", usage:{...defaults} };
  const receipt = { native_tokens_prompt:40, native_tokens_completion:3 };
  const paths = [];
  const api = inventory.limitAPI(async (path,...args) => {
    paths.push(path);
    if(path.startsWith("guardrails/policies/assignments/"))await options.onAssignment?.();
    const result = await f.api(path,...args);
    if(path.startsWith("guardrails/policies/assignments/") && options.revoked)
      result.data.policy_ids=[];
    if (path.startsWith("generation?")) {
      await options.onReceipt?.();
      Object.assign(result.data,receipt);
    }
    return result;
  });
  const ai = inference(s,config,api);
  s.availableModels = inventory.available;
  s.autoCandidates = inventory.autoCandidates;
  if (native) {
    s.defaultRouter=defaultRouter;
    s.passEntitled=()=>true;
    s.autoCandidates=inventory.authorizedAuto;
    s.currentAutoPolicy=inventory.currentPolicy;
  }
  s.funding = ai.fundingGuard;
  await inventory.list(ai);
  await ai.activate(s.active("a").id);
  s.prepaidPass = true;
  s.ledger.inFlight = owner => s.get("SELECT count(*) n FROM requests WHERE owner=? AND state='held'",owner).n;
  options.dispatch = async (_,key,body) => {
    const {id} = calls.at(-1);
    const finish_reason = options.finish ?? "stop";
    if (!body.stream)
      return {id,...response,choices:[{finish_reason,message:{content:options.reply ?? "Hello!"}}]};
    const {usage,...identity} = response;
    const frame = chunk => "data: " + JSON.stringify({id,...chunk}) + "\n\n";
    return new Response(
      frame({...identity,choices:[{delta:{content:"Hello"}}]}) +
      frame({...identity,...options.second,...(options.combined ? {usage} : {}),choices:[{delta:{content:"!"},finish_reason}]}) +
      (options.combined ? "" : frame({usage,choices:[]})) + (options.cutAfterUsage ? "" : "data: [DONE]\n\n"),
      { headers:{"Content-Type":"text/event-stream"} });
  };
  const draft = (opts={}, delta, authorize=async()=>{}) =>
    ai.draft("a",{id:randomUUID(),model:smartAuto,text:"Current",task:"ask",...opts},authorize,delta);
  return {...f,ai,draft,paths,response,receipt,routes,restart:()=>inference(s,config,api)};
}

test("Auto is real, bounded, filtered, streamed and charged once to the signed-in account", async t => {
  const {s, ai, calls, draft, paths, routes} = await fixture(t);
  const id = randomUUID();
  routes.get(small).endpoints.push({...routes.get(small).endpoints[0],tag:"openai/fast"});
  assert.equal(paidDefault(s.availableModels()),smartAuto);
  await ai.preparePass("a",smartAuto);
  assert.equal(calls.length,0);
  assert.equal(s.current("a").spent,0);
  assert.ok(!paths.includes("models/"+smartAuto+"/endpoints"));
  const before = paths.length, text=[];
  const answer = await draft({id},part=>text.push(part));
  assert.equal(text.join(""),"Hello!");
  assert.deepEqual(answer,{reply:"Hello!",model:small,provider:"OpenAI",cost:4});
  assert.ok(!paths.slice(before).some(p=>p.endsWith("/endpoints")));
  assert.equal(calls.length,1);
  const {body} = calls[0];
  assert.equal(body.model,smartAuto);
  assert.deepEqual(body.plugins,[{id:"auto-router",allowed_models:[small,large]}]);
  assert.deepEqual(body.provider.only,["openai","anthropic"]);
  assert.deepEqual(body.provider.ignore,["openai/fast"]);
  assert.equal(body.provider.allow_fallbacks,false);
  assert.equal(body.provider.data_collection,"deny");
  assert.equal(body.provider.require_parameters,true);
  assert.deepEqual(body.provider.max_price,{prompt:2,completion:10,request:0});
  assert.equal(body.max_tokens,2048);
  assert.equal(body.user,digest("a"));
  assert.equal(body.models,undefined);
  assert.equal(body.stream_options.include_usage,true);
  const held=s.get("SELECT held FROM allocations WHERE request=?",id).held;
  assert.equal(held,maximumCost(body,{maxPromptUsdPerMillion:4,maxOutputUsdPerMillion:10}));
  assert.equal(s.get("SELECT model FROM ai_auto_routes WHERE request=?",id).model,small);
  assert.equal(s.get("SELECT pin FROM ai_route_receipts WHERE request=?",id).pin,rules[0].pin);
  assert.equal(s.get("SELECT output FROM usage_details WHERE requestId=?",id).output,3);
  assert.equal(await ai.reconcile("a",id),4);
  await assert.rejects(draft({id}));
  assert.equal(calls.length,1);
  assert.equal(s.current("a").spent,4);
  assert.equal(s.current("b").spent,0);
});

test("Auto can reconcile a lost [DONE] once after restart without replaying the chat", async t => {
  const {s, calls, draft, options, restart, receipt} = await fixture(t);
  const id = randomUUID();
  options.cutAfterUsage = true;
  await assert.rejects(draft({id}, () => {}), /incomplete_stream/);
  assert.equal(s.get("SELECT reported FROM ai_evidence WHERE request=?", id).reported, 4);
  assert.equal(s.get("SELECT model FROM ai_auto_routes WHERE request=?", id).model, small);
  assert.ok(s.current("a").pending > 0);
  const recovered = restart();
  receipt.native_tokens_prompt++;
  await assert.rejects(recovered.reconcile("a", id), /pending_reconciliation/);
  assert.ok(s.current("a").pending > 0);
  receipt.native_tokens_prompt--;
  assert.equal(await recovered.reconcile("a", id), 4);
  assert.equal(await recovered.reconcile("a", id), 4);
  assert.equal(s.current("a").pending, 0);
  assert.equal(s.current("a").spent, 4);
  await assert.rejects(draft({id}));
  assert.equal(calls.length, 1);
  options.cutAfterUsage = false;
  assert.equal((await draft({}, () => {})).cost, 4);
  assert.equal(s.current("a").spent, 8);
});

test("Auto keeps usage when delivery of a combined final frame fails", async t => {
  const {s, calls, draft, options, restart} = await fixture(t);
  const id = randomUUID();
  options.combined = true;
  await assert.rejects(draft({id}, text => {
    if (text === "!") throw Error("delivery_failed");
  }), /delivery_failed/);
  assert.equal(await restart().reconcile("a", id), 4);
  assert.equal(s.current("a").pending, 0);
  assert.equal(s.current("a").spent, 4);
  assert.equal(calls.length, 1);
});

test("Auto never seals unfinished usage as proof", async t => {
  const {s, draft, options, restart} = await fixture(t);
  const id = randomUUID();
  options.cutAfterUsage = true;
  options.finish = "";
  await assert.rejects(draft({id}, () => {}), /incomplete_stream/);
  assert.equal(s.get("SELECT model FROM ai_auto_routes WHERE request=?", id), undefined);
  await assert.rejects(restart().reconcile("a", id), /pending_reconciliation/);
  assert.ok(s.current("a").pending > 0);
});

test("Auto submission honors a paused model, exact provider, changed price, revoked key and disabled entitlement", async t => {
  const {s, options, calls, keys, draft, routes} = await fixture(t);
  s.run("INSERT INTO ai_controls VALUES(?,1)","model:"+large);
  await draft();
  assert.deepEqual(calls[0].body.plugins[0].allowed_models,[small]);
  const route = routes.get(small).endpoints[0];
  route.provider_name="Other";
  await assert.rejects(draft(),/model_unavailable/);
  route.provider_name="OpenAI";
  const old = route.pricing;
  route.pricing={...old,prompt:"0.0000101"};
  await assert.rejects(draft(),/model_unavailable/);
  route.pricing=old;
  keys[0].disabled=true;
  await assert.rejects(draft(),/key_review/);
  keys[0].disabled=false;
  options.providers=["anthropic"];
  await assert.rejects(draft(),/model_unavailable/);
  assert.equal(s.availableModels().includes(smartAuto),false);
  s.prepaidPass=false;
  await assert.rejects(draft(),/invalid_draft|model_unavailable/);
  assert.equal(calls.length,1);
});

test("An ambiguous dispatch, substituted model or conflicting stream never retries or settles", async t => {
  for (const change of [{model:smartAuto},{model:"another/model"},{provider:"Anthropic"},
    {usage:undefined},{usage:{...defaults,is_byok:true}},{usage:{...defaults,cost:0.001}},
    {usage:{...defaults,completion_tokens:-1}},{usage:{...defaults,total_tokens:55}},{usage:{...defaults,cost:null}}]) {
    const {ai, s, response, calls, draft} = await fixture(t);
    Object.assign(response,change);
    const id=randomUUID(), text=[];
    await assert.rejects(draft({id},v=>text.push(v)),/pending_reconciliation/);
    if (change.model || change.provider) assert.equal(text.length,0);
    await assert.rejects(ai.reconcile("a",id),/pending_reconciliation/);
    assert.equal(s.current("a").pending,s.current("a").spent);
    assert.ok(s.current("a").pending>0);
    assert.equal(calls.length,1);
  }
  for (const second of [{model:large,provider:"Anthropic"},{provider:"Anthropic"},{id:"gen-switched"}]) {
    const {s, options, draft, calls}=await fixture(t);
    options.second=second;
    const text=[];
    await assert.rejects(draft({},v=>text.push(v)));
    assert.deepEqual(text,["Hello"]);
    assert.equal(calls.length,1);
    assert.ok(s.current("a").pending>0);
  }
});

test("Concurrent retries share at most one debit and revoked preflight checks cannot spend", async t => {
  const {draft,s,calls,ai}=await fixture(t);
  const id=randomUUID();
  const result=await Promise.allSettled([draft({id}),draft({id})]);
  assert.equal(result.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(calls.length,1);
  assert.equal(s.current("a").spent,4);
  await ai.preparePass("a",smartAuto);
  let checks=0;
  await assert.rejects(draft({},()=>{},async()=>{
    if (++checks === 2) s.run("INSERT INTO ai_controls VALUES(?,1)","model:"+small);
  }),/model_unavailable/);
  assert.equal(s.current("a").spent,4);
  assert.equal(calls.length,1);
});

test("Generation proof requires actual route, exact owner, native usage, cost and no BYOK, even after a restart", async t => {
  const {restart,s,receipt,calls,draft}=await fixture(t);
  const id=randomUUID();
  receipt.provider_name="Other";
  const answer=await draft({id});
  assert.equal(answer.pending,true);
  assert.equal(answer.model,small);
  const ai=restart();
  delete receipt.provider_name;
  for (const [key,value] of Object.entries({id:"gen-wrong",model:smartAuto,external_user:digest("b"),
    native_tokens_prompt:99,native_tokens_completion:null,total_cost:0.000005,is_byok:true})) {
    const old=receipt[key];
    receipt[key]=value;
    await assert.rejects(ai.reconcile("a",id),/pending_reconciliation/);
    if (old===undefined)delete receipt[key]; else receipt[key]=old;
    assert.ok(s.current("a").pending>0);
  }
  receipt.model=small;
  assert.equal(await ai.reconcile("a",id),4);
  assert.equal(s.current("a").spent,4);
  assert.equal(s.current("a").pending,0);
  assert.equal(calls.length,1);
});

test("Reasoning-only length outcome is explicit and metered without requesting another answer", async t => {
  const {options,calls,draft,s}=await fixture(t);
  options.finish="length";
  options.reply="";
  assert.deepEqual(await draft(),{reply:"",truncated:true,cost:4,model:small,provider:"OpenAI"});
  assert.equal(s.current("a").pending,0);
  assert.equal(calls.length,1);
});

test("Many turns survive a model change. Byte, context and balance limits remove oldest complete pairs", async t => {
  const {s,options,calls,draft,routes}=await fixture(t);
  const history=Array.from({length:24},(_,i)=>({question:"Q"+i,answer:"A"+i,model:large}));
  options.finish="length";
  const result=await draft({model:small,history});
  assert.equal(result.truncated,true);
  assert.equal(result.historyTruncated,undefined);
  assert.deepEqual(calls[0].body.messages.slice(1,-1).map(m=>m.content),history.flatMap(h=>[h.question,h.answer]));
  routes.get(small).endpoints[0].max_prompt_tokens=1950;
  const short=await draft({model:small,history});
  assert.equal(short.historyTruncated,true);
  const clipped=calls[1].body.messages;
  assert.ok(clipped.length>4 && clipped.length < 50);
  assert.equal(clipped.at(-2).content,"A23");
  assert.equal(clipped.at(-1).content,"Current");
  routes.get(small).endpoints[0].max_prompt_tokens=32000;
  s.run("UPDATE grants SET spent=198600 WHERE owner='a'");
  const aged=await draft({history:Array.from({length:450},(_,i)=>({question:"Q"+i,answer:"A"+i}))});
  assert.equal(aged.historyTruncated,true);
  assert.equal(calls[2].body.messages.at(-2).content,"A449");
  assert.deepEqual(calls[2].body.plugins[0].allowed_models,[small]);
  s.run("UPDATE grants SET spent=199999 WHERE owner='a'");
  await assert.rejects(draft({history}),/allowance_exhausted/);
  assert.equal(calls.length,3);
});

test("Auto submits the same unmodified router for everyday and difficult requests, with no cost tier or effort",async t=>{
  const {calls,draft,s,paths}=await fixture(t,true);
  for (const text of ["Hi","Làm ơn dịch cụm từ nguyên nhân gốc.","Prove the invariant or find a counterexample."]) {
    const before=paths.length;
    await draft({text},()=>{});
    const {body}=calls.at(-1);
    assert.equal(body.model,"openrouter/auto");
    for(const prop of ["models","reasoning","plugins","service_tier"]) assert.equal(body[prop],undefined);
    assert.deepEqual(Object.keys(body.provider).sort(),["data_collection","max_price","require_parameters"]);
    assert.equal(body.provider.data_collection,"deny");
    assert.equal(body.messages.at(-1).content,text);
    assert.ok(!paths.slice(before).some(p=>p.endsWith("/endpoints")));
  }
  assert.equal(calls.length,3);
  assert.equal(s.current("a").spent,12);
  assert.equal(s.current("a").pending,0);
});

test("Every reviewed revision has receipt identities without a top-five shortlist",()=>{
  for(const {id,pin} of reviewed) {
    const [version,rows]=receiptDirectory.get(id);
    assert.equal(version,pin);
    assert.ok(rows.length);
    for(const [tag,provider,...prices] of rows) {
      assert.ok(tag && provider);
      assert.ok(prices.every(n=>Number.isFinite(n)&&n>=0));
    }
  }
  const catalog=new Map(reviewed.map(r=>[r.id,r]));
  const route=defaultRouter([...catalog.keys()],catalog,{
    allowed_models:reviewed.map(r=>r.pin),
    allowed_providers:[...new Set(reviewed.map(r=>r.tag.split("/")[0]))],
  },()=>({input:1200}),77371);
  assert.deepEqual(route.excluded,[]);
  assert.ok(new Set(route.candidates.map(r=>r.id)).size>100);
  assert.ok(1200*route.input+2048*route.output<=77371);
  assert.ok(route.candidates.some(r=>r.id==="qwen/qwen4-35b-a3b"&&r.provider==="Wafer"));
});

test("Native Auto verifies every admitted rate for one provider and reconciles exactly once",async t=>{
  for(const stream of [true,false]) {
    const {s,calls,draft,response,receipt,ai}=await fixture(t,true);
    Object.assign(response.usage,{prompt_tokens:1000,completion_tokens:100,total_tokens:1100,cost:0.00015});
    Object.assign(receipt,{native_tokens_prompt:1000,native_tokens_completion:100,total_cost:0.00015});
    const id=randomUUID();
    await draft({id,text:"a".repeat(800)},stream?()=>{}:undefined);
    assert.equal(await ai.reconcile("a",id),150);
    assert.equal(calls.length,1);
    assert.equal(s.current("a").spent,150);
    assert.equal(s.current("a").pending,0);
  }
});

test("A disabled model cannot escape during policy expansion", async t=>{
  const {options,calls,s,draft}=await fixture(t,true);
  s.run("INSERT INTO ai_controls VALUES(?,1)","model:"+large);
  await draft();
  assert.deepEqual(calls[0].body.plugins,[{id:"auto-router",excluded_models:[rules[1].pin]}]);
  options.policyModels=[rules[0].pin];
  await assert.rejects(draft({},undefined,async()=>{options.policyModels=rules.map(r=>r.pin)}),/guardrail_review/);
  assert.equal(calls.length,1);
  assert.equal(s.current("a").pending,0);
});

test("Monthly Auto leaves room for documents and vision without exceeding the input budget",async t=>{
  const {options,calls,s,draft}=await fixture(t,true,true);
  s.prepaidPass=false;
  s.monthlyChat=true;
  delete s.passEntitled;
  options.policyModels=[rules[0].pin];
  const doc="d".repeat(7000);
  const jpeg="data:image/jpeg;base64,"+Buffer.from("ffd8ffc0000b080400040001011100ffda0008010100003f00c0ffd9","hex").toString("base64");
  const images=[jpeg,jpeg];
  await draft({attachments:{documents:[doc]}});
  await draft({attachments:{images}});
  for(const {body} of calls){
    assert.equal(body.model,smartAuto);
    assert.equal(body.plugins,undefined);
    assert.equal(body.provider.only,undefined);
  }
  assert.deepEqual(JSON.parse(calls[0].body.messages.at(-1).content).files,[doc]);
  assert.equal(calls[1].body.messages.at(-1).content.length,3);
  await assert.rejects(draft({attachments:{documents:[doc],images}}), error => {
    assert.deepEqual(streamFailure(error),{error:"too_large"});
    return /invalid_work/.test(error.message);
  });
  assert.deepEqual(streamFailure(Error("invalid_work")),{error:"unavailable"});
  assert.equal(calls.length,2);
  assert.equal(s.current("a").pending,0);
});

test("A settled Auto stream prepares one private metadata snapshot for its next turn only",async t=>{
  const {s,calls,draft,paths}=await fixture(t,true);
  const tasks=[];
  s.deferReceipt=task=>tasks.push(task);
  const checks=()=>paths.filter(path=>path.startsWith("guardrails/policies/assignments/")).length;
  const before=checks();
  const one=await draft({},()=>{});
  assert.ok(one.pending);
  await Promise.all(tasks);
  assert.equal(s.current("a").spent,4);
  assert.equal(s.current("a").pending,0);
  assert.equal(calls.length,1);
  assert.equal(checks(),before+2);
  const reads=checks();
  s.deferReceipt=undefined;
  await draft({text:"Another question"},()=>{});
  assert.equal(calls.length,2);
  assert.equal(checks(),reads);
  await draft({text:"Third"},()=>{});
  assert.equal(checks(),reads+1);
  assert.equal(calls.length,3);
  assert.equal(s.current("a").spent,12);
  assert.equal(s.current("b").spent,0);
});

test("No follow-up preparation on an unconfirmed receipt or changed entitlement",async t=>{
  for(const failure of ["unverified","paused"]){
    const {s,calls,draft,receipt,paths}=await fixture(t,true);
    const tasks=[];
    s.deferReceipt=task=>tasks.push(task);
    if(failure==="unverified")receipt.native_tokens_prompt=99;
    const reads=()=>paths.filter(p=>p.startsWith("guardrails/policies/assignments/")).length;
    const before=reads();
    await draft({},()=>{if(failure==="paused")s.run("UPDATE ai_controls SET paused=1 WHERE scope='inference'")});
    await Promise.all(tasks);
    assert.equal(calls.length,1);
    assert.equal(reads(),before+1);
    assert.equal(s.current("a").pending>0,failure==="unverified");
  }
});

test("Auto never uses a prior proof while a refresh can still revoke a key",async t=>{
  for (const mode of ["valid","revoked","lost"]) {
    await t.test(mode,async child=>{
      const {s,calls,draft,paths,options,ai}=await fixture(child,true);
      child.mock.timers.enable({apis:["Date"],now:Date.now()});
      const reads=()=>paths.filter(p=>p.startsWith("guardrails/policies/assignments/")).length;
      await ai.preparePass("a",smartAuto);
      child.mock.timers.tick(8100);
      let release;
      const gate=new Promise(done=>{release=done});
      options.revoked=mode==="revoked";
      options.onAssignment=async()=>{await gate;if(mode==="lost")throw Error("assignment unavailable")};
      const refreshing=ai.preparePass("a",smartAuto);
      const send=draft({},()=>{});
      await new Promise(done=>setImmediate(done));
      assert.equal(calls.length,0);
      const count=reads();
      release();
      await refreshing;
      if(mode==="valid"){
        await send;
        assert.equal(calls.length,1);
        assert.equal(reads(),count);
        assert.equal(s.current("a").spent,4);
      } else {
        await assert.rejects(send,/guardrail_review|assignment unavailable/);
        assert.equal(calls.length,0);
        assert.equal(s.current("a").spent,0);
      }
    });
  }
});

test("A delayed confirmed receipt primes only one recent Auto turn without replaying the prompt",async t=>{
  const {s,calls,draft,paths,receipt,ai}=await fixture(t,true);
  const tasks=[];
  s.deferReceipt=task=>tasks.push(task);
  const reads=()=>paths.filter(p=>p.startsWith("guardrails/policies/assignments/")).length;
  const id=randomUUID();
  receipt.native_tokens_prompt=99;
  await draft({id},()=>{});
  await Promise.all(tasks);
  assert.ok(s.current("a").pending);
  const before=reads();
  receipt.native_tokens_prompt=40;
  await ai.reconcile("a",id);
  await Promise.all(tasks);
  assert.equal(reads(),before+1);
  assert.equal(s.current("a").pending,0);
  assert.equal(s.current("a").spent,4);
  assert.equal(calls.length,1);
  s.deferReceipt=undefined;
  await draft({text:"One follow-up"},()=>{});
  assert.equal(reads(),before+1);
  assert.equal(calls.length,2);
  assert.equal(s.current("a").spent,8);
});

test("When the alarm wins the receipt race a late duplicate preserves the one warm snapshot",async t=>{
  const {s,calls,draft,paths,options,ai}=await fixture(t,true);
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const tasks=[];
  s.deferReceipt=task=>tasks.push(task);
  let release;
  const gate=new Promise(done=>{release=done});
  options.onReceipt=()=>gate;
  const reads=()=>paths.filter(p=>p.startsWith("guardrails/policies/assignments/")).length;
  const before=reads();
  await draft({},()=>{});
  options.onReceipt=undefined;
  t.mock.timers.tick(8100);
  await ai.drain();
  assert.equal(s.current("a").spent,4);
  assert.equal(s.current("a").pending,0);
  t.mock.timers.tick(1800);
  release();
  await Promise.all(tasks);
  assert.equal(reads(),before+2);
  assert.equal(calls.length,1);
  s.deferReceipt=undefined;
  await draft({text:"Fresh turn"},()=>{});
  assert.equal(reads(),before+2);
  assert.equal(calls.length,2);
  assert.equal(s.current("a").spent,8);
});

test("Native Auto budgets complete recent pairs before dropping them under the pass ceiling",async t=>{
  const {calls,draft,s}=await fixture(t,true);
  // A long but valid history fits the lower tariff with 2048 output tokens.
  // The cost of the highest permitted endpoint would otherwise cut it.
  s.run("UPDATE grants SET spent=170000 WHERE owner='a'");
  const history=Array.from({length:24},(_,i)=>({question:"Q"+i+"x".repeat(160),answer:"A"+i}));
  const result=await draft({history},()=>{});
  assert.equal(result.historyTruncated,undefined);
  assert.equal(calls.length,1);
  const {body}=calls[0];
  assert.equal(body.messages.length,2+2*history.length);
  assert.equal(body.model,smartAuto);
  assert.equal(body.max_tokens,2048);
  assert.equal(body.plugins,undefined);
  assert.equal(body.provider.only,undefined);
});

test("plan files go to one user turn with text-only history, verified pricing and no app routing preferences",async t=>{
  const {calls,draft}=await fixture(t,true,true);
  const jpeg="data:image/jpeg;base64,"+Buffer.from("ffd8ffc0000b080010001001011100ffda0008010100003f00c0ffd9","hex").toString("base64");
  for(const attachments of [{},null,{images:["https://example.org/x"]},{documents:["\0"]},{url:"x"},{documents:["đ".repeat(5000)]},{images:[jpeg.repeat(2)]}]){
    await assert.rejects(draft({attachments},()=>{}));
  }
  assert.equal(calls.length,0);
  const attachments={documents:["book.txt\nTest-867"],images:[jpeg]};
  const textOnly=await fixture(t,true);
  await assert.rejects(textOnly.draft({attachments},()=>{}),/model_unavailable/);
  assert.equal(textOnly.calls.length,0);
  await draft({attachments,history:[{question:"old",answer:"ok"}]},()=>{});
  assert.equal(calls.length,1);
  const {body}=calls[0];
  assert.equal(body.model,smartAuto);
  assert.equal(body.provider.max_price.image,0);
  assert.ok(body.plugins[0].excluded_models.includes(rules[1].pin));
  assert.ok(!body.plugins[0].excluded_models.includes(rules[0].pin));
  assert.equal(body.provider.data_collection,"deny");
  assert.equal(body.provider.only,undefined);
  assert.equal(body.messages.length,4);
  assert.equal(body.messages[1].content,"old");
  const parts=body.messages[3].content;
  assert.deepEqual(JSON.parse(parts[0].text),{request:"Current",files:attachments.documents});
  assert.deepEqual(parts[1],{type:"image_url",image_url:{url:jpeg}});
});
