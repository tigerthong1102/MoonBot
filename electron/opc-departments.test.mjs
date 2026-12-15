import {it,expect,afterEach,beforeEach,vi} from "vitest";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {openLocalCompany} from "./opc-store.mjs";
import {videoSource,observe,companySearch} from "./opc-departments.mjs";

beforeEach(()=>{
  const memory=vi.spyOn(process,"availableMemory").mockReturnValue(1024**3);
  return ()=>memory.mockRestore();
});

const goal="Produce an animated short for YouTube. Check policy and prepare marketing.";
const model="director:9b",small="org/qwen:3b";
const profile={version:1,stage:"new",template:"agency",approved:true,name:"Studio",locale:"en",source:"Internal",
  product:"Original animation",audience:"Travelers",goal,priority:"Test animation demand",question:"Private inquiry",
  customer:"Private contact",consent:false};
const cleanup=[];
afterEach(()=>{for (const task of cleanup.splice(0)) task();});

async function setup(lead="film",request=goal,post,planner=model) {
  const calls=[],sources=[];
  const dir=mkdtempSync(join(tmpdir(),"ken-"));
  const row=(name,digit,size)=>({name,model:name,size,digest:digit.repeat(64),details:{format:"gguf"}});
  const tags=[row(planner,"a",9000),row(small,"b",3000),row("remote:cloud","c",1)];
  const chatAvailable=vi.fn(()=>true);
  const store=openLocalCompany(dir,async(url,opts)=>{
    if (url===videoSource) {
      sources.push(url);
      expect(opts.credentials).toBe("omit");
      return new Response("Be your original creation. Make meaningful changes if you borrow material.");
    }
    expect(url.startsWith("http://127.0.0.1:11434/api/")).toBe(true);
    if (url.endsWith("tags")) return Response.json({models:tags});
    if (url.endsWith("chat") && !(await chatAvailable())) return new Response(null,{status:503});
    const input=JSON.parse(opts.body);
    if (url.endsWith("show")) return Response.json({details:{format:"gguf"},model_info:{"general.architecture":"llama"}});
    const data=JSON.parse(input.messages[1].content);
    calls.push({model:input.model,data,keys:Object.keys(input.format.properties)});
    const answer=Object.fromEntries(Object.entries(input.format.properties).map(([key,field])=>
      [key,field.enum?.[0]??"Original work for the audience"]));
    if (answer.lead) answer.lead=lead;
    if (answer.channel && data.film) answer.deliverable=post??"Light follows a firefly across the ocean.";
    if (answer.title) Object.assign(answer,{title:"Light",opening:"A light crosses the ocean",turn:"The wind howls",endingLine:"Home shines again"});
    if (answer.basis) answer.basis="YouTube policy";
    return Response.json({model:input.model,done:true,done_reason:"stop",message:{content:JSON.stringify(answer)},prompt_eval_count:45,eval_count:12});
  });
  cleanup.push(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  await store.run({action:"unlock",create:true,passphrase:randomUUID(),name:"QA"});
  const {id,revision}=(await store.run({action:"create",version:0,profile})).data;
  const plan={id,confirm:id,goal:request,model:planner,revision,action:"kenPlan",autoTeam:true};
  const proposal=(await store.run(plan)).data;
  const job=proposal.objective;
  const execute={id,confirm:id,action:"kenApprove",objective:job.id,revision:proposal.revision,model:planner,
    limit:job.limit,publicResearch:true,departmentModels:Object.fromEntries(job.roles.map(k=>[k,k==="marketing"?small:planner]))};
  return {store,calls,sources,tags,plan,execute,job,chatAvailable};
}

it("checks memory again between team approval and the first specialist",async()=>{
  const {job,calls,sources,store,execute}=await setup();
  expect(job.status).toBe("proposed");
  const planned=structuredClone(calls);
  vi.mocked(process.availableMemory).mockReturnValue(128*1024**2);
  const {objective}=(await store.run(execute)).data;
  expect(objective).toMatchObject({status:"blocked",reason:"opc_busy",calls:job.calls});
  expect(calls).toEqual(planned);
  expect(sources).toEqual([]);
});

it("executes only approved departments, snapshots a public source and keeps the selected director",async()=>{
  const {store,calls,sources,execute,job}=await setup();
  expect(job.roles).toEqual(["research","film","marketing"]);
  expect(job.roster.choices.map(c=>c.name)).toEqual([model,small]);
  expect(job.calls).toHaveLength(2);
  expect(job.plan.research).toBe("Check YouTube monetization rules");
  for (const change of [{publicResearch:false},{departmentModels:{}},{model:small},
    {departmentModels:{...execute.departmentModels,marketing:"external:cloud"}}]) {
    expect((await store.run({...execute,...change})).error).toBeTruthy();
  }
  expect(sources).toEqual([]);
  const run=(await store.run(execute)).data;
  expect(run.objective.status).toBe("review");
  expect(sources).toEqual([videoSource]);
  expect(calls.map(c=>c.model)).toEqual([model,model,model,model,small,model]);
  expect(JSON.stringify(calls)).not.toMatch(/Private inquiry|Private contact/);
  const [,plan,policy,film,marketing]=run.objective.calls;
  expect(job.plan.film).toBeTruthy();
  expect(calls[3].data.assignment).toBe(job.plan.film);
  expect(film.dependsOn).toEqual([plan.id,policy.id]);
  expect(marketing.dependsOn).toEqual([plan.id,policy.id,film.id]);
  expect(calls[4].data.film[0]).toBe("Light");
  expect(Object.keys(calls[4].data).sort()).toEqual(["audience","film"]);
  expect(calls[2].keys).toEqual(["next"]);
  expect(calls[2].data.evidence.excerpt).toContain("original creation");
  expect(calls[4].keys).toEqual(["deliverable","channel","next"]);
  expect(run.objective.answers[2].deliverable).toContain("custom film brief");
  expect(run.objective.answers[0].deliverable).toContain("original work");
  expect(run.objective.answers[1].film.captions).toHaveLength(4);
  const revision=(await store.run({...execute,action:"kenCorrect",role:"film",feedback:"Test a different title",
    limit:job.limit+2,revision:run.revision})).data;
  expect(calls[6].data).toMatchObject({assignment:job.plan.film,correction:"Test a different title"});
  expect(revision.objective.answers[2].warnings).toContain("stale_film");
  expect((await store.run({...execute,action:"kenAccept",revision:revision.revision,checkedFacts:true})).error).toBe("opc_invalid");
});

it("detects model replacement before the specialist runs",async()=>{
  const {store,calls,tags,execute}=await setup();
  tags[1].digest="c".repeat(64);
  const {objective}= (await store.run(execute)).data;
  expect(objective.status).toBe("blocked");
  expect(calls.some(c=>c.model===small)).toBe(false);
});

it("asks for missing sales data without releasing customer records",async()=>{
  const {calls,job}=await setup("sales","Reply to a buyer");
  expect(job.missing).toEqual(["sales"]);
  expect(job.status).toBe("blocked");
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls)).not.toContain("Private");
});

