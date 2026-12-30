import test from "node:test";
import assert from "node:assert/strict";
import {answer,availableCatalog,chatModels,checkConnection,firstChatEffort,provider} from "./providers.mjs";
import {webInstance} from "./desktop.mjs";
import {openRouterTokenRates,grokTokenRates,isStandardOpenRouterQuoteRoute} from "../../shared/openrouter-catalog-price.ts";

test("key-scoped chat catalog has no 170-model truncation; prices don't grant access or reasoning",async t=>{
  const rows=Array.from({length:260},(_,i)=>({id:"new-vendor/demo-"+i,created:1000+i,
    architecture:{input_modalities:["text","image"],output_modalities:["text"]},pricing:{prompt:"0.0000001",completion:"0.0000005"},supported_parameters:["reasoning"]}));
  rows.push({id:"other/embed",architecture:{input_modalities:["text"],output_modalities:["embeddings"]}});
  let calls=0;t.mock.method(globalThis,"fetch",async (u,init)=>{assert.equal(new URL(u).pathname,"/api/v1/models/user");assert.equal(init.method,"GET");calls++;return Response.json({data:rows});});
  const c=await availableCatalog({id:"openrouter",key:"sk-or-private-picker-test",model:"new-vendor/demo-1"},true);
  assert.equal(calls,1);assert.equal(c.ids.length,260);assert.equal(c.ids[0],"new-vendor/demo-259");
  const browser=webInstance(provider("openrouter"),"new-vendor/demo-1",c.ids,true,c.supported,c.images,c.prices);
  assert.equal(browser.models.default,"new-vendor/demo-1"); const row=browser.models.options.at(-1);
  assert.deepEqual(row.effortLevels,[]);assert.ok(Math.abs(row.tokenRates.inputUsdPerMillion-.1)<1e-12); // converted from USD per token
  assert.equal(row.tokenRates.outputUsdPerMillion,.5);assert.equal(row.tokenRates.estimated,true);assert.ok(row.tokenRates.expiresAt>Date.now());
});

test("native price applicability requires an authenticated, verified exact API catalog member", () => {
  const choice=provider("openrouter"), id="vendor/model", rates=new Map([[id,{inputUsdPerMillion:0.5,outputUsdPerMillion:1,expiresAt:Date.now()+60000}],["vendor/unlisted",{inputUsdPerMillion:1,outputUsdPerMillion:2,expiresAt:Date.now()+60000}]]), m=new Map();
  const row=(connected,state,model=id)=>webInstance(choice,model,[model],connected,m,m,rates,state).models.options[0];
  assert.equal(row(true,{verified:true,ids:[id]}).priceApplicable,true);
  assert.equal(row(false,{verified:true,ids:[id]}).priceApplicable,undefined);
  assert.equal(row(true,{verified:false,ids:[id]}).priceApplicable,undefined);
  assert.equal(row(true,undefined).priceApplicable,undefined);
  assert.equal(row(true,{verified:true,ids:[id]},"vendor/unlisted").priceApplicable,undefined);
});

test("OpenRouter native applicability excludes forced, custom, local and noncanonical routes", () => {
  const url="https://openrouter.ai/api/v1";
  assert.equal(isStandardOpenRouterQuoteRoute({url}),true);
  assert.equal(isStandardOpenRouterQuoteRoute({url:url+"/"}),true);
  for(const extra of [{local:true},{provider:"forced"},{customHeaders:{}},{managedModels:["vendor/demo"]}]) assert.equal(isStandardOpenRouterQuoteRoute({url,...extra}),false);
  for(const bad of ["https://openrouter.ai/other","https://openrouter.ai/api/v1?q=x","https://openrouter.ai/api/v1#fragment","https://user@openrouter.ai/api/v1","https://evil.invalid/api/v1","not a URL"]) assert.equal(isStandardOpenRouterQuoteRoute({url:bad}),false);
});

