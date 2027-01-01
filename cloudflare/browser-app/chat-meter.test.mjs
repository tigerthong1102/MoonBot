import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {capture,windows,estimate,ledger} from "./chat-meter.mjs";
import {answer,remaining} from "./providers.mjs";
function mock(){
  const db=new DatabaseSync(":memory:");
  return (q,...args)=>db.prepare(q).all(...args);
}
const model="gpt-6.3-astra";
const result={status:"completed",usage:{input_tokens:1000,input_tokens_details:{cached_tokens:500},output_tokens:200,output_tokens_details:{reasoning_tokens:100}},output:[]};
test("standard, dated, cached and long inputs with web search, excluding page opens",()=>{
  assert.equal(estimate(model,result),.0122);
  assert.equal(estimate(model+"-2026-12-01",result),.0122);
  const response={...result,output:["search","open_page","find"].map(type=>({type:"web_search_call",action:{type},status:"completed"}))};
  assert.ok(Math.abs(estimate(model,response)-.0222)<1e-9);
  assert.equal(estimate("gpt-6-luna",result),.000155);
  assert.equal(estimate(model,{usage:{input_tokens:272000,output_tokens:50}}),2.178);
  assert.equal(estimate(model,{usage:{input_tokens:300000,output_tokens:50}}),4.803);
  assert.equal(estimate("gpt-5.4-mini",result),.0013125);
});
test("missing prices, custom tiers and unknown search calls do not imply free usage",()=>{
  for(const o of [{service_tier:"priority"},{model:"unknown"},{usage:{}},{usage:{input_tokens:-1,output_tokens:2}},
      {usage:{...result.usage,input_tokens_details:{cached_tokens:1001}}},{output:[{type:"web_search_call",status:"completed"}]}])
    assert.equal(estimate(model,{...result,...o}),null);
  assert.equal(capture("openrouter","x",{usage:{cost:0}},new Headers()).delta.priced,1);
  assert.equal(capture("openrouter","x",{usage:{cost:0.01}},new Headers()).delta.nanos,1e7);
  assert.equal(capture("grok","x",{usage:{cost_in_usd_ticks:37756000}},new Headers()).delta.nanos,3775600);
  assert.equal(capture("grok","x",{usage:{cost:0.01}},new Headers()).delta.priced,0);
});
test("quota observations include zero and timestamps but no account data",()=>{
  const at=Date.now();
  const h=new Headers({"x-ratelimit-limit-requests":"100","x-ratelimit-remaining-requests":"0","x-ratelimit-reset-requests":"1m4s10ms","x-account":"private"});
  assert.deepEqual(windows("openai",h,at),[{unit:"requests",left:0,cap:100,until:at+64010}]);
  h.set("x-ratelimit-remaining-requests","101");
  assert.deepEqual(windows("openai",h,at),[]);
  const ah=new Headers({"anthropic-ratelimit-input-tokens-limit":"500","anthropic-ratelimit-input-tokens-remaining":"250","anthropic-ratelimit-input-tokens-reset":new Date(at+60000).toISOString()});
  assert.deepEqual(windows("anthropic",ah,at),[{unit:"input-tokens",left:250,cap:500,until:at+60000}]);
});
test("per-key aggregates isolate keys, survive model changes and never return the server scope",()=>{
  const sql=mock();
  const first=ledger(sql,"private-scope");
  for (const m of [model,model,"gpt-6-luna"])ledger(sql,"private-scope",capture("openai",m,result,new Headers()));
  const total=ledger(sql,"private-scope");
  assert.equal(first.id,total.id);
  assert.equal(total.all.calls,3);assert.equal(total.all.reasoning,300);assert.equal(total.all.cached,1500);
  assert.equal(total.models.find(m=>m.model===model).calls,2);
  assert.doesNotMatch(JSON.stringify(total),/private-scope/);
  assert.equal(ledger(sql,"other").all.calls,0);
  sql("UPDATE chat_meter SET touched=1");
  assert.notEqual(ledger(sql,"private-scope").id,first.id);
});
test("a receipt failure cannot lose or repeat the billable reply",async t=>{
  let attempts=0,receipts=0;
  t.mock.method(globalThis,"fetch",async()=>{attempts++;return Response.json({...result,output:[{type:"message",content:[{type:"output_text",text:"OK"}]}]});});
  assert.equal(await answer({id:"openai",key:"test",model},"",[],undefined,undefined,false,()=>{receipts++;throw Error("write failed");}),"OK");
  assert.equal(receipts,1);assert.equal(attempts,1);
});
test("international Kimi returns only the available dollars and fails closed on error",async t=>{
  const c={id:"kimi",key:"test"};
  const f=t.mock.method(globalThis,"fetch",async(url,init)=>{
    assert.equal(url,"https://api.moonshot.ai/v1/users/me/balance");assert.equal(init.redirect,"manual");
    return Response.json({data:{available_balance:8.25,cash_balance:7,voucher_balance:1.25,private:"no"}});
  });
  assert.deepEqual(await remaining(c),[{kind:"credit",currency:"USD",value:8.25}]);
  for(const data of [{},{available_balance:""},{cash_balance:2}]){
    f.mock.mockImplementation(async()=>Response.json({data}));
    assert.deepEqual(await remaining(c),[]);
  }
});

test("an immediate token reset expires independently from a still-active request window",()=>{
  const headers=new Headers({
    "x-ratelimit-limit-tokens":"10000000","x-ratelimit-remaining-tokens":"9999993","x-ratelimit-reset-tokens":"0s",
    "x-ratelimit-limit-requests":"10000","x-ratelimit-remaining-requests":"9999","x-ratelimit-reset-requests":"6ms",
  });
  const at=1700000000000;
  assert.deepEqual(windows("openai",headers,at),[{unit:"requests",left:9999,cap:10000,until:at+6}]);
  headers.delete("x-ratelimit-reset-tokens");
  assert.equal(windows("openai",headers,at).find(x=>x.unit==="tokens").until,null);
});