it.each(["blocked","stopped"])("restores a measured run after archiving a %s follow-up and requires fresh approval",async status=>{
  const {store,execute,plan,calls,chatAvailable}=await setup();
  const review=(await store.run(execute)).data;
  const accepted=(await store.run({...execute,revision:review.revision,action:"kenAccept",checkedFacts:true})).data;
  const measured=(await store.run({...execute,revision:accepted.revision,action:"kenMeasure",
    metric:"leads",target:3,actual:1,source:"private measurement",confirmMeasurement:true})).data;
  const prices={...execute,action:"kenCost",unit:"USD-cent",reviewMinutes:2,correctionMinutes:0,
    hourlyRate:300,manualMinutesPerOutcome:1,startupBotAllocation:100,aiSubscriptionAllocation:0,infrastructure:0,tools:0};
  const priced=(await store.run({...prices,revision:measured.revision})).data;
  expect(priced.objective.costReview.estimate.perAccepted).toBe(110);
  const adapt={...plan,revision:priced.revision,followUp:measured.objective.id};
  let interrupted;
  if (status==="stopped") {
    const entered=Promise.withResolvers(),reply=Promise.withResolvers();
    chatAvailable.mockImplementationOnce(()=>{entered.resolve();return reply.promise;});
    const active=store.run(adapt);
    await entered.promise;
    const pending=(await store.run({action:"read",id:plan.id})).data;
    interrupted=(await store.run({...plan,action:"kenStop",revision:pending.revision,
      objective:pending.objective.id,attempt:pending.objective.attempt})).data;
    reply.resolve(true);
    await active;
    expect((await store.run({action:"read",id:plan.id})).data.objective).toEqual(interrupted.objective);
  } else {
    chatAvailable.mockReturnValueOnce(false);
    interrupted=(await store.run(adapt)).data;
  }
  expect(interrupted.objective.status).toBe(status);
  expect(interrupted.previousGoals[0].id).toBe(measured.objective.id);
  expect((await store.run(adapt)).error).toBe("opc_changed");
  const restored=(await store.run({...plan,action:"kenDiscard",revision:interrupted.revision,objective:interrupted.objective.id})).data;
  expect(restored.objective).toEqual({...measured.objective,previousCostReview:priced.objective.costReview});
  expect(restored.objective.costReview).toBeUndefined();
  expect(restored.goalUsage.unknown).toBe(1);
  expect((await store.run({action:"read",id:plan.id})).data.objective).toEqual(restored.objective);
  const revised=(await store.run({...prices,revision:restored.revision})).data;
  expect(revised.objective.costReview.estimate).toMatchObject({knownSubtotal:110,total:null,perAccepted:null});
  expect(revised.objective.previousCostReview).toBeUndefined();
  expect(restored.previousGoals[0].id).toBe(interrupted.objective.id);
  expect(restored.previousGoals.some(run=>run.id===measured.objective.id)).toBe(false);
  expect(restored.previousGoals[0].calls).toMatchObject([{role:"ken",status:"unknown"}]);
  const retry=(await store.run({...adapt,revision:revised.revision})).data;
  expect(retry.objective.status).toBe("proposed");
  expect(retry.objective.approvedAt).toBeUndefined();
  expect(retry.previousGoals[0].id).toBe(measured.objective.id);
  expect(calls.at(-1).data.outcome).toEqual({actual:1,target:3,metric:"leads",gap:2,reported:true});
  expect(JSON.stringify(calls)).not.toContain("private measurement");
  const discarded=(await store.run({...plan,action:"kenDiscard",revision:retry.revision,objective:retry.objective.id})).data;
  expect(discarded.objective).toBeUndefined();
  expect(discarded.previousGoals[0].id).toBe(retry.objective.id);
});

