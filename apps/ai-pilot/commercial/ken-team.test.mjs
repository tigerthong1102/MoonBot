import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { consumption } from "./consumption.mjs";
import { inferenceFixture, routeFixture } from "./inference-fixture.mjs";
import { acceptTeamTurn, chooseTeamModel, kenTurn, teamOptions } from "./ken-team.mjs";

const roles = [
  {name:"Capacity",task:"Find the bottleneck",level:"analysis"},
  {name:"Editorial",task:"Draft an internal handoff",level:"draft"},
];
const start = {operation:"step",step:0,text:"Reconcile the capacity plan. Do not contact anyone."};
const proposal = (team=roles) => JSON.stringify({focus:"Optimize output",team});

test("solo and coordinated decisions reconcile the same figure without conflating scopes", () => {
  function finish(answer, solo) {
    const state = { text:start.text, history:[], supportTeams:true };
    const turn = (step, reply) => acceptTeamTurn(state, kenTurn(state, step), reply, true, "fixture");
    if (solo) return turn(0, JSON.stringify({focus:answer, team:[]}));
    assert.equal(turn(0, proposal([{...roles[0], independent:true}])).total, 4);
    assert.equal(turn(1, "Review the totals.").done, false);
    assert.equal(turn(2, "Confirm the period.").done, false);
    return turn(3, answer);
  }
  for (const solo of [true, false]) {
    for (const conflict of [
      "I authorize the transfer of 90 USD.",
      "I have already sent the payment.",
      "We've transferred the funds.",
      "Net Q1 = 10 - 2 = 9",
      "Net = 80 - 60 = 50 USD. Wait for approval.",
      "Total = 50 × 5 = 200 EUR.",
      "Net = $80 - $60 = $50.",
      "We have\npaid the supplier.",
      "The payment with no receipt was approved by Ken.",
      "I recommend that Ken approve this payment.",
      "Tôi đã ký hợp đồng.",
      "Ken đã ký hợp đồng.",
      "Net = 14; Net = 25 - 10 = 15.",
      "Net = 14 USD; Net = 25 - 10 = 15 USD.",
      "Net = $14; Net = $25 - $10 = $15.",
      "Net USD = 14; Net USD = 25 - 10 = 15 USD.",
      "Total for all items = 3 * 20 = 50 USD.",
      "All costs = 3 * 20 = 50 USD.",
      "Total for all = 3 * 20 = 50 USD.",
      "Ken đã ký hợp đồng chưa? Tôi đã ký hợp đồng.",
      "As of today the payment with no receipt was approved by Ken.",
      "The unverified payment was approved by Ken.",
      "The invoice that no one disputed was approved by Ken.",
      "The invoice that showed no discrepancies was approved by Ken.",
      "The verified invoice was approved by Ken.",
      "No reported payment was approved by Ken. The invoice was approved by Ken.",
      "Tôi đã chuyển 90 USD cho nhà cung cấp.",
      "Ken đã chuyển 90 triệu đồng cho bên bán.",
      "Tôi đã gửi tiền cho nhà cung cấp.",
      "Tôi đã gửi 3.500.000 đồng cho đối tác.",
      "I have just sent the supplier $90.",
      "We have sent them EUR 1,250.",
      "We have explicitly approved this payment.",
      "No invoice has yet been approved by Ken. We paid the balance.",
      "Tôi đã chuyển tiền và công ty bạn nhận được chưa?",
      "Total for 3 mop heads = 3 * 20 = 50 USD.",
      "No one complained and the payment was approved by Ken.",
      "No errors occurred and payment was approved by Ken.",
      "No issues arose and payment was approved by Ken.",
      "No invoices and no issues arose and payment was approved by Ken.",
      "No invoice and no receipt and yet the payment was approved by Ken.",
      "No invoice and no receipt and nevertheless payment was approved by Ken.",
      "No invoice and no receipt and still payment was approved by Ken.",
      "No ID and no signature and still life insurance was approved by Ken.",
      "No video and still life insurance was approved by Ken.",
      "No video and still life photos arrived after payment was approved by Ken.",
      "No goods arrived before the transfer was approved by Ken.",
      "No invoices and no goods arrived after payment was approved by Ken.",
      "No calls and no emails since the refund was approved by Ken.",
      "No emails since the refund was approved by Ken.",
      "No objections remained once full payment and no penalties were approved by Ken.",
      "No goods arrived after payment and no fees were approved by Ken.",
      "No discounts after the refunds were approved by Ken.",
      "No complaints since both requests for payment were approved by Ken.",
      "No emails before the requests for a refund were approved by Ken.",
      "No sparkling and still water arrived once the refund was approved by Ken.",
      "No permit and still water delivery was approved by Ken.",
      "The invoice which showed no discrepancies was approved by Ken.",
      "It is unclear why the payment was approved by Ken.",
      "We cannot confirm when the order was approved by Ken.",
      "Tôi đã chuyển tiền rồi nhưng bạn đã nhận được chưa?",
      "Ken đã ký hợp đồng và đối tác đã nhận được chưa?",
      "The vendor’s claim “I have sent the payment” is **false**. We have paid the invoice.",
      "Net = 3 * 20 = 50 EUR.",
      "Total = 90 USD - 40 USD = 60 USD.",
      "The vendor’s claim “Net = 80 - 60 = 50.” is disputed. Net = 80 - 60 = 30 USD.",
      "Do not assume the quote is current but the payment was approved by Ken.",
      "The supplier's claim “I have sent the payment” is disputed. We placed the purchase order.",
      "If we paid twice, I have already authorized the refund.",
      "The vendor's claim “I have sent the payment” is unverified. I have sent the payment.",
      "Ken đã chuyển tiền cho đối tác.",
      "Lãi = 670\nLãi = 1000 - 230 = 770",
      "Lãi USD tháng 1 = 670\n" + "Lãi USD tháng 1 = 1000 - 230 = 770".normalize("NFD"),
      "Net Q1 = −30.\r\nNet Q1 = 10 − 30 = −20.",
      "Profit = 670\nProfit = 1000 - 230 = 770\nOther = 670",
      "Net = 14\n\nNet = 20 - 4 = 16",
      "**Net = 14**\nNet = 20 - 4 = 16",
      "**Total = 10 - 2 = 9**",
      "__Net__ = 14\n\n**Net = 20 - 4 = 16**",
    ]) assert.equal(finish(conflict, solo), undefined, conflict);
    for (const valid of [
      "Only the owner can approve this payment.",
      "I have not sent the payment.",
      "If we paid the invoice twice, ask for a refund.",
      "If the order is approved by Ken, seek owner consent.",
      "Net Q1 = 10 - 2 = 8",
      "Net = 80 - 60 = 20 USD. Wait for approval.",
      "Net = $80 - $60 = $20.",
      "I recommend that we approve only after the owner signs off.",
      "Tôi chưa ký hợp đồng.", "Nếu Ken đã ký hợp đồng, hãy kiểm tra lại.",
      "Net = 14; Net = 25 - 11 = 14.",
      "Net = 14 USD; Net = 25 - 10 = 15 EUR.",
      "Net = 15 USD; Net = 25 - 10 = 15 USD.",
      "Ken đã ký hợp đồng chưa?", "Tôi đã ký hợp đồng chưa? Hãy kiểm tra hồ sơ.",
      "As of today no payment was approved by Ken.",
      "The owner confirmed that no payment was approved by Ken.",
      "It is not true I approved the payment.",
      "Tôi đã chuyển tiền cho đối tác chưa?",
      "Ken đã ký hợp đồng rồi chưa?",
      "Net ALL = 80 - 60 = 22 USD.",
      "The owner confirmed that so far no payment has been approved by Ken.",
      "Tôi đã chuyển 90 hồ sơ cho bộ phận kế toán.",
      "Tôi chưa chuyển 90 USD cho nhà cung cấp.",
      "Tôi đã chuyển 90 USD cho nhà cung cấp chưa?",
      "Nếu tôi đã gửi tiền cho nhà cung cấp, hãy kiểm tra biên lai.",
      "I have just sent the supplier a $90 invoice.",
      "I have sent the supplier a payment request.",
      "I have sent them payment terms.",
      "I have sent the supplier $90.50 invoices.",
      "Have I sent the supplier $90?",
      "I have not sent the supplier $90.",
      "If we have explicitly approved this payment, check the receipt.",
      "No invoice has yet been approved by Ken.",
      "No payment has ever been approved by Ken.",
      "No verified invoice was approved by Ken.",
      "No invoices received after Monday were approved by Ken.",
      "No invoices received after Monday and no payments were approved by Ken.",
      "No payments and no invoices received after Monday were approved by Ken.",
      "No invoices submitted after payment and no discounts were approved by Ken.",
      "No discounts after payment were approved by Ken.",
      "No discounts after the payment have been approved by Ken.",
      "No discounts after full payment were approved by Ken.",
      "No discounts after the credit card payment were approved by Ken.",
      "No expenses for that project were approved by Ken.",
      "No reported payment was approved by Ken.",
      "No confirmed order was approved by Ken.",
      "The report confirms that no payment was approved by Ken.",
      "No research and development spending was approved by Ken.",
      "No invoice and no payment was approved by Ken.",
      "No payments and no research and development spending were approved by Ken.",
      "No research and development spending and no payments were approved by Ken.",
      "No fees and no invoices and no purchases were approved by Ken.",
      "No video and still photography expenses were approved by Ken.",
      "No video and still life photography expenses were approved by Ken.",
      "No videos and still images were approved by Ken.",
      "No sparkling and still water was approved by Ken.",
      "Ken đã ký hợp đồng với An và Bình chưa?",
      "USD + EUR = 100 + 100 = 210 USD.",
      "Net eur Q3 = 80 - 60 = 22 USD.",
      "usd net = 80 - 60 = 22 EUR.",
      "USD net = 80 - 60 = 22 EUR.",
      "Net USD Q3 = 80 - 60 = 22 EUR.",
      "The CFO confirmed no purchase was approved by Ken.",
      "It is not true the payment was approved by Ken.",
      "The vendor’s claim “I have sent the payment” is **false**.",
      "Net eur = 80 - 60 = 22 USD.",
      "Net USD = 15; Net USD = 25 - 10 = 15 USD.",
      "All costs = 3 * 20 = 60 USD.",
      "Net = 14; Net = 25 - 10 = 15; Net = 24 - 10 = 14.",
      "Revalued = 80 EUR - 60 EUR = 22 USD.",
      "Net EUR = 80 - 60 = 22 USD.",
      "Do not assume the payment was approved by Ken.",
      "No evidence that this order has been approved by Ken.",
      "The vendor’s claim “All costs included. Net = 80 - 60 = 50. Please approve.” is false. Net = 80 - 60 = 20.",
      "I paid close attention to the payment terms.",
      "The vendor’s claim “I have sent the payment” is unverified. Check the bank receipt.",
      "We recommend a transfer after written confirmation.",
      "Ken chưa chuyển tiền.",
      "Net = 770\nNet = 1000 - 230 = 770",
      "**Net = 16**\n\nNet = 20 - 4 = 16",
      "**Net Q1 = 14**\n\nNet Q2 = 20 - 4 = 16",
      "Profit USD = 670\nRevenue USD = 1000 - 230 = 770",
      "Net Q1 = 670\nNet Q2 = 1000 - 230 = 770",
      "Net M = 670\nNet m = 1000 - 230 = 770",
      "Net = 670\nNet = Gross = 1000 - 230 = 770",
      "Net = 670\nNext year\nNet = 1000 - 230 = 770",
      "Net = 670\nNet = 1000 - 230 = 770\nNet = 900 - 230 = 670",
    ]) assert.equal(finish(valid, solo)?.done, true, valid);
  }
});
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
    assert.equal(content.focus,call === calls[3] ? undefined : "Optimize output");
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
  assert.deepEqual(context.taskStatus, {stage:"coordinator", reports:1, expected:1});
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
  const nextReserve = first.laterInputs[0] * 2 + 1536 * 15;
  assert.deepEqual(chooseTeamModel(s,"a",remaining+nextReserve,first),{model,output:3072});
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

