import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { consumption } from "./consumption.mjs";
import { inferenceFixture, routeFixture } from "./inference-fixture.mjs";
import { chooseTeamModel, kenTurn, teamOptions } from "./ken-team.mjs";

const roles = [
  {name:"Capacity",task:"Find the bottleneck",level:"analysis"},
  {name:"Editorial",task:"Draft an internal handoff",level:"draft"},
];
const start = {operation:"step",step:0,text:"Reconcile the capacity plan. Do not contact anyone."};
const proposal = (team=roles) => JSON.stringify({focus:"Optimize output",team});
async function setup(t, { scores, reasoning, endpointReasoning } = {}) {
  const {s,ai,options,calls} = inferenceFixture(undefined,undefined,true);
  t.after(()=>s.db.close());
  const rows = ["vendor/large","vendor/basic"].map((id,i)=>({
    id,canonical_slug:id,context_length:32000,top_provider:{max_completion_tokens:4096},
    architecture:{input_modalities:["text"],output_modalities:["text"]},
    supported_parameters:i?["max_tokens"]:["max_tokens","reasoning"],
    pricing:{prompt:"0.0000001",completion:i?"0.0000002":"0.0000004"},
  }));
  if (reasoning) rows[0].reasoning = reasoning;
  if (scores) rows[0].benchmarks = {artificial_analysis:scores};

  options.rows=rows;
  options.endpointFor=id=>{
    const endpoint=routeFixture(id);
    endpoint.endpoints[0].pricing=rows.find(row=>row.id===id).pricing;
    endpoint.endpoints[0].max_completion_tokens=4096;
    if (endpointReasoning) endpoint.endpoints[0].supported_parameters.push("reasoning");

    return endpoint;
  };
  const models=await ai.refreshRoutes();
  s.availableModels=()=>models;
  const c=consumption(s,ai,["a","b"]);
  const scope={account:"a",period:c.usage("a").period,kind:"kenTeam",budget:200000,task:randomUUID()};
  const run=(body,reply="OK")=>{
    options.reply=reply;
    return c.work("a",{...scope,...body},async()=>{});
  };
  return {s,run,options,calls};
}

test("Ken delegates work, routes each assignment and audits the handoffs before deciding",async t=>{
  const {run,calls,s}=await setup(t);
  let response=await run(start,proposal());
  assert.equal(response.total,5);
  assert.match(response.reply,/Capacity/);
  const next=()=>({operation:"step",step:response.steps,continuation:response.continuation});
  const replay=next();
  for(const [index,role] of ["specialist","specialist","audit","coordinator"].entries()){
    response=await run(next(),"result-"+index);
    assert.equal(response.role,role);
    assert.equal(response.model,index===1?"vendor/basic":"vendor/large");
    assert.equal(response.department,roles[index]?.name);
    assert.equal(response.done,index===3);
    assert.equal(response.cost,4*(index+2));
    assert.equal(response.pending,0);
  }
  assert.equal(response.continuation,undefined);
  assert.equal(calls[0].body.model,"vendor/large");
  assert.equal(calls[0].body.max_tokens,3072);
  assert.match(calls[0].body.messages[0].content,/read-only export or owner-approved connection/);
  assert.match(calls.at(-1).body.messages.at(-1).content,/result-2/);
  const final = calls.at(-1).body.messages;
  assert.match(calls[1].body.messages[0].content, /only verified brief facts/);
  assert.match(calls.at(-2).body.messages[0].content, /unsupported by the original brief/);
  assert.match(final[0].content,/Team formation is complete/);
  assert.match(calls[0].body.messages[0].content, /Defer ranking until verification/);
  assert.match(final[0].content, /Never blame a teammate or invent disagreement/);
  assert.match(final[0].content, /Own any change to your initial focus/);
  assert.match(calls[1].body.messages[0].content, /ledger total is not proof of settlement/);
  const audit = calls.at(-2).body.messages[0].content;
  assert.match(audit, /data exposure, permissions, local law, customer harm, cash and delivery/);
  assert.match(audit, /baseline and assumptions/);
  assert.match(final[0].content, /material dissent with evidence or hold/);
  assert.match(final[0].content, /prior commitments/);
  assert.match(final[0].content, /Include AI, delivery and rework costs once/);
  assert.match(final[0].content, /net contribution and incremental contribution against doing nothing/);
  assert.match(final[0].content, /A smaller loss is still a loss/);
  assert.match(final[0].content, /verified cash/);
  assert.deepEqual(JSON.parse(final.at(-1).content).handoffs.map(row => row.model),["vendor/large","vendor/basic","vendor/large"]);
  await assert.rejects(run(replay),/work_changed/);
  assert.equal(calls.length,5);
  assert.equal(s.active("b").spent,0);
});