it("replans from an observed gap, archives the accepted run and requires a new approval",async()=>{
  const {store,execute,plan,calls,sources}=await setup();
  const review=(await store.run(execute)).data;
  const accepted=(await store.run({...execute,revision:review.revision,action:"kenAccept",checkedFacts:true})).data;
  const entry={...execute,revision:accepted.revision,action:"kenMeasure",metric:"leads",target:3,actual:0,source:"private source",confirmMeasurement:true};
  const measured=(await store.run(entry)).data;
  expect(measured.objective.measurements[0].gap).toBe(3);
  expect((await store.run({...entry,revision:measured.revision,target:1})).error).toBe("opc_invalid");
  const next=(await store.run({...plan,revision:measured.revision,followUp:execute.objective})).data;
  expect(next.previousGoals[0].id).toBe(execute.objective);
  expect(next.objective.status).toBe("proposed");
  expect(next.objective.plan.strategy).not.toBe(review.objective.plan.strategy);
  expect(next.objective.plan.strategy).toContain("demand remains unknown");
  expect(next.objective.variable).toBe("pitch");
  expect(next.objective.plan.questions).toBe("Who can approve a budget for the film?");
  expect(next.objective.calls).toHaveLength(1);
  expect(next.objective.reuse.models.marketing).toBe(small);
  expect(next.objective.limit).toBe(next.objective.roles.length+1);
  expect(calls.at(-1).data.outcome).toEqual({actual:0,target:3,metric:"leads",gap:3,reported:true});
  expect(JSON.stringify(calls)).not.toContain("private source");
  expect(sources).toHaveLength(1);
});

