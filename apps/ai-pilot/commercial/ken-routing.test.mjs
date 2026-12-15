import assert from "node:assert/strict";
import test from "node:test";
import { kenCapabilities, kenOutput, kenRecommendation } from "./ken-routing.mjs";
import { setup } from "./ken-fixture.mjs";

test("pick an affordable route from the supplied catalog, leaving explicit choices alone", () => {
  const basic = {id:"a/write", limit:100, ...kenCapabilities({})};
  const complex = {id:"b/plan", limit:900, ...kenCapabilities({supported_parameters:["reasoning"]})};
  const aliases = ["openrouter/auto", "~a/latest", "c/test:batch", "d/route:free"].map(id => ({...complex,id,limit:5}));
  const choices = [...aliases,complex,basic];
  assert.equal(kenRecommendation(choices,{budget:1000}),complex.id);
  assert.equal(kenRecommendation(choices,{budget:1000,decision:false}),basic.id);
  assert.equal(kenRecommendation(choices,{budget:120}),basic.id);
  assert.equal(kenRecommendation(choices,{budget:99}),undefined);
  assert.equal(kenRecommendation(choices,{budget:1000,selected:basic.id}),basic.id);
  assert.equal(kenRecommendation(choices,{budget:1000,selected:"absent"}),undefined);
  assert.equal(kenRecommendation(choices,{budget:120,selected:complex.id}),undefined);
  assert.equal(kenRecommendation(choices,{budget:1000,history:[{ken:true,model:complex.id,incomplete:true}]}),basic.id);
  assert.equal(kenRecommendation(choices,{budget:1000,history:[{ken:true,model:complex.id,status:"rejected"}]}),basic.id);
  assert.equal(kenRecommendation(choices,{budget:1000,history:[{ken:true,model:complex.id,status:"accepted"},
    {ken:true,model:complex.id,incomplete:true}]}),complex.id);
  assert.equal(kenRecommendation(aliases,{budget:1000}),undefined);
});

test("a recommendation does not authorize billing or remove costly manual options",async t=>{
  const {body,post,s,calls}=await setup(t);
  const [first,second]=s.catalog.read().plans[0].models;
  s.modelRates=()=>[{id:first,prompt:0.1,completion:0.5},{id:second,prompt:8,completion:40}];
  s.kenCapabilities=id=>kenCapabilities({supported_parameters:id===second?["reasoning"]:[]});
  const {ken}=await (await post({action:"read",id:body.id})).json();
  assert.deepEqual(ken.recommended,{decision:second,draft:first});
  assert.deepEqual(ken.models,[first,second]);
  assert.equal(calls.length,0);
  assert.notEqual((await post({...body,model:"auto"})).status,200);
  assert.equal(calls.length,0);
  assert.equal((await post({...body,model:second,limit:ken.modelLimits[second]})).status,200);
  assert.equal(calls[0].body.model,second);
});

for (const [goal,reply,blocked] of [
  ["Mời dùng thử sản phẩm.", "Mời anh chị dùng thử miễn phí!", true],
  ["Mời dùng thử sản phẩm.", "Em là Ken, CEO của xưởng.", true],
  ["Invite a potential customer.", "Try our free trial today.", true],
  ["Invite a potential customer.", "I'm Ken, the CEO of this company.", true],
  ["Mời dùng thử miễn phí.", "Mời bạn dùng thử miễn phí.", false],
  ["Mời dùng thử sản phẩm.", "Bạn có muốn dùng thử không?", false],
]) test("review unsupported terms and identities in copy: "+reply, async t=>{
  const {body,post,options,calls,s}=await setup(t,goal,"vi");
  options.reply=reply;
  const view=await (await post(body)).json();
  const draft=view.tasks[0];
  assert.equal(!!draft.incomplete,blocked);
  assert.equal(draft.output===reply,!blocked);
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
});

test("reasoning has space for an answer only when the catalog confirms output capacity", () => {
  const caps = max_completion_tokens => kenCapabilities({supported_parameters:["reasoning"],top_provider:{max_completion_tokens}});
  assert.equal(kenOutput(caps(32000)),3072);
  assert.equal(kenOutput(caps(1700)),1700);
  assert.equal(kenOutput(caps(undefined)),768);
  assert.equal(kenOutput(),768);
  assert.equal(kenRecommendation([{id:"vendor/short",limit:10,...caps(256)}],{budget:400}),undefined);
});

test("difficult decisions prefer reasoning capacity and recent peers before price", () => {
  const now=Date.UTC(2026,1,12);
  const offer=(id,limit,days)=>({id,limit,...kenCapabilities({
    created:now/1000-86400*days,supported_parameters:["reasoning"],top_provider:{max_completion_tokens:8192},
  })});
  const list=[offer("v/next-mini",10,0),offer("v/old-pro",50,9),offer("v/new-pro",800,1),offer("v/future-pro",50,-2)];
  assert.equal(kenRecommendation(list,{budget:1000,now}),"v/new-pro");
  assert.equal(kenRecommendation(list,{budget:60,now}),"v/old-pro");
  assert.equal(kenRecommendation(list,{budget:1000,now,selected:"v/next-mini"}),"v/next-mini");
});