test("a simple answer requires just one call and no departments",async t=>{
  const {run,calls}=await setup(t);
  const result=await run(start,proposal([]));
  assert.equal(result.done,true);
  assert.equal(result.total,1);
  assert.equal(result.continuation,undefined);
  assert.equal(calls.length,1);
});

for(const reply of ["invalid",proposal([roles[0],roles[0]]),proposal([{...roles[0],level:"free"}]),proposal(Array(5).fill(roles[0])),"truncated"]){
  test("stop with a paid receipt for incomplete team output "+reply.slice(0,55),async t=>{
    const {run,calls,options}=await setup(t);
    options.truncated=reply==="truncated";
    const result=await run(start,options.truncated?proposal():reply);
    assert.equal(result.stopped,true);
    assert.equal(result.incomplete,true);
    assert.equal(result.cost,4);
    assert.equal(result.continuation,undefined);
    assert.equal((await run({operation:"status"})).stopped,true);
    assert.equal(calls.length,1);
  });
}

test("do not substitute manual choices, overspend or run past a stop",async t=>{
  const {run,calls}=await setup(t);
  await assert.rejects(run({...start,model:"vendor/basic"}),/invalid_work/);
  await assert.rejects(run({...start,parallel:true}),/invalid_work/);
  for(const budget of [undefined, null, 0, 200001]) {
    await assert.rejects(run({...start,budget}),/invalid_work/);
  }
  await assert.rejects(run({...start,budget:2}),/model_unavailable/);
  const result=await run(start,proposal());
  const next={operation:"step",step:1,continuation:result.continuation};
  await assert.rejects(run({...next,task:randomUUID()}),/work_changed/);
  await run({operation:"stop"});
  await assert.rejects(run(next),/work_changed/);
  assert.equal(calls.length,1);
});

test("only models proposed in the current catalog can be delegated, without silent changes", async t => {
  const {run,calls,s} = await setup(t);
  const first = await run(start, proposal([{...roles[0],model:"vendor/basic",reason:"Routine formatting"}]));
  assert.match(first.reply,/vendor\/basic/);
  assert.deepEqual(JSON.parse(calls[0].body.messages.at(-1).content).options.map(row=>row.id),["vendor/large","vendor/basic"]);
  s.availableModels=()=>["vendor/large"];
  await assert.rejects(run({operation:"step",step:1,continuation:first.continuation}), /model_unavailable/);
  assert.equal(calls.length,1);
});

test("a proposed outside model stops the task before any work is sent to it", async t => {
  const {run,calls} = await setup(t);
  const result = await run(start, proposal([{...roles[0],model:"unknown/model",reason:"Proposed"}]));
  assert.equal(result.stopped,true);
  assert.equal(result.continuation,undefined);
  assert.equal(calls.length,1);
});

test("leave room for a specialist answer while retaining the strongest affordable coordinator", async t => {
  const {s} = await setup(t);
  const id = "vendor/large";
  const caps = s.kenCapabilities(id);
  s.kenCapabilities = model => model === id ? {...caps, maxOutput: 16384} : undefined;
  const turn = {body: {messages: []}, job: {level:"analysis",model:id}};
  assert.deepEqual(chooseTeamModel(s, "a", 200000, turn), {model:id,output:6144});
  s.modelRates = () => [{id, prompt:8, completion:40}];
  const input = Buffer.byteLength(JSON.stringify(turn.body)) + 1200;
  const balance = input * 8 + 2048 * 40;
  assert.deepEqual(chooseTeamModel(s, "a", balance, {body:turn.body}), {model:id,output:2048});
  assert.throws(() => chooseTeamModel(s, "a", input * 8 + 1536 * 40 - 1, turn), /model_unavailable/);
});