test("bounded Anthropic pagination uses vendor origin and reveals late eligible models, not external instructions",async t=>{
  const paths=[];t.mock.method(globalThis,"fetch",async(u,init)=>{
    u=new URL(u);paths.push(u);assert.equal(u.origin,"https://api.anthropic.com");assert.equal(init.method,"GET");
    return Response.json(paths.length===1?{data:[{id:"claude-sonnet-5-6"}],last_id:"batch-one",has_more:true,next:"https://unrelated.invalid/private"}:
      {data:[{id:"claude-fable-5-2"},{id:"unrelated-embedding-1"}],has_more:false});
  });
  const c=await availableCatalog({id:"anthropic",key:"sk-ant-picker-fixture",model:"claude-sonnet-5-6"},true);
  assert.equal(paths.length,2);assert.equal(paths[1].searchParams.get("after_id"),"batch-one");
  assert.deepEqual(new Set(c.ids),new Set(["claude-sonnet-5-6","claude-fable-5-2"]));
});

test("the official Grok key catalog exposes aliases only when admitted by text modalities and prices exact token units",async t=>{
  t.mock.method(globalThis,"fetch",async(u,init)=>{
    assert.equal(new URL(u).pathname,"/v1/language-models");assert.equal(init.method,"GET");
    return Response.json({models:[{id:"grok-420-reasoning",aliases:["grok-4.3","https://other.invalid/private"],prompt_text_token_price:12500,completion_text_token_price:25000,
        input_modalities:["text","image"],output_modalities:["text"],long_context_threshold:200000},
      {id:"grok-image-preview",input_modalities:["text"],output_modalities:["image"]}]});
  });const c=await availableCatalog({id:"grok",key:"xai-picker-fixture",model:"grok-4.3"},true);
  assert.deepEqual(new Set(c.ids),new Set(["grok-420-reasoning","grok-4.3"]));assert.equal(c.prices.get("grok-4.3").inputUsdPerMillion,1.25);assert.equal(c.prices.get("grok-420-reasoning").maxContextExclusive,200000);
});

test("zero only on verified zero; invalid, negative, incomplete, variable and nonfinite pricing remains unquoted",()=>{
  for (const v of ["","1e-999",-1,"-1"," NaN","01",Infinity,null,NaN,true]) assert.equal(openRouterTokenRates({prompt:v,completion:"0"}),undefined);
  assert.equal(openRouterTokenRates({prompt:"0"}),undefined);assert.deepEqual(openRouterTokenRates({prompt:"0",completion:0}),{inputUsdPerMillion:0,outputUsdPerMillion:0,estimated:true});
  assert.equal(grokTokenRates({prompt_text_token_price:false,completion_text_token_price:0}),undefined);
  assert.deepEqual(chatModels(provider("openrouter"),{data:[{id:"unknown/new-image",architecture:{input_modalities:["text"],output_modalities:["image"]}}]}),[]);
});

test("first Ken is Medium only on a confirmed route, never reinterprets an existing owner preference",async t=>{
  const {firstChatEffort}=await import("./providers.mjs");
  const {sqlite}=await import("./sqlite.mjs");
  const s={instanceId:"openai",model:"gpt-6.3-astra"};
  assert.equal(await firstChatEffort({id:"openai",model:s.model,key:"local-test"}),"medium");
  assert.equal(await firstChatEffort({id:"openrouter",model:"vendor/unknown",key:"local-test"}),undefined);
  const db=sqlite();t.after(()=>db.close());
  const get=async(w)=>(await (await w.handle(new URL("https://app.startupbot.ai/api/bots"),"GET",{})).json()).bots[0].modelSelection;
  assert.deepEqual(await get(db.start("fresh",()=>{},{...s,firstUseEffort:"medium"},[s.model])),{...s,effort:"medium"});
  const old=sqlite();t.after(()=>old.close());await get(old.start("old",()=>{},s,[s.model]));
  assert.deepEqual(await get(old.start("old",()=>{},{...s,firstUseEffort:"medium"},[s.model])),s);
});