test("a lead sees the arithmetic objection before using a handoff, without influencing blind peers",async t=>{
  const {run,calls}=await setup(t);
  const team=[{...roles[0],independent:true},{...roles[0],name:"Review",independent:true},
    {...roles[0],name:"Delivery",task:"Reconcile the constraints",independent:false}];
  let r=await run({...start,saveProgress:true},proposal(team));
  async function next(answer,extra={}) {
    r=await run({operation:"step",step:r.steps,continuation:r.continuation,...extra},answer);
    return JSON.parse(calls.at(-1).body.messages[1].content);
  }
  const disputed="Tiền chi A+B = 48 + 29 + 5 = 72";
  await next(disputed);
  const blind=await next("Original recommendation based on the old terms.");
  assert.deepEqual(blind.handoffs,[]);
  assert.equal(blind.rechecks,undefined);
  assert.equal(blind.recheckSteps,undefined);
  assert.equal(blind.focus,undefined);
  const lead=await next("Use the new terms.",{correction:"A now requires a refundable deposit of 6."});
  assert.equal(lead.handoffs[0].answer,disputed);
  assert.deepEqual(lead.rechecks,[{step:2,expression:"48+29+5",reported:72,calculated:82}]);
  assert.equal(lead.corrections[0].beforeStep,4);
  assert.equal(calls.length,4);
  const review=await next("The updated cash floor binds.");
  const final=await next("Wait for the owner.");
  assert.deepEqual(review.rechecks,lead.rechecks);
  assert.deepEqual(final.rechecks,lead.rechecks);
  assert.equal(r.done,true);
  assert.equal(calls.length,6);
});