test("protect the review budget before assigning an expensive reasoning model to a specialist", async t => {
  const {s} = await setup(t);
  s.modelRates = () => [
    {id:"vendor/large", prompt:16, completion:40},
    {id:"vendor/basic", prompt:2, completion:10},
  ];
  const options = teamOptions(s, "a", 200000);
  assert.deepEqual(options.map(o=>o.id), ["vendor/basic"]);
  const body = {messages:[]};
  assert.equal(chooseTeamModel(s, "a", 200000, {body,role:"chief"}).model,"vendor/large");
  const job = {level:"analysis",model:"vendor/large"};
  assert.throws(()=>chooseTeamModel(s, "a", 100000, {body,job}),/model_unavailable/);
  assert.equal(chooseTeamModel(s, "a", 100000, {body,role:"coordinator"}).model,"vendor/large");
});

test("preserve line breaks in a direct answer but reject controls and multiline labels", async t => {
  const {run}=await setup(t);
  const focus = "Hello!\r\n\nThank you.";
  const answer = await run(start, JSON.stringify({focus,team:[]}));
  assert.equal(answer.reply,focus);
  assert.equal(answer.done,true);
  for (const reply of [
    JSON.stringify({focus:"Hidden\u0000",team:[]}),
    proposal([{...roles[0],name:"First\nSecond"}]),
  ]) assert.equal((await run({...start,task:randomUUID()},reply)).stopped,true);
});

test("hand over measured strengths, not arbitrary provider text, and leave the CEO at default effort", async t => {
  const scores = {intelligence_index:63, economics_index:64, finance_and_accounting_index:66,
    strategy_and_ops_index:60, coding_index:null, description:"unverified"};
  const {run,calls} = await setup(t,{scores});
  let result = await run(start,proposal([{...roles[1],model:"vendor/large",reason:"Short handoff"}]));
  const {options} = JSON.parse(calls[0].body.messages.at(-1).content);
  assert.deepEqual(options[0].scores,{intelligence:63,economics:64,finance_and_accounting:66,strategy_and_ops:60});
  assert.equal(calls[0].body.reasoning,undefined);
  for(let step=1;step<=3;step++) result=await run({operation:"step",step,continuation:result.continuation},"handoff");
  assert.equal(result.done,true);
  assert.match(calls[3].body.messages[0].content,/incremental contribution/);
});

test("specialist shortlist anticipates planning costs including separate reasoning charges", async t => {
  const {s} = await setup(t);
  s.modelRates = () => [
    {id:"vendor/large",prompt:3,completion:30},
    {id:"vendor/basic",prompt:2,completion:10},
  ];
  assert.deepEqual(teamOptions(s,"a",200000).map(row=>row.id),["vendor/basic"]);
  assert.equal(chooseTeamModel(s,"a",200000,{body:{messages:[]},role:"chief"}).model,"vendor/large");
});

test("reject an unaffordable handoff before billing when only costly reviews are available", async t => {
  const { s, run, calls } = await setup(t);
  const model = "vendor/large";
  const first = await run(start, proposal([{...roles[0], model, reason:"Analysis"}]));
  s.modelRates = () => [{id:model, prompt:8, completion:20}];
  const body = {text:"x".repeat(8669)};
  const job = {level:"analysis", model};
  assert.throws(() => chooseTeamModel(s, "a", 136416, {body, job}), /model_unavailable/);
  await assert.rejects(run({operation:"step", step:1, continuation:first.continuation}), /model_unavailable/);
  assert.equal(calls.length, 1);
  assert.equal((await run({operation:"status"})).cost, first.cost);
});

test("the most expensive valid handoffs still leave room for both reviews at the live rates", async t => {
  const { s } = await setup(t);
  const model = "vendor/large";
  const fallback = "vendor/basic";
  const body = {text:"x".repeat(8669)};
  const job = {level:"analysis", model};
  s.modelRates = () => [
    {id:model, prompt:8, completion:20},
    {id:fallback, prompt:0.5, completion:5},
  ];
  const input = Buffer.byteLength(JSON.stringify(body)) + 1200;
  const full = {text:"x".repeat(13000 - Buffer.byteLength(JSON.stringify({text:""})))};
  const review = 14200 * 0.5 + 768 * 5;
  const min = input * 8 + 1536 * 20 + 2 * review;
  assert.throws(() => chooseTeamModel(s, "a", min - 1, {body, job}), /model_unavailable/);
  for (const remaining of [min, 136416]) {
    const route = chooseTeamModel(s, "a", remaining, {body, job});
    assert.equal(route.model, model);
    assert.ok(route.output >= 1536);
    let left = remaining - (input * 8 + route.output * 20);
    for (const role of ["audit", "coordinator"]) {
      const next = chooseTeamModel(s, "a", left, {body:full, role});
      assert.deepEqual(next, {model:fallback, output:768});
      left -= review;
    }
    assert.ok(left >= 0);
  }
  s.run("UPDATE grants SET spent = ? WHERE id = ?", 200000 - (min - 1), s.active("a").id);
  assert.throws(() => chooseTeamModel(s, "a", 200000, {body, job}), /model_unavailable/);
});