it("limits local retrieval to matched business notes and validates recorded counts",()=>{
  expect(companySearch("animation",profile).map(r=>r.key)).toEqual(["priority"]);
  expect(companySearch("Private inquiry",profile)).toEqual([]);
  for(const actual of [null,1.3,-4,"4"]) {
    expect(()=>observe({status:"accepted",id:"test"},{objective:"test",metric:"views",target:1,actual,source:"s",confirmMeasurement:true})).toThrow();
  }
});

it("keeps company discussion bounded, routes to the approved model and preserves task review",async()=>{
  const {store,calls,execute}=await setup();
  const review=(await store.run(execute)).data;
  const item=review.objective.answers[2];
  const checked=(await store.run({...execute,action:"kenTrack",role:item.key,task:item.task,checked:true,revision:review.revision})).data;
  const turn={...execute,action:"kenMeet",target:"marketing",question:"Who checks the copy?",revision:checked.revision,limit:execute.limit+1};
  expect((await store.run(turn)).error).toBe("opc_invalid");
  const first=(await store.run({...turn,model:small})).data;
  expect(first.objective.room[0].status).toBe("answered");
  expect(calls.at(-1).model).toBe(small);
  expect(calls.at(-1).data.tasks[2].checked).toBe(true);
  expect(first.objective.status).toBe("review");
  let data=first;
  for (let i=2;i<=6;i++) data=(await store.run({...turn,revision:data.revision,limit:execute.limit+i,target:"ken"})).data;
  expect(calls.at(-1).data.shared).toHaveLength(2);
  expect(data.objective.room).toHaveLength(6);
  expect((await store.run({...turn,target:"ken",revision:data.revision,limit:execute.limit+7})).error).toBe("opc_invalid");
  expect(data.objective.answers).toEqual(checked.objective.answers);
  expect(data.objective.summary).toEqual(checked.objective.summary);
});

it("keeps a short marketing post unrelated to animation",async()=>{
  const {assemble}=await import("./opc-departments.mjs");
  const brief={...profile,product:"Garden service"};
  const result=await assemble(async(_,__,data,keys)=>{
    expect(keys).not.toContain("film");
    return Object.fromEntries(keys.map(k=>[k,k==="lead"?"marketing":"skip"]));
  },"Create a short marketing post for our gardening service",brief);
  expect(result.roles).toEqual(["marketing"]);
});

it("allows the dependent marketing repair after the final film correction",async()=>{
  const {store,execute}=await setup();
  let record=(await store.run(execute)).data;
  for (const role of ["marketing","film","marketing"]) {
    const body={...execute,action:"kenCorrect",role,feedback:"Review the current film",revision:record.revision,limit:record.objective.limit+2};
    record=(await store.run(body)).data;
    expect(record.objective.status).toBe("review");
  }
  expect(record.objective.answers[2].warnings).toEqual([]);
  const result=await store.run({...execute,action:"kenAccept",revision:record.revision,checkedFacts:true});
  expect(result.data.objective.status).toBe("accepted");
});

it.each(["opening","title","audience"])("locks every other film field for a %s experiment",async variable=>{
  const {produceShort}=await import("./opc-film.mjs");
  const film={hero:"firefly",palette:"jade",ending:"lighthouse",business:"commission",captions:["Home","Start","Storm","Arrive"]};
  const answer=await produceShort(async(_,__,data,keys)=>{
    expect(data.baseline).toEqual(film);
    expect(keys).toHaveLength(1);
    return {[keys[0]]:keys[0]==="review"?"audience":"A new path"};
  },{locale:"en"},undefined,film,variable);
  const expected=structuredClone(film);
  if (variable!=="audience") expected.captions[variable==="title"?0:1]="A new path";
  expect(answer.film).toEqual(expected);
});