test("fresh revoked, empty and unverifiable catalogs erase positive metadata and retain only a disabled saved choice",async t=>{
  const key="sk-or-review3-cache";
  const info={id:"openrouter",key,model:"vendor/demo"};
  const row={id:info.model,architecture:{input_modalities:["text"],output_modalities:["text"]},pricing:{prompt:"0.00001",completion:"0.00003"}};
  let reply=()=>Response.json({data:[row]});
  t.mock.method(globalThis,"fetch",async()=>reply());
  assert.equal((await availableCatalog(info,true)).prices.size,1);
  for(const response of [()=>new Response(null,{status:403}),()=>new Response(null,{status:401}),()=>Response.json({data:[]}),()=>new Response(null,{status:503})]) {
    reply=response;
    const gone=await availableCatalog(info,true);
    assert.deepEqual(gone.ids,[]);
    assert.equal(gone.verified,false);
    const cached=await availableCatalog(info);
    assert.equal(cached.prices.size,0);
    assert.deepEqual(cached.ids,[]);
    const instance=webInstance(provider(info.id),info.model,gone.ids,true,gone.supported,gone.images,gone.prices,gone);
    assert.equal(instance.snapshot.unverified,true);
    assert.equal(instance.models.default,"");
    assert.deepEqual(instance.models.options,[]);
    assert.deepEqual(instance.models.otherModels,[{id:info.model,label:info.model}]);
    reply=()=>Response.json({data:[row]});
    assert.equal((await availableCatalog(info,true)).verified,true);
  }
});
test("an older in-flight success cannot resurrect the revoked catalog",async t=>{
  const info={id:"openrouter",key:"sk-or-review3-race",model:"vendor/demo"};
  let done,ready;
  const started=new Promise(resolve=>{ready=resolve});
  const pending=new Promise(resolve=>{done=resolve});
  let count=0;
  t.mock.method(globalThis,"fetch",async()=>{if(++count===1){ready();return pending;}return new Response(null,{status:403});});
  const older=availableCatalog(info,true);await started;
  const denied=await availableCatalog(info,true);
  done(Response.json({data:[{id:info.model,architecture:{input_modalities:["text"],output_modalities:["text"]},pricing:{prompt:"0.1",completion:"0.2"}}]}));
  assert.deepEqual((await older).ids,[]);
  assert.equal(denied.verified,false);
  assert.equal((await availableCatalog(info)).verified,false);
});
test("release timestamps cannot be strings, booleans, fractions, milliseconds or future defaults",()=>{
  const p=provider("openai"), now=Math.floor(Date.now()/1000);
  const rows=[{id:"gpt-6.3-astra",created:now-3},{id:"gpt-6.2-sol",created:now-1},
    {id:"gpt-5.4",created:now*1000},{id:"gpt-5.5",created:now+100},
    {id:"gpt-5.6",created:true},{id:"gpt-5.1",created:"1000000000"},{id:"gpt-5.2",created:now-0.5},{id:"gpt-5.4-nano",created:now-1,created_at:new Date((now-2)*1000).toISOString()}];
  assert.equal(chatModels(p,{data:rows}).length,rows.length);
  assert.deepEqual(chatModels(p,{data:rows},true),["gpt-6.2-sol","gpt-6.3-astra"]);
  assert.deepEqual(chatModels(p,{data:rows.slice(2)},true),[]);
  const ties=[{id:"gpt-6.2-sol",created:100},{id:"gpt-6.3-astra",created:100}];
  assert.equal(chatModels(p,{data:ties},true)[0],"gpt-6.3-astra");
  assert.deepEqual(chatModels(p,{data:ties},true),chatModels(p,{data:ties.reverse()},true));
});
test("OpenRouter metadata is an estimate, never free due to underflow or a request fee",()=>{
  assert.equal(openRouterTokenRates({prompt:"1e-999",completion:"0"}),undefined);
  assert.equal(openRouterTokenRates({prompt:"0",completion:"0",request:"0.0001"}),undefined);
  assert.equal(openRouterTokenRates({prompt:"0e-999",completion:"0",request:"0"}).estimated,true);
});