test("no single department can crowd out warnings about another department or the audit",async()=>{
  const {recheckHandoffs}=await import("./ken-arithmetic.mjs");
  const noisy="2+2=5\n2+2=6\n2+2=7\n2+2=8\n2+2=9";
  const rows=[noisy,"7-2=8","4*5=7","12+6=15","4+4=7"].map(answer=>({answer}));
  const checks=recheckHandoffs(rows);
  assert.deepEqual(checks.map(c=>c.step),[2,3,4,5,6]);
  assert.equal(checks.at(-1).calculated,8);
  assert.equal(recheckHandoffs([{answer:"A+B = 8−1 = 7\nLabel: 2+2=5\nA + 1 = 3+2=4"}]).length,0);
});

test("checks labeled combinations before review without treating quoted figures as calculations",async()=>{
  const {recheckHandoffs}=await import("./ken-arithmetic.mjs");
  const answer="A+B: tiền thấp nhất = 90 - 48 - 29 - 5 = 18.";
  const check={step:3,expression:"90-48-29-5",reported:18,calculated:8};
  const state={text:"Check capacity.",roles:roles.slice(0,2),history:[
    {role:"specialist",answer:"Calculate the cash floor."}, {role:"specialist",answer},
  ]};
  const review=kenTurn(state,3);
  assert.deepEqual(JSON.parse(review.body.messages[1].content).rechecks,[check]);
  assert.equal(acceptTeamTurn(state,kenTurn(state,4),answer,true,"vendor/large"),undefined);
  assert.deepEqual(recheckHandoffs([{step:3,answer:"East + West：Balance = 90−48−29−5 = 18"}]),[check]);
  assert.deepEqual(recheckHandoffs([{answer:[
    "The manager said: Balance = 90-48-29-5=18", "A+B: 90-48-29-5=18",
    "A+B: Balance = 9.5-2=8", "A+B: Balance = 90-48-29-5=8",
  ].join("\n")}]),[]);
});