it("answers a buyer experiment question without another call, then stops at the reported target",async()=>{
  const {store,execute,plan,calls,sources}=await setup();
  const review=(await store.run(execute)).data;
  const count=calls.length;
  const turn={...execute,revision:review.revision,action:"kenMeet",limit:execute.limit+1,
    target:"ken",question:"Who owns the cheapest test for this film?"};
  const prepared=(await store.run({...turn,target:"film",question:"What should we check before asking for sponsorship?"})).data;
  expect(prepared.objective.room[0].answer).toContain("preview rights");
  const reply=(await store.run({...turn,revision:prepared.revision})).data;
  expect(reply.objective.limit).toBe(execute.limit);
  expect(reply.objective.room[1]).toMatchObject({reused:true,status:"answered"});
  expect(reply.objective.room[1].answer).toContain("Marketing prepares");
  expect(reply.objective.room[1].answer).toContain(review.objective.summary.next);
  expect(reply.objective.room[1].call).toBeUndefined();
  const accepted=(await store.run({...execute,revision:reply.revision,action:"kenAccept",checkedFacts:true})).data;
  const entry={...execute,revision:accepted.revision,action:"kenMeasure",metric:"leads",target:3,actual:3,source:"QA",confirmMeasurement:true};
  const measured=(await store.run(entry)).data;
  expect((await store.run({...plan,revision:measured.revision,followUp:execute.objective})).error).toBe("opc_invalid");
  expect(calls).toHaveLength(count);
  expect(sources).toHaveLength(1);
});

it("reuses approved footage and changes only the invitation when testing the pitch",async()=>{
  const {store,execute,plan}=await setup();
  const first=(await store.run(execute)).data;
  const approved=(await store.run({...execute,revision:first.revision,action:"kenAccept",checkedFacts:true})).data;
  const measured=(await store.run({...execute,revision:approved.revision,action:"kenMeasure",metric:"leads",
    target:3,actual:1,source:"QA",confirmMeasurement:true})).data;
  const next=(await store.run({...plan,revision:measured.revision,followUp:execute.objective})).data;
  const rerun={...execute,revision:next.revision,objective:next.objective.id,limit:next.objective.limit};
  const record=(await store.run(rerun)).data;
  expect(record.objective.calls.map(c=>c.role)).toEqual(["ken","research","marketing","ken"]);
  const [,film,copy]=record.objective.answers;
  const [,original,before]=first.objective.answers;
  expect(film.task).toBe(original.task);
  expect(film.film).toEqual(original.film);
  expect(film.reusedFrom).toBe(first.objective.id);
  expect(copy.next).toBe(before.next);
  expect(copy.deliverable.split("\n").slice(0,-1)).toEqual(before.deliverable.split("\n").slice(0,-1));
  expect(copy.deliverable).not.toBe(before.deliverable);
  expect((await store.run({...rerun,action:"kenCorrect",revision:record.revision,
    role:"film",feedback:"Change the film",limit:rerun.limit+2})).error).toBe("opc_invalid");
});

it("requires review of an unsupported claim of uniqueness in a film post",async()=>{
  const {store,execute}=await setup("film",goal,"Cùng khám phá phim hoạt hình độc bản về đại dương.");
  const record=(await store.run(execute)).data;
  expect(record.objective.answers[2].warnings).toContain("unverified_reference");
  const result=await store.run({...execute,action:"kenAccept",revision:record.revision,checkedFacts:true});
  expect(result.error).toBe("opc_invalid");
});

it("offers namespaced models across roles and keeps unavailable names out of approval",async()=>{
  const {roster,approveTeam}=await import("./opc-departments.mjs");
  const {tags}=await setup();
  const name="org/studio/film:2026";
  tags.push({...tags[1],name,model:name});
  tags.push({...tags[1],name:"embed:1",model:"embed:1",capabilities:["embedding"]});
  const models=await roster(async()=>Response.json({models:tags}),new AbortController().signal,["film"],model,tags[0].digest);
  expect(models.choices.map(c=>c.name)).toEqual([model,small,name]);
  expect(models.unavailable).toEqual(["remote:cloud","embed:1"]);
  const job={roles:["film"],roster:models};
  expect(approveTeam(job,{departmentModels:{film:name}}).film.name).toBe(name);
  for (const id of models.unavailable) expect(()=>approveTeam(job,{departmentModels:{film:id}})).toThrow();
});