test("task memory preserves original instructions, corrections in order and assigned deliverables", async t => {
  const {run,calls,s} = await setup(t);
  let result = await run({...start, saveProgress:true},proposal());
  const next = () => ({operation:"step",step:result.steps,continuation:result.continuation});
  await assert.rejects(run({...next(),text:"Replace the brief"}), /invalid_work/);
  await assert.rejects(run({...next(),correction:" "}), /invalid_work/);
  await assert.rejects(run({...next(),correction:"à".repeat(301)}), /invalid_work/);
  const first = "Capacity is now 90 units.";
  const second = "Correction. Capacity is 76. Keep the deadline.";
  result = await run({...next(),correction:first},"Use 90 units.");
  const listed = await run({operation:"recent"});
  assert.equal(listed.jobs.length, 1);
  assert.equal(listed.jobs[0].steps, 2);
  assert.equal(listed.jobs[0].preview,undefined);
  assert.equal((await run({operation:"recent",showBrief:true})).jobs[0].preview,start.text);
  assert.equal((await run({operation:"recent",kind:"team"})).jobs.length, 0);
  const restored = await run({operation:"restore"});
  assert.equal(restored.canCorrect, true);
  assert.equal(restored.continuation,result.continuation);
  assert.equal(restored.log[1].question,first);
  assert.equal(restored.log[1].department,roles[0].name);
  assert.equal(restored.log[1].total,5);
  assert.equal(Buffer.from(s.get("SELECT content FROM ai_saved_result WHERE step=1").content).includes(first),false);
  result = await run({...next(),continuation:restored.continuation,correction:second},"Use 76.");
  result = await run(next(),"Check the deadline.");
  result = await run(next(),"Keep the deadline with 76.");
  assert.equal(result.done,true);
  assert.equal(calls.length,5);
  for (const call of calls.slice(2)) {
    const content = JSON.parse(call.body.messages.at(-1).content);
    assert.equal(content.brief,start.text);
    assert.equal(content.focus,"Optimize output");
    assert.deepEqual(content.corrections,[{beforeStep:2,text:first},{beforeStep:3,text:second}]);
    assert.equal(content.handoffs[0].task,roles[0].task);
    assert.match(call.body.messages[0].content,/corrections in order/);
  }
  await run({operation:"forget"});
  await assert.rejects(run({operation:"restore"}),/work_changed/);
  assert.equal((await run({operation:"recent"})).jobs.length,0);
  await run({...start,task:randomUUID(),text:"New task"},proposal([]));
  assert.ok(!JSON.stringify(calls.at(-1).body).includes(first));
  assert.equal(s.get("SELECT count(*) n FROM ai_saved_result").n,0);
});

test("a long decision keeps the entire brief, corrections and answers without changing saved work", () => {
  const state = {
    text: "Reconcile my order. Keep the deadline.",
    corrections: [{beforeStep:3, text:"Use 76 instead of 90."}],
    focus: "f".repeat(1400),
    roles: [roles[0]],
    history: [{role:"specialist",name:"Quant",task:"t".repeat(560),model:"vendor/basic",answer:"a".repeat(9800)}],
  };
  const saved = structuredClone(state);
  const {body} = kenTurn(state, 3);
  const context = JSON.parse(body.messages.at(-1).content);
  assert.ok(Buffer.byteLength(JSON.stringify(body)) <= 13000);
  assert.equal(context.brief,state.text);
  assert.deepEqual(context.corrections,state.corrections);
  assert.equal(context.focus,undefined);
  const {task: _task, ...result} = saved.history[0];
  assert.deepEqual(context.handoffs,[result]);
  assert.deepEqual(state,saved);
});