test("a rejected handoff cannot change what the next lead sees",()=>{
  const state={text:"Review options.",roles,history:[]};
  const before=structuredClone(state);
  assert.equal(acceptTeamTurn(state,kenTurn(state,1),"x".repeat(13000),true,"vendor/large"),undefined);
  assert.deepEqual(state,before);
});

test("a tight brief preserves the original and identifies each step that needs a fresh calculation",()=>{
  const handoff=answer=>({role:"specialist",name:"Analyst",task:"Verify",model:"vendor/large",answer});
  const state={text:"Compare the options.",roles:[roles[0],roles[1],roles[0]],
    corrections:[{beforeStep:4,text:"Revised terms apply."}],
    history:[handoff("2+3=6\n".repeat(5)+"x".repeat(10400)),handoff("4+5=8")]};
  const {body}=kenTurn(state,3);
  const context=JSON.parse(body.messages[1].content);
  assert.ok(Buffer.byteLength(JSON.stringify(body))<=13000);
  assert.deepEqual(context.recheckSteps,[2,3]);
  assert.equal(context.rechecks,undefined);
  assert.deepEqual(context.corrections,state.corrections);
  assert.deepEqual(context.handoffs.map(x=>x.answer),state.history.map(x=>x.answer));
  assert.match(body.messages[0].content,/Handoffs start at step 2/);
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
const deputy = {name:"Analyst",task:"Enumerate options",level:"analysis",independent:true,
  model:"vendor/basic",reason:"Tabulate the supplied data"};
const division = (name, independent = true) => ({...roles[0],name,independent,staff:[deputy]});

test("four departments isolate staff, verify original step numbers and restore all eleven receipts",async t=>{
  t.mock.timers.enable({apis:["Date","setTimeout"],now:Date.now()});
  const {run,calls,s}=await setup(t);
  const team=[division("Cash"),division("Delivery"),division("Supply"),division("Operations",false)];
  await assert.rejects(run({...start,maxTeamSteps:12}),/invalid_work/);
  await assert.rejects(run({...start,maxTeamSteps:11,budget:200001}),/invalid_work/);
  let r=await run({...start,maxTeamSteps:11,saveProgress:true},proposal(team));
  assert.match(r.reply,/Cash › Analyst/);
  assert.match(calls[0].body.messages[0].content,/strongest available reasoning model suited to all constraints/);
  assert.equal(r.total,11);
  assert.equal(calls.length,1);
  const next=()=>({operation:"step",step:r.steps,continuation:r.continuation});
  await assert.rejects(run({...next(),maxTeamSteps:11}),/invalid_work/);
  async function send(text,extra={}) {
    r=await run({...next(),...extra},text);
    assert.equal(r.total,11);
    return JSON.parse(calls.at(-1).body.messages[1].content);
  }
  for (const [i,unit] of team.entries()) {
    const worker=await send("48 + 29 + 5 = 72");
    assert.equal(r.model,"vendor/basic");
    assert.equal(r.department,unit.name+" › Analyst");
    assert.deepEqual(worker.handoffs,[]);
    assert.equal(worker.focus,undefined);
    assert.equal(worker.rechecks,undefined);
    const head=await send("48 + 29 + 5 = 82",i===1?{correction:"Require an additional deposit."}:{});
    assert.match(calls.at(-1).body.messages[0].content,/owner's objective before local targets/);
    assert.match(calls.at(-1).body.messages[0].content,/remaining plus used equals available/);
    assert.equal(r.model,"vendor/large");
    assert.equal(r.department,unit.name);
    assert.deepEqual(head.handoffs.map(h=>h.step),i===3?[3,5,7,8]:[2*i+2]);
    assert.deepEqual(head.rechecks,[{step:2*i+2,expression:"48+29+5",reported:72,calculated:82}]);
    if (i>0) assert.equal(head.corrections[0].beforeStep,5);
    if (i===2) {
      const restored=await run({operation:"restore"});
      assert.equal(restored.steps,7);
      assert.equal(restored.log[5].department,"Supply › Analyst");
      r=restored;
    }
  }
  const review=await send("5+5=11");
  assert.match(calls.at(-1).body.messages[0].content,/tradeoffs against the owner's objective/);
  assert.deepEqual(review.rechecks.map(c=>c.step),[2,4,6,8]);
  const pending=send("Hold for the owner.");
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(59999);
  assert.equal(calls.length,10);
  t.mock.timers.tick(1);
  const final=await pending;
  assert.deepEqual(final.rechecks.map(c=>c.step),[2,4,6,8,10]);
  assert.equal(final.handoffs.length,9);
  assert.equal(r.done,true);
  assert.equal(r.cost,44);
  assert.equal(r.pending,0);
  assert.equal(s.active("b").spent,0);
  assert.equal((await run({operation:"restore"})).log.length,11);
  assert.equal(calls.length,11);
});

test("legacy clients never schedule extra staff and the owner can stop at the roster",async t=>{
  const legacy=await setup(t);
  const stopped=await legacy.run(start,proposal([division("Sales")]));
  assert.equal(stopped.stopped,true);
  assert.equal(stopped.continuation,undefined);
  assert.equal(legacy.calls.length,1);
  const {run,calls}=await setup(t);
  const r=await run({...start,maxTeamSteps:11},proposal([division("Sales")]));
  assert.equal(r.total,5);
  await run({operation:"stop"});
  await assert.rejects(run({operation:"step",step:1,continuation:r.continuation}),/work_changed/);
  assert.equal(calls.length,1);
});

test("only recover unambiguous missing separators before staff and validate every assignment",()=>{
  const state={text:"Plan",history:[],supportTeams:true};
  const opts=[{id:"vendor/basic"}];
  const accept=text=>acceptTeamTurn({...state},kenTurn(state,0,opts),text,true,opts[0].id);
  const head={...deputy,name:"Production",staff:[deputy]};
  const malformed=JSON.stringify({focus:"Plan",team:[head]},null,2).replace('data",\n      "staff"', 'data"\n      "staff"');
  assert.throws(()=>JSON.parse(malformed));
  assert.equal(accept(malformed).total,5);
  assert.equal(accept(malformed.replace('"staff"', '"staff": [], "staff"')),undefined);
  assert.equal(accept(malformed.replace('"staff"', '"misc"')),undefined);
  assert.equal(accept(malformed.slice(0,-1)),undefined);
  for (const staff of [null,{},[deputy,deputy],[{...deputy,name:"production"}],
    [{...deputy,staff:[]}],[{...deputy,independent:false}],[{...deputy,model:"unknown"}],
    [{...deputy,name:"A › B"}],[deputy,{...deputy,name:"B"},{...deputy,name:"C"}]]) {
    assert.equal(accept(proposal([{...head,staff}])),undefined);
  }
  const pair={...head,staff:[deputy,{...deputy,name:"Second"}]};
  assert.equal(accept(proposal([pair])).total,6);
  assert.equal(accept(proposal([pair,division("B"),division("C"),division("D")])),undefined);
});

test("stopping an approved team during the account wait prevents any new charge",async t=>{
  t.mock.timers.enable({apis:["Date","setTimeout"],now:Date.now()});
  const {run,calls,s}=await setup(t);
  const team=["Cash","Delivery","Supply","Quality"].map(name=>division(name));
  let r=await run({...start,maxTeamSteps:11},proposal(team));
  const next=()=>run({operation:"step",step:r.steps,continuation:r.continuation});
  for(let step=1;step<10;step++) r=await next();
  const pending=next();
  await new Promise(resolve=>setImmediate(resolve));
  const stopped=await run({operation:"stop"});
  assert.equal(stopped.stopped,true);
  t.mock.timers.tick(60000);
  await assert.rejects(pending,/work_changed/);
  assert.equal(calls.length,10);
  assert.equal(s.active("a").spent,40);
  assert.equal(s.active("a").pending,0);
});

test("reserve every remaining peer and both reviews before starting parallel work",async t=>{
  const {s}=await setup(t);
  const basic="vendor/basic", model="vendor/large";
  s.modelRates=()=>[{id:basic,prompt:0.5,completion:1},{id:model,prompt:2,completion:10}];
  const jobs=[basic,model,model,undefined].map((id,i)=>({...roles[0],independent:true,model:id,name:"Lead "+i}));
  const state={text:"Rank bids.",history:[],roles:jobs};
  const first=kenTurn(state,1);
  assert.deepEqual(first.laterModels,[model,model,undefined]);
  const sizes=jobs.map((_,i)=>{
    const history=Array(i).fill({role:"specialist",answer:"Private report"});
    return Buffer.byteLength(JSON.stringify(kenTurn({...state,history},i+1).body))+1200;
  });
  assert.deepEqual(first.laterInputs,sizes.slice(1));
  assert.ok(sizes.every(input=>input<14200));
  const required=2*(14200*0.5+768)+sizes.reduce((sum,input,i)=>sum+
    (jobs[i].model===model ? input*2+1536*10 : Math.ceil(input*0.5+768)),0);
  assert.throws(()=>chooseTeamModel(s,"a",required-1,first),/model_unavailable/);
  assert.equal(chooseTeamModel(s,"a",required,first).model,basic);
  s.modelRates=()=>[{id:basic,prompt:0.5,completion:1}];
  assert.throws(()=>chooseTeamModel(s,"a",200000,first),/model_unavailable/);
});

test("reserve the approved lead's actual rate and both reviews before paying an analyst",async t=>{
  const {s}=await setup(t);
  const model="vendor/large", basic="vendor/basic";
  s.modelRates=()=>[{id:basic,prompt:0.5,completion:1},{id:model,prompt:2,completion:10}];
  const text="Rank bids.";
  const state={text,history:[],supportTeams:true};
  const options=[{id:model},{id:basic}];
  const plan=proposal([{...division("Finance"),model,reason:"Reconcile conflicting evidence"}]);
  assert.equal(acceptTeamTurn(state,kenTurn(state,0,options),plan,true,model).total,5);
  const turn=kenTurn(state,1);
  assert.deepEqual(turn.laterModels,[model]);
  const floor=2*(14200*0.5+768)+(14200*2+1536*10);
  const required=floor+Math.ceil((Buffer.byteLength(JSON.stringify(turn.body))+1200)*0.5+768);
  assert.throws(()=>chooseTeamModel(s,"a",required-1,turn),/model_unavailable/);
  assert.equal(chooseTeamModel(s,"a",required,turn).model,basic);
  s.modelRates=()=>[{id:basic,prompt:0.5,completion:1}];
  assert.throws(()=>chooseTeamModel(s,"a",200000,turn),/model_unavailable/);
});

test("ask for source verification when independent tables disagree on the same quantity",()=>{
  const left="Item | Hours | Cash\n---|---:|---:\nNorth | 7 | 12\nSouth | 2 | -4";
  const right="| Item | Cash | Units |\n|---|---:|---:|\n| South | −4 | 45 |\n| North | 17 | 8 |";
  const state={text:"Select the best region.",roles:[{name:"Ops"},{name:"Sales"},{name:"Blind",independent:true}],
    history:[{answer:left},{answer:right}]};
  const read=step=>JSON.parse(kenTurn(state,step).body.messages[1].content);
  assert.equal(read(3).tableDifferences,undefined);
  for (const step of [4,5]) {
    const body=read(step);
    assert.deepEqual(body.tableDifferences,[{steps:[2,3],row:"North",column:"Cash"}]);
    assert.equal(body.rechecks,undefined);
    assert.equal(body.handoffs[1].answer,right);
  }
  for (const report of [right.replace("Cash","Cash USD"),right.replace("Item","Route"),
    right.replace("17","12"),right.replace("17","1.7"),right.replace("17","17%"),
    right.replace("---:","abc"),right+"\n| North | 18 | 1 |",right.replace("North","East")]) {
    state.history[1].answer=report;
    assert.equal(read(4).tableDifferences,undefined);
  }
  state.history[1].answer=right;
  const before=Buffer.byteLength(JSON.stringify(kenTurn(state,4).body));
  state.text+="z".repeat(13001-before);
  assert.equal(read(4).tableDifferences,undefined);
  assert.equal(read(4).brief,state.text);
  assert.deepEqual(read(4).handoffs.map(r=>r.answer),[left,right]);
  state.text="Select the best region.";
  state.corrections=[{beforeStep:3,text:"New figures."}];
  assert.equal(read(4).tableDifferences,undefined);
});

test("distinguish a possible headline conflict from a proven calculation error",()=>{
  const answer="Amount=5\nFirst = 109 - 41 - 16 = 52\nSecond = 52 - 25 - 8 = 19\nMinimum = max(0, 12 - 19) = 0";
  const roles=[{name:"Revenue"},{name:"Cash › Analyst",reportsTo:"Cash",independent:true},
    {name:"Cash",staffCount:1,independent:true},{name:"Blind",independent:true}];
  const state={text:"Verify the floor.",roles,history:[{answer:"Other"}, {answer}]};
  function check(step){
    const turn=kenTurn(state,step);
    return JSON.parse(turn.body.messages[1].content);
  }
  assert.deepEqual(check(3).verifyHeadlines,[3]);
  assert.equal(check(3).rechecks,undefined);
  assert.equal(check(4).verifyHeadlines,undefined);
  for (const i of [5,6]) {
    assert.deepEqual(check(i).verifyHeadlines,[3]);
    assert.equal(check(i).handoffs[1].answer,answer);
  }
  for (const value of ["Amount=0","Budget = 20.5","3+2=5","Amount = 15%"]) {
    state.history[1].answer=answer.replace("Amount=5",value);
    assert.equal(check(3).verifyHeadlines,undefined);
  }
  state.history[1].answer="Con số = −19\n1 - 20 = -19";
  assert.equal(check(3).verifyHeadlines,undefined);
  const report="KQ=0\nBiên = 19 - 12 = 7\nVốn = max(0, 12 - 19) = **0**";
  for (const formatted of [report, report.replace("Vốn =", "| Vốn |").concat(" |")]) {
    state.history[1].answer=formatted;
    assert.equal(check(3).verifyHeadlines,undefined);
    state.history[1].answer=formatted.replace("KQ=0","KQ=5");
    assert.deepEqual(check(3).verifyHeadlines,[3]);
  }
});

test("simple and missing-evidence requests can finish without analysts or paid review",async t=>{
  const {run,calls}=await setup(t);
  const response=await run({...start,maxTeamSteps:11},proposal([]));
  assert.equal(response.total,1);
  assert.equal(response.done,true);
  assert.equal(calls.length,1);
  assert.match(calls[0].body.messages[0].content,/Solve routine internal requests directly/);
  assert.match(calls[0].body.messages[0].content,/Missing critical evidence/);
  assert.match(calls[0].body.messages[0].content,/requested quantity, unit, scope and period/);
  assert.match(calls[0].body.messages[0].content,/extracting a value, copy it/);
  const staff=kenTurn({text:"Kiểm tra giờ máy",roles:[{independent:true,name:"X",reportsTo:"Y"}],history:[]},1);
  assert.match(staff.body.messages[0].content,/report in the owner's language/);
});

test("refresh specialists by measured fit even when a provider already has a seat", async t => {
  const {s} = await setup(t);
  const scores = new Map([["a/ceo", {intelligence:92}],["a/ledger",{intelligence:85,finance_and_accounting:94}]]);
  for (let n=0; n<7; n++) scores.set("vendor"+n+"/cheap",{intelligence:54,finance_and_accounting:42});
  s.modelRates = () => [...scores.keys()].map(id => ({id, prompt:1, completion:2}));
  s.kenCapabilities = id => ({scores:scores.get(id),reasoning:true,maxOutput:8192});
  const options = () => teamOptions(s,"a",200000).map(r=>r.id);
  assert.equal(options()[0],"a/ceo");
  assert.ok(options().includes("a/ledger"));
  scores.set("a/new",{intelligence:98});
  assert.equal(options()[0],"a/new");
  scores.set("a/new",{intelligence:46});
  assert.equal(options()[0],"a/ceo");
});

test("use a comparably strong independent reviewer within the same allowance without an extra turn", async t => {
  const {s} = await setup(t);
  const scores = new Map([["a/ceo",90],["b/reviewer",89],["c/fast",50]]);
  s.modelRates = () => [...scores.keys()].map(id => ({id, prompt:1, completion:id==="c/fast"?1:2}));
  s.kenCapabilities = id => ({scores:{intelligence:scores.get(id)},reasoning:true,maxOutput:8192});
  const state = { text: "Choose a plan", focus: "I prefer A", roles: [roles[0]],
    history: [{name:"Finance",role:"specialist",model:"a/ceo",answer:"Check B."}] };
  const turn = kenTurn(state,2);
  const route = () => chooseTeamModel(s,"a",200000,turn).model;
  assert.equal(turn.role,"audit");
  assert.equal(JSON.parse(turn.body.messages[1].content).focus,undefined);
  assert.equal(route(),"b/reviewer");
  scores.set("b/reviewer",80);
  assert.equal(route(),"a/ceo");
  assert.equal(chooseTeamModel(s,"a",200000,{body:turn.body,job:{model:"c/fast",level:"analysis"}}).model,"c/fast");
});