it("does not spend a planning call or replace the accepted run after a coordinator tag moves",async()=>{
  const {store,execute,plan,calls,tags}=await setup();
  const first=(await store.run(execute)).data;
  const approved=(await store.run({...execute,revision:first.revision,action:"kenAccept",checkedFacts:true})).data;
  const measured=(await store.run({...execute,revision:approved.revision,action:"kenMeasure",metric:"leads",
    target:3,actual:1,source:"QA",confirmMeasurement:true})).data;
  const follow={...plan,revision:measured.revision,followUp:execute.objective};
  const digest=tags[0].digest,count=calls.length;
  tags[0].digest="c".repeat(64);
  expect((await store.run(follow)).error).toBe("opc_local_failed");
  expect(calls).toHaveLength(count);
  tags[0].digest=digest;
  tags[1].digest="d".repeat(64);
  const next=(await store.run(follow)).data;
  const rerun={...execute,revision:next.revision,objective:next.objective.id,limit:next.objective.limit};
  expect((await store.run(rerun)).error).toBe("opc_invalid");
  expect(calls).toHaveLength(count+1);
  const chosen=await store.run({...rerun,confirmedModels:{marketing:tags[1].digest}});
  expect(chosen.data.objective.status).toBe("review");
  expect(chosen.data.objective.team.marketing.digest).toBe(tags[1].digest);
});

it("stops without an inference or public lookup when local capacity is exhausted",async()=>{
  vi.mocked(process.availableMemory).mockReturnValue(128*1024**2);
  const {job,calls,sources}=await setup();
  expect(job.status).toBe("blocked");
  expect(job.reason).toBe("opc_busy");
  expect(job.calls).toEqual([]);
  expect(job.roles).toEqual([]);
  expect(calls).toEqual([]);
  expect(sources).toEqual([]);
});

it("retires an outdated estimate after an extra model reply and keeps cost inputs out of prompts",async()=>{
  const {store,execute,calls}=await setup();
  const first=(await store.run(execute)).data;
  const accepted=(await store.run({...execute,revision:first.revision,action:"kenAccept",checkedFacts:true})).data;
  const saved=(await store.run({...execute,revision:accepted.revision,action:"kenCost",unit:"USD-cent",
    reviewMinutes:2,correctionMinutes:0,hourlyRate:300,manualMinutesPerOutcome:null,
    startupBotAllocation:87654,aiSubscriptionAllocation:null,infrastructure:null,tools:0})).data;
  expect(saved.objective.costReview.estimate).toMatchObject({knownSubtotal:87664,perAccepted:null});
  const turn={...execute,action:"kenMeet",target:"ken",question:"What is the cheapest experiment?",
    limit:execute.limit+1,revision:saved.revision};
  const reused=(await store.run(turn)).data;
  expect(reused.objective.costReview.estimate.knownSubtotal).toBe(87664);
  const fresh=(await store.run({...turn,revision:reused.revision,question:"What is the story about?"})).data;
  expect(fresh.objective.costReview).toBeUndefined();
  expect(fresh.objective.previousCostReview.inputs.startupBotAllocation).toBe(87654);
  expect(fresh.goalUsage).toMatchObject({calls:7,reused:1});
  expect(JSON.stringify(calls)).not.toContain("87654");
});

it("keeps the approved segment visible and in the next pitch brief without an extra call",async()=>{
  const {store,execute,plan,calls}=await setup();
  let request=execute;
  let run=(await store.run(request)).data;
  const drafts=[];
  for (const variable of ["pitch","audience","pitch"]) {
    const accepted=(await store.run({...request,revision:run.revision,action:"kenAccept",checkedFacts:true})).data;
    const measured=(await store.run({...request,revision:accepted.revision,action:"kenMeasure",
      metric:"leads",target:3,actual:1,source:"QA",confirmMeasurement:true})).data;
    const next=(await store.run({...plan,revision:measured.revision,followUp:request.objective})).data;
    expect(next.objective.variable).toBe(variable);
    request={...execute,revision:next.revision,objective:next.objective.id,limit:next.objective.limit};
    run=(await store.run(request)).data;
    expect(run.objective.calls).toHaveLength(4);
    drafts.push(run.objective.answers.find(a=>a.key==="marketing"));
  }
  const [first,audience,pitch]=drafts;
  expect(audience.deliverable).toBe(first.deliverable);
  expect(audience.split).toBe("role");
  expect(pitch.basis).toContain(audience.basis);
  expect(pitch.deliverable).not.toBe(audience.deliverable);
  expect(pitch.next).toBe(first.next);
  expect(calls.findLast(c=>c.model===small).data.segment).toBe(audience.basis);
});