test("use partial reasoning headroom on the last analysis without spending the review reserve", async t => {
  const {s} = await setup(t);
  const model = "vendor/large";
  const caps = s.kenCapabilities(model);
  s.kenCapabilities = id => id === model ? {...caps, maxOutput:8192} : {...caps, reasoning:false};
  s.modelRates = () => [
    {id:model, prompt:2, completion:15},
    {id:"vendor/basic", prompt:0.1, completion:1},
  ];
  const job = {...roles[0], model};
  const state = {text:"Compare alternatives", roles:[job,job], history:[]};
  const first = kenTurn(state,1), last = kenTurn(state,2);
  const input = Buffer.byteLength(JSON.stringify(last.body)) + 1200;
  const reserve = 2 * (14200 * 0.1 + 768);
  const remaining = reserve + 2 * input + 4500 * 15;
  assert.deepEqual(chooseTeamModel(s,"a",remaining,first),{model,output:3072});
  assert.deepEqual(chooseTeamModel(s,"a",remaining,last),{model,output:4500});
  assert.equal(chooseTeamModel(s,"a",remaining-1,last).output,4499);
  assert.equal(chooseTeamModel(s,"a",remaining,{...last,job:{...job,level:"draft"}}).output,3072);
  s.kenCapabilities = id => id === model ? {...caps,maxOutput:8192,context:input + 3500} : {...caps,reasoning:false};
  assert.equal(chooseTeamModel(s,"a",remaining,last).output,3500);
});

test("reserve room for short handoffs and audits only with advertised effort support",async t=>{
  const supported_efforts=["high","medium","low"];
  for (const [normal,endpointReasoning,effort] of [
    ["high",true],["medium",true,"low"],["low",true],["medium",false],["none",true],
  ]) {
    const {run,calls}=await setup(t,{reasoning:{supported_efforts,default_effort:normal},endpointReasoning});
    let turn=await run(start,proposal([{...roles[0],model:"vendor/large",reason:"Compute"}]));
    for (let step=1;step<=3;step++) turn=await run({operation:"step",step,continuation:turn.continuation},"work");
    for (const call of calls) assert.match(call.body.messages[0].content,/Only the human owner can approve/);
    assert.deepEqual(calls.map(c=>c.body.reasoning),[undefined,effort?{effort}:undefined,effort?{effort}:undefined,undefined]);
    assert.equal(turn.done,true);
  }
});

test("automatic reviews prefer a complete reasoning allowance over a clipped higher score", async t => {
  const {s} = await setup(t);
  const top = "vendor/large", other = "vendor/basic";
  const caps = s.kenCapabilities(top);
  const body = {messages:[]};
  const input = Buffer.byteLength(JSON.stringify(body)) + 1200;
  const reserve = 14200 + 1536 * 10;
  const rates = [{id:top,prompt:3,completion:30},{id:other,prompt:1,completion:10}];
  s.modelRates = () => rates;
  let context = 32000, secondaryScore = 57;
  s.kenCapabilities = id => ({
    ...caps,context:id===top?context:32000,
    scores:id===top?{intelligence:62}:{intelligence:secondaryScore},
  });
  for (const role of ["audit","coordinator"]) {
    rates[0].completion = 18;
    const target = input * 3 + 4096 * rates[0].completion;
    const balance = role==="audit" ? 2*target+reserve : target;
    const choose = amount => chooseTeamModel(s,"a",amount,{body,role});
    assert.equal(choose(balance).model,top);
    assert.equal(choose(balance-1).model,other);
    assert.ok(choose(balance-1).output>=4096);
    rates[0].completion = 30;
    for (const tokens of [3072,2757]) {
      const left = input * 3 + tokens * 30 + (role==="audit"?reserve:0);
      assert.equal(choose(left).model,other);
    }
    rates[0].completion = 18;
    context = input+2757;
    assert.equal(choose(balance).model,other);
    for (secondaryScore of [undefined,18]) {
      assert.deepEqual(choose(balance),{model:top,output:2757});
    }
    secondaryScore = 57;
    context = 32000;
  }
  rates[0].completion = 30;
  const remaining = input*3 + 2757*30;
  assert.equal(chooseTeamModel(s,"a",remaining,{body,role:"chief"}).model,top);
  const job = {level:"analysis",model:top};
  assert.deepEqual(chooseTeamModel(s,"a",remaining+2*reserve,{body,job,role:"specialist"}),{model:top,output:2757});
  rates.pop();
  assert.deepEqual(chooseTeamModel(s,"a",remaining,{body,role:"coordinator"}),{model:top,output:2757});
});

