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

test("price breaks close ties, without turning formatting features into decision quality", () => {
  const now = Date.UTC(2026, 11, 15);
  const offer = (id, days, limit) => ({ id, limit, maxOutput: 8192, reasoning: true, created: now / 1000 - days * 86400 });
  const list = [
    {...offer("other/future-mini", 0, 1), concise: true, structured: true, tools: true},
    offer("a/new-astra", 1, 750), offer("b/fable-next", 7, 450), offer("c/older-pro", 13, 20),
  ];
  for (const rows of [list, [...list].reverse()]) {
    assert.equal(kenRecommendation(rows, {budget: 800, now}), "b/fable-next");
    assert.equal(kenRecommendation(rows, {budget: 800, now, history: [
      {ken: true, model: "b/fable-next", incomplete: true},
    ]}), "a/new-astra");
    assert.equal(kenRecommendation(rows, {budget: 800, now, selected: list[0].id}), list[0].id);
  }
});

test("fit a high-capacity planner in the existing approval without billing for a recommendation", async t => {
  const {body,post,s,calls}=await setup(t);
  const [first,second]=s.catalog.read().plans[0].models;
  s.modelRates=()=>[{id:first,prompt:0.1,completion:0.5},{id:second,prompt:8,completion:40}];
  s.kenCapabilities=id=>kenCapabilities({supported_parameters:id===second?["reasoning"]:[],top_provider:{max_completion_tokens:8192}});
  const {ken}=await (await post({action:"read",id:body.id})).json();
  assert.equal(ken.recommended.decision,second);
  assert.equal(ken.modelLimits[second],200000);
  assert.equal(calls.length,0);
});

test("compare verified catalog dimensions before names, recency or cost, preserving manual choices", () => {
  const offer = (id,limit,intelligence_index,finance_and_accounting_index,outputs=["text"]) => ({
    id,limit,...kenCapabilities({
      architecture:{output_modalities:outputs},supported_parameters:["reasoning"],
      top_provider:{max_completion_tokens:8192},
      benchmarks:{artificial_analysis:{intelligence_index,finance_and_accounting_index,unknown:"ignore"}},
    }),
  });
  const list = [
    offer("a/expensive",800,65,70),offer("b/peer",300,64,59),offer("c/pro",2,42,81),
    offer("d/image",1,99,99,["text","image"]),offer("e/discount-contributor",1,100,100),
    offer("f/unmeasured",1,"98",-10),offer("g/unknown",3,101,null),
  ];
  for (const rows of [list,[...list].reverse()]) {
    assert.equal(kenRecommendation(rows,{budget:900}),"b/peer");
    assert.equal(kenRecommendation(rows,{budget:900,dimension:"finance_and_accounting"}),"c/pro");
    assert.equal(kenRecommendation(rows,{budget:900,dimension:"engineering"}),"b/peer");
    assert.equal(kenRecommendation(rows,{budget:900,selected:"d/image"}),"d/image");
    assert.equal(kenRecommendation(rows,{budget:900,history:[{ken:true,model:"b/peer",incomplete:true}]}),"a/expensive");
  }
  const agent = kenCapabilities({ benchmarks:{artificial_analysis:{coding_agent_index:75,coding_index:null}} });
  assert.deepEqual(agent.scores,{coding_agent:75});
  assert.equal(kenRecommendation([...list,{...agent,id:"new/agent",limit:750,maxOutput:4096}],
    {budget:900,dimension:"coding_agent"}),"new/agent");
  assert.deepEqual(list[5].scores,{});
  assert.deepEqual(list[6].scores,{});
});