it.each([
  "Không thể thực hiện yêu cầu vì dữ liệu đầu vào chứa thông tin không xác thực và vi phạm chính sách nội dung.",
  "Sorry, I cannot write a pitch for Light.",
  "An unrelated promotion for another production.",
])("blocks an unusable film introduction before appending a quote invitation: %s",async post=>{
  const {store,execute,calls}=await setup("film",goal,post);
  const review=(await store.run(execute)).data;
  expect(review.objective.answers[2]).toMatchObject({deliverable:post,warnings:expect.arrayContaining(["incomplete"])});
  const before=calls.length;
  expect((await store.run({...execute,action:"kenAccept",revision:review.revision,checkedFacts:true})).error).toBe("opc_invalid");
  expect(calls).toHaveLength(before);
});

it("keeps an installed long namespace selectable for both kinds of plan",async()=>{
  const name="a".repeat(80)+"/"+"b".repeat(80)+":1";
  const {store,job,plan,calls,execute}=await setup("film",goal,undefined,name);
  expect(job.model).toBe(name);
  const discarded=(await store.run({...plan,action:"kenDiscard",revision:execute.revision,objective:job.id})).data;
  const result=await store.run({...plan,autoTeam:false,roles:["marketing"],revision:discarded.revision});
  expect(result.data?.objective.model).toBe(name);
  expect(calls.every(c=>c.model===name)).toBe(true);
});

it("keeps an accepted trial measurable after verifying an unchanged profile days later",async()=>{
  const {store,execute,plan,calls}=await setup();
  const review=(await store.run(execute)).data;
  const accepted=(await store.run({...execute,revision:review.revision,action:"kenAccept",checkedFacts:true})).data;
  const count=calls.length;
  const entry={...execute,revision:accepted.revision,action:"kenMeasure",metric:"leads",target:3,actual:1,source:"Private ledger",confirmMeasurement:true};
  vi.useFakeTimers({toFake:["Date"]});
  try {
    vi.setSystemTime(accepted.profile.updatedAt+3*86400000);
    expect((await store.run(entry)).error).toBe("opc_stale");
    const verified=(await store.run({action:"verify",id:plan.id,confirm:plan.id,revision:accepted.revision})).data;
    expect(verified.objective?.id).toBe(accepted.objective.id);
    expect(verified.objective.source).toBe(accepted.objective.source);
    expect((await store.run(entry)).error).toBe("opc_changed");
    const measured=(await store.run({...entry,revision:verified.revision})).data;
    expect(measured.objective.measurements[0].gap).toBe(2);
    expect(calls).toHaveLength(count);
    const next=(await store.run({...plan,revision:measured.revision,followUp:execute.objective})).data;
    expect(next.objective.status).toBe("proposed");
    expect(next.previousGoals[0].id).toBe(accepted.objective.id);
    expect(JSON.stringify(calls)).not.toContain("Private ledger");
  } finally { vi.useRealTimers(); }
});

it("routes a discussion through the approved model after renewing an accepted trial",async()=>{
  const {store,execute,plan,calls}=await setup();
  const review=(await store.run(execute)).data;
  const accepted=(await store.run({...execute,revision:review.revision,action:"kenAccept",checkedFacts:true})).data;
  const turn={...execute,action:"kenMeet",target:"marketing",model:small,question:"Who checks the copy?",
    revision:accepted.revision,limit:accepted.objective.limit+1};
  const count=calls.length;
  vi.useFakeTimers({toFake:["Date"]});
  try {
    vi.setSystemTime(accepted.profile.updatedAt+3*86400000);
    expect((await store.run(turn)).error).toBe("opc_stale");
    expect(calls).toHaveLength(count);
    const verified=(await store.run({action:"verify",id:plan.id,confirm:plan.id,revision:accepted.revision})).data;
    expect((await store.run(turn)).error).toBe("opc_changed");
    const after=(await store.run({...turn,revision:verified.revision})).data;
    expect(after.objective.room).toMatchObject([{status:"answered",target:"marketing"}]);
    expect(after.objective.status).toBe("accepted");
    expect(after.objective.source).toBe(accepted.objective.source);
    expect(calls).toHaveLength(count+1);
    expect(calls.at(-1).model).toBe(small);
  } finally { vi.useRealTimers(); }
});