test("keep a long multilingual decision on screen and in saved work without repeating it to specialists", async t => {
  const {run,calls} = await setup(t);
  const focus = "Đề nghị kiểm tra lại.\n".repeat(60).trim();
  assert.ok(Buffer.byteLength(focus)>1500 && Buffer.byteLength(focus)<6000);
  const first = await run({...start,saveProgress:true},JSON.stringify({focus,team:[roles[0]]}));
  assert.equal(first.stopped,false);
  assert.ok(first.reply.startsWith(focus));
  const saved = await run({operation:"restore"});
  assert.equal(saved.log[0].reply,first.reply);
  const correction = "Use the revised counts.";
  const next = await run({operation:"step",step:1,continuation:saved.continuation,correction},"Checked.");
  assert.equal(next.department,roles[0].name);
  const data = JSON.parse(calls.at(-1).body.messages.at(-1).content);
  assert.equal(data.focus,undefined);
  assert.equal(data.brief,start.text);
  assert.equal(data.corrections[0].text,correction);
  assert.equal(data.assignment.task,roles[0].task);
  const limit = "計".repeat(2000);
  const direct = text => run({...start,task:randomUUID()},JSON.stringify({focus:text,team:[]}));
  assert.equal((await direct(limit)).reply,limit);
  for (const value of [limit+"x",focus+"\u0000",focus+"\u202e"]) {
    assert.equal((await direct(value)).stopped,true);
  }
});

test("a reviewer can use spare room inside the first choice's reservation even when half the balance is too small", async t => {
  const {s} = await setup(t);
  const caps = s.kenCapabilities("vendor/large");
  const body = {text:"x".repeat(8200 - 1200 - Buffer.byteLength(JSON.stringify({text:""})))};
  const review = {body,role:"audit"};
  const preferred = {id:"vendor/large",prompt:3,completion:30};
  const alternate = {id:"vendor/basic",prompt:2.5,completion:10};
  const reserve = {id:"vendor/other",prompt:0.1,completion:1};
  s.modelRates = () => [preferred,alternate,reserve];
  let context=32000;
  s.kenCapabilities = id => ({
    ...caps,context:id===alternate.id?context:32000,
    scores:{intelligence:id===preferred.id?62:id===alternate.id?57:25},
  });
  const balance=119834;
  const choose=()=>chooseTeamModel(s,"a",balance,review);
  assert.deepEqual(choose(),{model:alternate.id,output:4096});
  context=8200+3410;
  assert.deepEqual(choose(),{model:alternate.id,output:3410});
  context=32000;
  alternate.completion=32;
  const selected=choose();
  assert.equal(selected.model,preferred.id);
  assert.ok(selected.output>=3072);
  assert.ok(selected.output*preferred.completion+8200*preferred.prompt<=balance-(14200*0.1+1536));
});

test("independent experts see owner corrections but no earlier position, then Ken reconciles dissent",async t=>{
  const {run,calls}=await setup(t);
  const team=[
    {...roles[0],independent:true},
    {name:"Quality",task:"Verify the return allowance",level:"analysis",independent:true},
    {...roles[1],independent:false},
  ];
  let r=await run({...start,saveProgress:true},proposal(team));
  const next=async(answer,extra={})=>{
    r=await run({operation:"step",step:r.steps,continuation:r.continuation,...extra},answer);
    return JSON.parse(calls.at(-1).body.messages[1].content);
  };
  const first=await next("First private recommendation");
  assert.equal(first.focus,undefined);
  const second=await next("Reject the proposal",{correction:"Use 32 units, not 42."});
  assert.deepEqual(second.handoffs,[]);
  assert.equal(second.focus,undefined);
  assert.equal(second.brief,start.text);
  assert.deepEqual(second.corrections.at(-1),{beforeStep:3,text:"Use 32 units, not 42."});
  assert.match(calls[2].body.messages[0].content,/Handoffs start at step 2/);
  assert.doesNotMatch(JSON.stringify(calls[2].body),/First private recommendation|Optimize output/);
  const third=await next("Revised internal plan");
  assert.deepEqual(third.handoffs.map(h=>h.answer),["First private recommendation","Reject the proposal"]);
  assert.equal((await next("Unresolved delivery risk")).handoffs.length,3);
  const decision=await next("Hold pending verification");
  assert.equal(decision.handoffs.at(-1).answer,"Unresolved delivery risk");
  assert.match(calls.at(-1).body.messages[0].content,/disagreement/);
  assert.match(calls.at(-1).body.messages[0].content,/votes/);
  assert.equal(calls.length,6);
  assert.equal(r.done,true);
});