test("transport-specific eligibility and official gateway sentinel/decimal bounds",()=>{
  const p=provider("openai"),data=["gpt-5.6-terra","gpt-5.6-luna","gpt-audio-1.5","gpt-5-codex","o3-pro"].map(id=>({id}));
  const rows=chatModels(p,{data});
  assert.deepEqual(new Set(rows),new Set(["gpt-5.6-terra","gpt-5.6-luna"]));
  assert.equal(openRouterTokenRates({prompt:-1,completion:-1}),undefined);
  const gateway={id:"openrouter/auto",created:1000,architecture:{input_modalities:["text"],output_modalities:["text"]},pricing:{prompt:"-1",completion:"-1"}};
  assert.deepEqual(chatModels(provider("openrouter"),{data:[gateway]}),["openrouter/auto"]);
  assert.deepEqual(chatModels(provider("openrouter"),{data:[gateway]},true),[]);
  assert.equal(openRouterTokenRates({prompt:"0",completion:"0.001",request:"0.001"}),undefined);
  assert.equal(openRouterTokenRates({prompt:"0",completion:0}).inputUsdPerMillion,0);
  assert.ok(openRouterTokenRates({prompt:"1e-99",completion:"0"}).inputUsdPerMillion>0);
  assert.equal(grokTokenRates({prompt_text_token_price:1e-308,completion_text_token_price:1}),undefined);
  assert.equal(grokTokenRates({prompt_text_token_price:-0,completion_text_token_price:1}),undefined);
});

test("OpenRouter batch-only candidates never rank or dispatch even when saved",async t=>{
  const row=(id,created)=>({id,created,architecture:{input_modalities:["text"],output_modalities:["text"]}});
  const rows=[row("vendor/chat",1),row("vendor/job:batch",200),row("openai/gpt-6.3-astra:BATCH",300)];
  const p=provider("openrouter");
  assert.deepEqual(chatModels(p,{data:rows}),["vendor/chat"]);
  assert.deepEqual(chatModels(p,{data:rows},true),["vendor/chat"]);
  let posts=0;
  t.mock.method(globalThis,"fetch",async(_u,init)=>{
    if(init.method==="POST")posts++;
    return Response.json({data:rows});
  });
  const info={id:"openrouter",key:"sk-or-batch-guard-fixture",model:"vendor/job:batch"};
  const c=await availableCatalog(info,true);
  assert.equal(c.defaultModel,"vendor/chat");
  for(const model of ["vendor/job:batch","openai/gpt-6.3-astra:BATCH"]) {
    assert.equal(await answer({...info,model},"",[{role:"user",text:"synthetic"}]),null);
  }
  assert.equal(posts,0);
});

test("Grok collapses duplicate own aliases but retains cross-row conflicts",async t=>{
  const row=(id,aliases,price)=>({id,aliases,input_modalities:["text"],output_modalities:["text"],prompt_text_token_price:price,completion_text_token_price:price*2});
  t.mock.method(globalThis,"fetch",async()=>Response.json({models:[
    row("grok-first",["grok-first","grok-friendly","grok-friendly","grok-conflict"],12500),
    row("grok-second",["grok-second","grok-conflict"],25000)
  ]}));
  const c=await availableCatalog({id:"grok",model:"grok-first",key:"xai-duplicate-alias-fixture"},true);
  assert.deepEqual(new Set(c.ids),new Set(["grok-first","grok-friendly","grok-second"]));
  assert.equal(c.prices.get("grok-first").inputUsdPerMillion,1.25);
  assert.equal(c.prices.get("grok-friendly").inputUsdPerMillion,1.25);
  assert.equal(c.prices.has("grok-conflict"),false);
  assert.equal(c.supported.has("grok-conflict"),false);
  assert.equal(c.images.has("grok-conflict"),false);
  const accepted=await checkConnection({provider:"grok",model:"grok-first",key:"xai-duplicate-alias-fixture",autoModel:false});
  assert.equal(accepted.model,"grok-first");
  const rejected=await checkConnection({provider:"grok",model:"grok-conflict",key:"xai-duplicate-alias-fixture",autoModel:false});
  assert.ok(rejected.error || rejected.suggest);
  assert.notEqual(rejected.model,"grok-conflict");
});

test("firstChatEffort does not block an ordinary read on a held catalog lookup",async t=>{
  let release,start;
  const held=new Promise(resolve=>{release=resolve;});
  const started=new Promise(resolve=>{start=resolve;});
  t.mock.method(globalThis,"fetch",async()=>{start();return held;});
  const info={id:"openai",model:"gpt-6.3-astra",key:"sk-held-effort-fixture"};
  const reading=availableCatalog(info,true);
  await started;
  let timer;
  try {
    const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve("timeout"),1000);});
    assert.equal(await Promise.race([firstChatEffort(info),timeout]),undefined);
  } finally {
    clearTimeout(timer);
    release(Response.json({data:[{id:info.model}]}));
    await reading;
  }
});