test("independent turns stay isolated when over the context limit",()=>{
  const state={text:"A".repeat(13001),roles:[roles[0],{...roles[1],independent:true}],
    focus:"undisclosed opinion",history:[{name:"A",answer:"withhold this opinion"}]};
  const {body}=kenTurn(state,2);
  assert.deepEqual(JSON.parse(body.messages[1].content).handoffs,[]);
  assert.doesNotMatch(JSON.stringify(body),/opinion/);
});

test("independently checks the arithmetic of specialists and the reviewer without leaking it to blind peers",async t=>{
  const {run,calls}=await setup(t);
  const team=roles.map(role=>({...role,independent:true}));
  let r=await run({...start,saveProgress:true},proposal(team));
  async function next(answer,extra={}) {
    r=await run({operation:"step",step:r.steps,continuation:r.continuation,...extra},answer);
    return JSON.parse(calls.at(-1).body.messages[1].content);
  }
  await next("| B | 240−161−12=79 | 300−161−12=139 |");
  const peer=await next("240-143-12=85");
  assert.deepEqual(peer.handoffs,[]);
  assert.equal(peer.rechecks,undefined);
  const before=await next("1+2×3=9",{correction:"Only one option. Capacity 16."});
  assert.deepEqual(before.rechecks,[
    {step:2,expression:"240-161-12",reported:79,calculated:67},
    {step:2,expression:"300-161-12",reported:139,calculated:127},
  ]);
  const after=await next("Hold for fresh evidence.");
  assert.deepEqual(after.rechecks.at(-1),{step:4,expression:"1+2*3",reported:9,calculated:7});
  assert.equal(after.handoffs[0].answer,"| B | 240−161−12=79 | 300−161−12=139 |");
  assert.deepEqual(after.corrections,[{beforeStep:4,text:"Only one option. Capacity 16."}]);
  assert.equal(r.done,true);
  assert.equal(calls.length,5);
  assert.equal((await run({operation:"restore"})).log.at(-1).reply,r.reply);
});

test("do not infer corrections from fragments, unit conversions, dates, rounding or unsafe products",()=>{
  const answers=["2+3=5","1,500−2=5","8+1=4.5","2026-04-03","3.5-1=0","1+2=3%","-7+8=1","2*3+4=10",
    "11−4≈2","100000000*100000000=1","draft: 3+3=7","4+2=8+1","2+4=6 • may change"];
  const state={text:"Review independently",roles:[roles[0]],history:[{role:"specialist",answer:answers.join("\n")}]};
  for (const step of [2,3]) assert.equal(JSON.parse(kenTurn(state,step).body.messages[1].content).rechecks,undefined);
});

test("withhold an incorrect final equality without retry, preserve the charge and protect the owner's authority",async t=>{
  const {run,calls}=await setup(t);
  let r=await run({...start,saveProgress:true},proposal([roles[0]]));
  for (const reply of ["240−161−12=67","Verify cash independently.","Tiền còn = 240−161−12=79"]) {
    r=await run({operation:"step",step:r.steps,continuation:r.continuation},reply);
  }
  assert.match(calls.at(-1).body.messages[0].content,/You are Ken/);
  assert.match(calls.at(-1).body.messages[0].content,/Never name Ken as approver/);
  assert.equal(r.stopped,true);
  assert.equal(r.incomplete,true);
  assert.equal(r.reply,undefined);
  assert.equal(calls.length,4);
  assert.equal(r.cost,16);
  assert.equal((await run({operation:"restore"})).log.some(row=>row.reply?.includes("=79")),false);
});

test("rechecks control-adjusted counts and net contribution, including terminal punctuation",async()=>{
  const {recheckHandoffs}=await import("./ken-arithmetic.mjs");
  const answer=[
    "Đơn tăng thêm = 82−18−600×10% = 12.",
    "Tăng thêm ròng = 4×800−4200 = 1000.",
    "Đơn tăng thêm = 58−6−400×10% = 12.",
    "Tiền = 600×10%−4×5 = 40.",
    "71×10% = 7.", "200−10% = 180.", "800−4.200 = 10.", "10+2=12.5",
  ].join("\n");
  assert.deepEqual(recheckHandoffs([{answer}]),[
    {step:2,expression:"82-18-600*10%",reported:12,calculated:4},
    {step:2,expression:"4*800-4200",reported:1000,calculated:-1000},
  ]);
});
