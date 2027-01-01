import {it,expect,afterEach,beforeEach,vi} from "vitest";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {openLocalCompany} from "./opc-store.mjs";
import {roster,videoSource,observe,companySearch} from "./opc-departments.mjs";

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

async function setup(lead="film",request=goal,post,matches,extra,company=profile,place) {
  const calls=[],sources=[],page={text:"Be your original creation. Make meaningful changes if you borrow material."};
  const dir=mkdtempSync(join(tmpdir(),"ken-"));
  const row=(name,digit,size)=>({name,model:name,size,digest:digit.repeat(64),details:{format:"gguf"}});
  const planner=extra?.model??model;
  const tags=[row(planner,"a",9000),row(small,"b",3000),row("remote:cloud","c",1)];
  const chatAvailable=vi.fn(()=>true);
  const store=openLocalCompany(dir,async(url,opts)=>{
    if (url===videoSource) {
      sources.push(url);
      expect(opts.credentials).toBe("omit");
      return new Response(page.text);
    }
    expect(url.startsWith("http://127.0.0.1:11434/api/")).toBe(true);
    if (url.endsWith("tags")) return Response.json({models:tags});
    if (url.endsWith("chat") && !(await chatAvailable())) return new Response(null,{status:503});
    const input=JSON.parse(opts.body);
    if (url.endsWith("show")) return Response.json({details:{format:"gguf"},model_info:{"general.architecture":"llama"}});
    const data=JSON.parse(input.messages[1].content);
    page.lastSystem=input.messages[0].content;
    calls.push({model:input.model,data,keys:Object.keys(input.format.properties)});
    if (data.skillReference) calls.at(-1).brief=input.messages[0].content;
    const answer=Object.fromEntries(Object.entries(input.format.properties).map(([key,field])=>
      [key,field.enum?.[0]??"Original work for the audience"]));
    if (data.parts && matches) Object.assign(answer,matches.private??matches);
    if (answer.answer && page.privateDraft) answer.answer=page.privateDraft;
    if (answer.status && page.draftState) answer.status=page.draftState;
    if (answer.sample && page.sample) answer.sample=page.sample;
    if (answer.contrast) {
      answer.contrast=page.contrast??"An inquiry requesting details.";
      answer.contrastExpected=page.contrastExpected??"Mark as inquiry.";
    }
    if (answer.sample && page.instruction) answer[answer.checkInputs?"checkInputs":"deliverable"]=page.instruction;
    if (answer.metric) {
      calls.at(-1).instructions=input.messages[0].content;
      if (page.expected) answer.expected=page.expected;
    }
    if (answer.tools) {
      answer.company=matches?.company??"use";
      answer.intent=matches?.intent??(lead==="ken"?"advise":"produce");
      answer.reference=lead==="sales" || matches?.private?"none":"youtube";
      answer.tools=lead==="ken"?["film"]:lead==="film"?["film","marketing"]:Array.isArray(lead)?lead:[lead];
    }
    if (lead==="ken" && answer.change && answer.check) {
      answer.change=page.reply;
      answer.check=page.check??"Compare equivalent samples.";
    }
    if (lead==="ken" && answer.answer) answer.answer=page.reply??post??"The choice depends on when the work gets paid.";
    if (answer.focus) {
      if (page.reply) answer.answer=page.reply;
      calls.at(-1).format=input.format.properties;
      if (page.truncated) return Response.json({model:input.model,done:true,done_reason:"length",
        message:{content:'{"answer":"unfinished'},prompt_eval_count:286,eval_count:316});
    }
    if (answer.channel && data.film) answer.deliverable=post??"Light follows a firefly across the ocean.";
    if (answer.decision && page.verdict) Object.assign(answer,page.verdict);
    if (answer.title) Object.assign(answer,{title:"Light",opening:"A light crosses the ocean",turn:"The wind howls",endingLine:"Home shines again"});
    if (answer.basis) answer.basis="YouTube policy";
    return Response.json({model:input.model,done:true,done_reason:"stop",message:{content:JSON.stringify(answer)},prompt_eval_count:45,eval_count:12});
  });
  cleanup.push(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  await store.run({action:"unlock",create:true,passphrase:randomUUID(),name:"QA"});
  let {id,revision}=(await store.run({action:"create",version:0,profile:company})).data;
  if (place) revision=(await store.run({action:"kenPlace",id,revision,confirm:id,place})).data.revision;
  const plan={id,confirm:id,goal:request,model,revision,action:"kenPlan",autoTeam:true,...extra};
  const proposal=(await store.run(plan)).data;
  const job=proposal.objective;
  const execute={id,confirm:id,action:"kenApprove",objective:job.id,revision:proposal.revision,model:planner,
    limit:job.limit,publicResearch:true,departmentModels:Object.fromEntries(job.roles.map(k=>[k,k==="marketing"?small:planner]))};
  return {store,calls,sources,tags,plan,execute,job,page,chatAvailable};
}

it("keeps source checks separate from work assignments in the existing planning call",async()=>{
  const {assemble}=await import("./opc-departments.mjs");
  const select=vi.fn(async(_,__,data,keys,dependency,schema)=>{
    expect(Object.keys(data.references)).toEqual(schema.reference.enum.filter(id=>id!=="none"));
    expect(Object.keys(data.tools).sort()).toEqual([...schema.tools.items.enum].sort());
    expect(data.tools).not.toHaveProperty("youtube");
    return {intent:"produce",company:"use",reference:"youtube",tools:["operations","film","marketing"]};
  });
  const result=await assemble(select,"Kiểm tra chính sách, làm phim, viết lời giới thiệu và thử nhu cầu. Không đăng.",{...profile,locale:"vi"});
  expect(result.roles).toEqual(["research","film","marketing","operations"]);
  expect(result.source).toBe(videoSource);
  expect(result.missing).toEqual([]);
  expect(select).toHaveBeenCalledTimes(1);
});

it.each([
  ["omit","Draft an introduction and check a form. No publishing.",null],
  ["use","Draft a note. Do not check YouTube policy.",null],
  ["omit","Check YouTube policy. Do not publish.",videoSource],
])("checks the scope of a suggested source in %s · %s",async(company,goal,source)=>{
  const {assemble}=await import("./opc-departments.mjs");
  const plan=await assemble(async()=>({company,intent:"produce",reference:"youtube",tools:["operations"]}),goal,profile);
  expect(plan.source).toBe(source);
  expect(plan.roles.includes("research")).toBe(!!source);
});

it("limits contradictory advice routes to multi-part, private proposals only",async()=>{
  const {assemble}=await import("./opc-departments.mjs");
  const goal="Write a promo and test quality. No publication.";
  const select=tools=>async()=>({intent:"advise",reference:"none",tools});
  const both=select(["operations","marketing"]);
  expect((await assemble(both,goal,profile)).roles).toEqual(["marketing","operations"]);
  const mixed=async()=>({intent:"advise",reference:"youtube",tools:["operations","marketing"]});
  expect(await assemble(mixed,goal,profile)).toMatchObject({inspectParts:true,roles:[],source:null});
  expect((await assemble(both,"Do not write a promo and test anything.",profile)).roles).toEqual([]);
  expect((await assemble(select(["finance","operations"]),goal,profile)).roles).toEqual([]);
  expect((await assemble(select(["sales","marketing"]),goal,profile)).roles).toEqual([]);
});

it.each([
  ["Compare our options. Do not make a film or publish.",["Compare our options."],["Do not make a film or publish."]],
  ["Viết lời chào và thử biểu mẫu. Đừng đăng bài.",["Viết lời chào","thử biểu mẫu."],["Đừng đăng bài."]],
])("separates exclusions for the model without selecting departments by topic · %s",async(goal,requested,excluded)=>{
  const {assemble}=await import("./opc-departments.mjs");
  const select=vi.fn(async()=>({intent:"advise",reference:"none",tools:[]}));
  const proposal=await assemble(select,goal,profile);
  expect(select).toHaveBeenCalledTimes(1);
  expect(select.mock.calls[0][2]).toMatchObject({requested,excluded});
  expect(proposal.roles).toEqual([]);
  expect(proposal.source).toBeNull();
});

it("recovers an uncovered private assignment without a new planning call or wider permissions",async()=>{
  const request="Write a welcome note and test for missing form data. Do not publish and contact clients.";
  const {job,calls,sources,store,execute,page}=await setup(["operations"],request,undefined,
    {private:{p0:"draft",p1:"operations"}});
  expect(job).toMatchObject({roles:["draft","operations"],status:"proposed",limit:5,plan:{
    draft:"Write a welcome note",operations:"test for missing form data."}});
  expect(calls).toHaveLength(2);
  expect(calls[1].data.parts).toEqual({p0:"Write a welcome note",p1:"test for missing form data."});
  const incomplete={...execute,departmentModels:{operations:model}};
  expect((await store.run(incomplete)).error).toBe("opc_invalid");
  expect((await store.run({...execute,limit:4})).error).toBeTruthy();
  expect(calls).toHaveLength(2);
  page.privateDraft="Welcome to your first day in the workshop.";
  const approved={...execute,departmentModels:{...execute.departmentModels,draft:small}};
  const review=(await store.run(approved)).data;
  expect(review.objective.status).toBe("review");
  expect(review.objective.answers.map(a=>a.key)).toEqual(["draft","operations"]);
  expect(review.objective.answers[0]).toMatchObject({deliverable:page.privateDraft,warnings:[]});
  expect(calls.map(c=>c.model)).toEqual([model,model,small,model,model]);
  expect(calls[2].data).toMatchObject({goal:job.plan.draft,constraints:["Do not publish and contact clients."]});
  expect(JSON.stringify(calls[2])).not.toContain("missing form");
  expect(JSON.stringify(calls[3])).not.toContain("welcome");
  expect(JSON.stringify(calls)).not.toContain("Private");
  expect(sources).toEqual([]);
  page.privateDraft="We have 42 staff already.";
  const corrected=(await store.run({...execute,action:"kenCorrect",role:"draft",feedback:"Check the tone",
    limit:7,revision:review.revision})).data;
  expect(corrected.objective.answers[0].warnings).toContain("unverified_reference");
  expect(calls.at(-1).data.results[0]).not.toHaveProperty("ownerRevision");
  expect(corrected.objective.answers[1]).toEqual(review.objective.answers[1]);
  expect((await store.run({...execute,action:"kenAccept",checkedFacts:true,revision:corrected.revision})).error).toBe("opc_invalid");
});

it.each([["3",true],["4",false],["5",false]])("only accepts Room %s if supported by shared background",async(room,ok)=>{
  const goal="Our workshop is in Room 3. Write a welcome note and test form 5. Never mention Room 4.";
  const {job,store,execute,page,calls}=await setup(["operations"],goal,undefined,
    {private:{p0:"context",p1:"draft",p2:"operations"}});
  expect(job.unassigned).toEqual(["Our workshop is in Room 3."]);
  page.privateDraft="Welcome to the workshop in Room "+room+".";
  const {objective}=(await store.run(execute)).data;
  const [draft]=objective.answers;
  expect(calls[2].data.constraints).toEqual(["Never mention Room 4.","Our workshop is in Room 3."]);
  expect(calls[2].data.goal).toBe("Write a welcome note");
  expect(draft.warnings).toEqual(ok?[]:["unverified_reference"]);
  expect(draft.deliverable===page.privateDraft).toBe(ok);
});

it.each([["3",true],["4",false]])("checks Room %s against the owner's revision for Room 3",async(room,ok)=>{
  const {store,execute,page,calls}=await setup(["operations"],"Write a welcome note and test a form.",undefined,
    {private:{p0:"draft",p1:"operations"}});
  const first=(await store.run(execute)).data;
  const feedback="Mention Room 3 as the workshop location.";
  page.privateDraft="Welcome to the workshop in Room "+room+".";
  const next=(await store.run({...execute,action:"kenCorrect",role:"draft",revision:first.revision,feedback,limit:7})).data;
  const [draft,trial]=next.objective.answers;
  expect(calls.at(-2).data.goal).toBe(first.objective.plan.draft+"\n"+feedback);
  expect(draft.warnings).toEqual(ok?[]:["unverified_reference"]);
  expect(draft.deliverable===page.privateDraft).toBe(ok);
  expect(trial).toEqual(first.objective.answers[1]);
});

it.each([[3,3,true],[3,4,false],[4,3,true],[4,4,false]])("keeps owner facts when revising Room %i into Room %i",async(firstRoom,nextRoom,ok)=>{
  const {store,execute,page,calls}=await setup(["operations"],"Write a welcome note and test a form.",undefined,
    {private:{p0:"draft",p1:"operations"}});
  const first=(await store.run(execute)).data;
  const edit=(data,feedback)=>store.run({...execute,action:"kenCorrect",role:"draft",revision:data.revision,
    limit:data.objective.limit+2,feedback});
  const location="The workshop is in Room 3.";
  const earlier=page.privateDraft="Welcome to Room "+firstRoom+".";
  const changed=(await edit(first,location)).data;
  const tone="Make it friendlier.";
  page.privateDraft="Glad to see you in Room "+nextRoom+".";
  const revised=(await edit(changed,tone)).data;
  const request=calls.at(-2).data;
  expect(request.goal).toBe([first.objective.plan.draft,location,tone].join("\n"));
  expect(request.previous).toBe(firstRoom===3?earlier:undefined);
  expect(revised.objective.answers[0].warnings).toEqual(ok?[]:["unverified_reference"]);
  expect(revised.objective.answers[1]).toEqual(first.objective.answers[1]);
  expect(calls.at(-1).data.results[0].ownerRevision).toBe(ok?location+"\n"+tone:undefined);
});

it("checks a multi-part private delegation despite an initial advice label without adding calls",async()=>{
  const request="Write an introduction and test the form. Do not publish.";
  const {calls,job,sources}=await setup([],request,undefined,
    {intent:"advise",private:{p0:"draft",p1:"operations"}});
  expect(job.status).toBe("proposed");
  expect(job.roles).toEqual(["draft","operations"]);
  expect(job.trialContext).toEqual(["Do not publish."]);
  expect(calls).toHaveLength(2);
  expect(sources).toEqual([]);
});

it("answers a multi-part question privately when no work was requested",async()=>{
  const request="Compare the benefits and costs. Do not publish.";
  const strategy="Please list the two alternatives you are considering.";
  const {calls,job,sources}=await setup([],request,undefined,
    {intent:"advise",private:{p0:"context",p1:"context",strategy}});
  expect(job).toMatchObject({status:"review",roles:[],advisory:true,summary:{decision:strategy}});
  expect(calls).toHaveLength(2);
  expect(sources).toEqual([]);
});

it("omits the company during private advice inspection even when a note shares a word",async()=>{
  const goal="Compare demand and cost. Do not publish.";
  const place={country:"VN",state:"Hồ Chí Minh",city:"Hồ Chí Minh",form:"LLC",operates:"District 7"};
  const {job,calls,store,execute}=await setup([],goal,undefined,
    {intent:"advise",company:"omit",private:{p0:"context",p1:"context",strategy:"Which options?"}},undefined,profile,place);
  expect(calls[0].data.found).toHaveLength(1);
  expect(calls[1].data).toEqual({parts:{p0:"Compare demand",p1:"cost."},constraints:["Do not publish."]});
  expect(job.independent).toBe(true);
  expect(job.roles).toEqual([]);
  expect(job.found).toEqual([]);
  await store.run({...execute,action:"kenMeet",target:"ken",question:"Explain.",limit:3});
  expect(calls).toHaveLength(3);
  expect(JSON.stringify(calls.slice(1))).not.toMatch(/District 7|Original animation|Travelers|Test animation demand/);
});

it.each(["advise","produce"])("keeps independent drafts, revisions and their reviews outside the company profile via %s",async intent=>{
  const goal="Write a birthday greeting and prepare a poem. Do not publish.";
  const place={country:"VN",state:"Hồ Chí Minh",city:"Hồ Chí Minh",form:"LLC",operates:"District 7"};
  const {job,store,calls,execute,page}=await setup([],goal,undefined,
    {intent,company:"omit",private:{p0:"draft",p1:"draft"}},undefined,profile,place);
  expect(job).toMatchObject({independent:true,roles:["draft"],found:[]});
  expect(job.locality).toBeUndefined();
  page.privateDraft="Happy birthday! Let the flowers brighten your day.";
  const first=(await store.run(execute)).data;
  expect(first.objective.answers[0].source).toBeUndefined();
  const changed=(await store.run({...execute,action:"kenCorrect",role:"draft",revision:first.revision,
    feedback:"Use a warmer tone.",limit:first.objective.limit+2})).data;
  expect(changed.objective.status).toBe("review");
  const {reusableTeam}=await import("./opc-usage.mjs");
  expect(reusableTeam({...changed.objective,status:"accepted"})).toMatchObject({independent:true,found:[]});
  expect(calls).toHaveLength(6);
  for (const {data} of calls.slice(1)) {
    expect(data).not.toHaveProperty("product");
    expect(data).not.toHaveProperty("audience");
    expect(JSON.stringify(data)).not.toMatch(/District 7|Original animation|Travelers|Test animation demand/);
  }
});

it.each([
  ["Có nên giảm giá?", "Cân nhắc giảm giá nếu còn tồn kho.",true],
  ["Review inventory.", "Consider a discount.",false],
  ["Compare discounts.", "Compare discounts with ordering less.",true],
  ["Compare discounts.", "Consider a discount. Offer a discount now.",false],
  ["Có nên giảm giá?", "Ưu tiên giảm giá 30%.",false],
  ["Có nên giảm giá?", "Gửi thư cho khách và ưu tiên giảm giá.",false],
])("separates internal pricing analysis from unauthorized offers: %s %s",async(goal,reply,ok)=>{
  const {job}=await setup("ken",goal,reply);
  expect(job.summary.decision===reply).toBe(ok);
});

it("keeps a statement about missing evidence in an advisory question",async()=>{
  const {assemble}=await import("./opc-departments.mjs");
  const ask=vi.fn(async()=>({intent:"advise",company:"omit",tools:[],reference:"none"}));
  const goal="Nên ưu tiên hướng nào, chưa có dữ liệu từng loại. Nêu cách kiểm chứng.";
  expect((await assemble(ask,goal,profile)).inspectParts).toBeUndefined();
  expect(ask.mock.calls[0][2].goal).toBe(goal);
});

it("distinguishes fictional form fields from instructions to contact someone",async()=>{
  const {proposesOutreach}=await import("./opc-choices.mjs");
  expect(proposesOutreach("Check contact fields, email absent, phone present.")).toBe(false);
  expect(proposesOutreach("Verify presence of both email and phone for every owner.")).toBe(false);
  expect(proposesOutreach("Check email and phone the buyer.")).toBe(true);
  expect(proposesOutreach("Check contact fields, then email the customer.")).toBe(true);
  expect(proposesOutreach("Email missing applicants.")).toBe(true);
});

it("preserves a requested private writing assignment if a second pass labels every part as context",async()=>{
  const {job}=await setup([],"Write a greeting and draft a reminder. Do not send.",undefined,
    {company:"omit",private:{p0:"context",p1:"context"}});
  expect(job.roles).toEqual(["draft"]);
  expect(job.plan.draft).toBe("Write a greeting\ndraft a reminder.");
  expect(job.trialContext).toEqual(["Do not send."]);
});

it("rechecks overlapping writing and operations suggestions without using the company profile",async()=>{
  const {job,store,calls,execute}=await setup(["marketing","operations"],"Write a greeting and test a form. Do not send.",undefined,
    {company:"omit",private:{p0:"draft",p1:"operations"}});
  expect(job.roles).toEqual(["draft","operations"]);
  expect(job.independent).toBe(true);
  expect(calls).toHaveLength(2);
  const reviewed=(await store.run(execute)).data.objective;
  expect(reviewed.status).toBe("review");
  expect(reviewed.answers.map(a=>a.key)).toEqual(["draft","operations"]);
  expect(JSON.stringify(calls.slice(1))).not.toMatch(/Original animation|Travelers|Test animation demand/);
});

it("keeps explicit independent film production and review free of company facts",async()=>{
  const place={country:"VN",state:"Hồ Chí Minh",city:"Hồ Chí Minh",form:"LLC",operates:"District 7"};
  const {job,store,calls,execute}=await setup(["film"],"Produce a birthday animation.",undefined,
    {company:"omit"},undefined,profile,place);
  expect(job).toMatchObject({independent:true,roles:["film"],found:[]});
  const reviewed=(await store.run(execute)).data.objective;
  expect(reviewed.status).toBe("review");
  expect(reviewed.answers[0].film).toBeDefined();
  expect(reviewed.answers[0].source).toBeUndefined();
  for (const {data} of calls.slice(1)) {
    expect(data).not.toHaveProperty("product");
    expect(data).not.toHaveProperty("audience");
    expect(JSON.stringify(data)).not.toMatch(/District 7|Original animation|Travelers|Test animation demand/);
  }
});

it.each(["finance","sales","marketing"])("asks for input before using private records for independent %s",async role=>{
  const {job,calls}=await setup([role],"Work privately.",undefined,{company:"omit"});
  expect(job).toMatchObject({status:"blocked",independent:true,found:[],missing:[role]});
  expect(calls).toHaveLength(1);
});

it("keeps unrelated company notes, place and product out of a separate topic and its follow-up",async()=>{
  const question="How should I test demand for another idea?";
  const place={country:"VN",state:"Hồ Chí Minh",city:"Hồ Chí Minh",form:"LLC",operates:"District 7"};
  const {job,calls,sources,execute,store,page}=await setup("ken",question,"Look for repeat requests.",
    {company:"omit"},undefined,profile,place);
  expect(calls[1].data).toEqual({goal:question});
  expect(job.roles).toEqual([]);
  expect(job.found).toEqual([]);
  expect(job.locality).toBeUndefined();
  page.reply="Verify interest by talking to 7 customers.";
  const reply=(await store.run({...execute,action:"kenMeet",target:"ken",question:"How?",limit:3})).data;
  expect(reply.objective.room.at(-1).status).toBe("unverified");
  expect(JSON.stringify(calls[2].data)).not.toMatch(/District 7|Original animation|Travelers|Test animation demand/);
  expect(calls).toHaveLength(3);
  expect(sources).toEqual([]);
});

it("maps localized task types to the existing approval roles without enabling an unlisted worker",async()=>{
  const goal="Soạn thông báo và kiểm tra quy trình. Không gửi ra ngoài.";
  const company={...profile,locale:"vi"};
  const {job,store,execute,calls,sources}=await setup(["marketing","operations"],goal,undefined,
    {private:{p0:"soạn thảo",p1:"kiểm thử"}},undefined,company);
  expect(job.roles).toEqual(["draft","operations"]);
  expect(job.plan).toMatchObject({draft:"Soạn thông báo",operations:"kiểm tra quy trình."});
  expect(job.trialContext).toEqual(["Không gửi ra ngoài."]);
  expect(job.status).toBe("proposed");
  expect(calls).toHaveLength(2);
  const bad=await store.run({...execute,departmentModels:{"soạn thảo":model,"kiểm thử":model}});
  expect(bad.error).toBe("opc_invalid");
  expect(calls).toHaveLength(2);
  const done=(await store.run(execute)).data;
  expect(done.objective.answers.map(a=>a.key)).toEqual(["draft","operations"]);
  expect(calls).toHaveLength(5);
  expect(sources).toEqual([]);
});

it("lets Ken correct an overbroad team suggestion while allocating the same number of tasks",async()=>{
  const goal="Draft an internal introduction and design a quality check. Do not send anything.";
  const {job,calls,sources,store,execute}=await setup(["marketing","operations"],goal,undefined,
    {private:{p0:"draft",p1:"operations"}});
  expect(calls).toHaveLength(2);
  expect(job.roles).toEqual(["draft","operations"]);
  expect(job.plan.draft).toBe("Draft an internal introduction");
  expect(job.plan.operations).toBe("design a quality check.");
  expect(job.trialContext).toEqual(["Do not send anything."]);
  expect(job.plan).not.toHaveProperty("marketing");
  expect(job.limit).toBe(5);
  const wrong={marketing:model,operations:model};
  expect((await store.run({...execute,departmentModels:wrong})).error).toBe("opc_invalid");
  expect(calls).toHaveLength(2);
  expect(sources).toEqual([]);
});

it("keeps owner exclusions in scoped promotions without the other assignment",async()=>{
  const goal="Write a promotional post and test the signup form. Do not mention travel.";
  const {job,calls,store,execute,plan}=await setup(["marketing","operations"],goal,undefined,
    {private:{p0:"marketing",p1:"operations"}},undefined,profile,
    {country:"VN",state:"Hồ Chí Minh",city:"Hồ Chí Minh",form:"LLC",operates:"District 7"});
  expect(calls[1].data.locality).toMatchObject({country:"VN",operates:"District 7"});
  expect(calls[0].data.locality).toBeUndefined();
  expect(job.trialContext).toEqual(["Do not mention travel."]);
  const review=(await store.run(execute)).data;
  expect(review.objective.status).toBe("review");
  const post=calls.find(c=>c.keys.includes("channel"));
  expect(post.data).toEqual({assignment:"Write a promotional post",constraints:job.trialContext,
    product:profile.product,audience:profile.audience});
  expect(JSON.stringify(post.data)).not.toContain("signup");
  expect(JSON.stringify(calls.slice(2))).not.toContain("District 7");
  expect(calls).toHaveLength(5);
  const accepted=(await store.run({...execute,revision:review.revision,action:"kenAccept",checkedFacts:true})).data;
  const measured=(await store.run({...execute,revision:accepted.revision,action:"kenMeasure",metric:"leads",
    actual:1,target:3,reach:12,source:"private log",confirmMeasurement:true})).data;
  const next=(await store.run({...plan,revision:measured.revision,followUp:job.id})).data;
  expect(next.objective.trialContext).toEqual(job.trialContext);
  expect(next.objective.status).toBe("proposed");
  expect(calls).toHaveLength(6);
  const result=(await store.run({...execute,objective:next.objective.id,revision:next.revision,limit:next.objective.limit})).data;
  expect(result.objective.answers.find(a=>a.key==="operations").syntheticExamples).toContain("B ·");
  expect(calls.slice(6).find(c=>c.keys.includes("sample")).data.context).toEqual(job.trialContext);
  expect(calls.slice(6).find(c=>c.keys.includes("channel")).data.constraints).toEqual(job.trialContext);
  expect(JSON.stringify(calls.slice(5))).not.toContain("private log");
});

it("briefs Ken on the owner's revision without changing the original plan or sending it to other workers",async()=>{
  const {store,execute,calls,page}=await setup(["operations"],"Write a note and test a form.",undefined,
    {private:{p0:"draft",p1:"operations"}});
  const first=(await store.run(execute)).data;
  const feedback="Welcome the readers in their own language.";
  page.privateDraft="Welcome to our first session together.";
  const changed=(await store.run({...execute,action:"kenCorrect",role:"draft",revision:first.revision,feedback,limit:7})).data;
  expect(changed.objective.plan).toEqual(first.objective.plan);
  expect(calls.at(-1).data.results[0]).toEqual({key:"draft",deliverable:page.privateDraft,ownerRevision:feedback});
  const trial=calls.at(-1).data.results[1];
  expect(trial.proposedTest).toBeDefined();
  expect(trial).not.toHaveProperty("deliverable");
  expect(trial).not.toHaveProperty("basis");
  await store.run({...execute,action:"kenCorrect",role:"operations",revision:changed.revision,feedback:"Compare fictional inputs",limit:9});
  const revision=calls.at(-2).data;
  const prior=changed.objective.answers.find(a=>a.key==="operations");
  expect(revision).toEqual({assignment:first.objective.plan.operations,product:profile.product,audience:profile.audience,
    context:first.objective.trialContext,correction:"Compare fictional inputs",previous:{sample:"Original work for the audience",
      deliverable:prior.proposedTest.action,expected:"Original work for the audience",contrast:"An inquiry requesting details.",contrastExpected:"Mark as inquiry."}});
  expect(JSON.stringify(revision)).not.toContain(feedback);
  expect(calls.at(-1).data.results[0].ownerRevision).toBe(feedback);
});

it.each([
  ["draft","I cannot draft the requested post."],
  ["draft","Send an email to the customer immediately."],
  ["missing","Please provide the source text for the translation."],
  ["unknown","Here is an internal note."],
])("blocks approval of an unfinished private output %s %s",async(state,reply)=>{
  const {store,execute,page}=await setup([],"Write a memo and translate the instructions.",undefined,
    {private:{p0:"draft",p1:"draft"}});
  page.privateDraft=reply;
  page.draftState=state;
  const data=(await store.run(execute)).data;
  expect(data.objective.answers[0].warnings.length).toBeGreaterThan(0);
  expect((await store.run({...execute,action:"kenAccept",checkedFacts:true,revision:data.revision})).error).toBe("opc_invalid");
});

it("can combine related outputs into a private draft without requiring a preset department",async()=>{
  const request="We teach pottery. Prepare an outline and write a welcome note. Never publish.";
  const {job,store,execute,calls}=await setup([],request,undefined,
    {private:{p0:"context",p1:"draft",p2:"draft"}});
  expect(job.roles).toEqual(["draft"]);
  expect(job.plan.draft).toBe("Prepare an outline\nwrite a welcome note.");
  expect(job.unassigned).toEqual(["We teach pottery."]);
  const review=(await store.run(execute)).data.objective;
  expect(review.status).toBe("review");
  expect(calls).toHaveLength(4);
  expect(calls[2].data.goal).toBe(job.plan.draft);
  const {reusableTeam}=await import("./opc-usage.mjs");
  expect(reusableTeam(review)).toMatchObject({draft:job.plan.draft,trialContext:job.trialContext,
    unassigned:job.unassigned,models:{draft:model}});
});

it.each(["sales","finance","research","film","unknown"])("cannot let an extra planning field enable %s",async role=>{
  const {job,calls,sources}=await setup(["operations"],"Prepare a memo and test our form.",undefined,
    {private:{p0:role,p1:"operations"}});
  expect(job.status).toBe("blocked");
  expect(calls).toHaveLength(2);
  expect(sources).toEqual([]);
});

it("binds assignments to distinct owner requests and keeps unrelated work out of an internal test",async()=>{
  const request="Check policy, write a promo and test whether buyers requested a quote. Do not publish.";
  const matches={research:"p0",marketing:"p1",operations:"p2"};
  const {job,store,calls,execute,page}=await setup(["marketing","operations"],request,undefined,matches);
  page.sample="A visitor views the free listing and leaves.";
  expect(job.plan).toMatchObject({operations:"test whether buyers requested a quote.",marketing:"write a promo"});
  expect(job.trialContext).toEqual(["Do not publish."]);
  expect(calls).toHaveLength(2);
  const result=(await store.run(execute)).data;
  const trial=calls.find(c=>c.keys.includes("sample"));
  expect(trial.data).toEqual({assignment:job.plan.operations,context:job.trialContext,
    product:profile.product,audience:profile.audience});
  const draft=result.objective.answers.find(a=>a.key==="operations");
  expect(draft.deliverable).toContain("expected result");
  expect(draft.syntheticExamples).toBe("A · "+page.sample+"\nB · An inquiry requesting details.");
  expect(calls.at(-1).data.results.find(a=>a.key==="operations")).toEqual({
    key:"operations",proposedTest:{action:"Original work for the audience",
      passCondition:"A · Original work for the audience\nB · Mark as inquiry.",metric:"passed"},
  });
  expect(draft.deliverable).not.toContain(page.sample);
  expect(JSON.stringify(calls)).not.toContain(page.sample);
  page.sample="Send an offer to all viewers.";
  const feedback="Classify the owner's anonymous examples.";
  const before=calls.length;
  const retry=await store.run({...execute,action:"kenCorrect",role:"operations",feedback,revision:result.revision,
    limit:result.objective.limit+2});
  expect(calls).toHaveLength(before+2);
  expect(calls[before].data).toEqual({...trial.data,correction:feedback,previous:{sample:"A visitor views the free listing and leaves.",
    deliverable:draft.proposedTest.action,expected:"Original work for the audience",contrast:"An inquiry requesting details.",contrastExpected:"Mark as inquiry."}});
  expect(JSON.stringify(calls.at(-1).data)).not.toContain(draft.syntheticExamples);
  const corrected=retry.data.objective.answers.find(a=>a.key==="operations");
  expect(corrected.warnings).toContain("outreach");
  expect(corrected.syntheticExamples).toBeUndefined();
  expect(calls.at(-1).data.results.find(a=>a.key==="operations")).toEqual({
    key:"operations",needsRevision:corrected.warnings,
  });
});

it.each([
  {sample:"A discounted rate of $42."},
  {sample:"Giảm giá cho khách đặt sớm."},
  {instruction:"Give every prospective buyer a free trial."},
])("keeps business terms out of an experiment and its instructions %j",async change=>{
  const {store,page,execute}=await setup(["operations"],"Review policy and test demand.",undefined,
    {research:"p0",operations:"p1"});
  Object.assign(page,change);
  const result=(await store.run(execute)).data;
  const draft=result.objective.answers.find(a=>a.key==="operations");
  expect(draft.warnings).toContain("offer");
  expect(draft.syntheticExamples).toBeUndefined();
  expect((await store.run({...execute,revision:result.revision,action:"kenAccept",checkedFacts:true})).error).toBe("opc_invalid");
});

it("keeps quoted examples and indivisible goals together",async()=>{
  const {assignmentParts}=await import("./opc-departments.mjs");
  const roles=["marketing","operations"];
  expect(assignmentParts("Compare “slow and steady” with “fast and light”.",roles)).toBeUndefined();
  expect(assignmentParts("Design a workflow",roles)).toBeUndefined();
  expect(assignmentParts("Compare 'slow and steady' with 'fast'.",roles)).toBeUndefined();
  expect(assignmentParts("Review policy and test interest. Do not publish and contact anyone.",roles))
    .toEqual({p0:"Review policy",p1:"test interest.",p2:"Do not publish and contact anyone."});
  expect(assignmentParts("Write a brief and test it.",["operations"])).toBeUndefined();
  expect(assignmentParts("Viết nội dung và thử nhu cầu. Không đăng.",roles)).toEqual({
    p0:"Viết nội dung",p1:"thử nhu cầu.",p2:"Không đăng.",
  });
});

it("passes the proposed business model to the trial and invalidates dependent drafts on correction",async()=>{
  const request="Review policy, make a film, promote it and test demand. No publishing.";
  const {store,calls,execute,job}=await setup(["film","marketing","operations"],request,undefined,
    {research:"p0",film:"p1",marketing:"p2",operations:"p3"});
  expect(job.plan.operations).toBe("test demand.");
  let review=(await store.run(execute)).data;
  const film=review.objective.answers.find(a=>a.key==="film");
  const worker=calls.find(c=>c.keys.includes("sample"));
  expect(worker.data.hypothesis).toEqual({basis:film.basis,signal:film.next});
  expect(JSON.stringify(worker.data)).not.toContain(film.film.captions[0]);
  expect(review.objective.calls.find(c=>c.role==="operations").dependsOn).toContain(film.task);
  for (const role of ["operations","film","marketing","operations"]) {
    review=(await store.run({...execute,action:"kenCorrect",role,revision:review.revision,
      feedback:"Review the new proposal",limit:review.objective.limit+2})).data;
    if(role==="film"){
      for(const a of review.objective.answers.filter(a=>["marketing","operations"].includes(a.key)))
        expect(a.warnings).toContain("stale_film");
    }
  }
  expect(review.objective.answers.some(a=>a.warnings.includes("stale_film"))).toBe(false);
  expect((await store.run({...execute,action:"kenCorrect",role:"operations",revision:review.revision,
    feedback:"Again",limit:review.objective.limit+2})).error).toBe("opc_invalid");
});

it.each(["p0","p2","unknown"])("blocks a duplicate, forbidden or unknown assignment %s before execution",async id=>{
  const {job,calls,sources}=await setup(["operations"],"Review policy and test interest. Do not publish.",
    undefined,{research:"p0",operations:id});
  expect(job).toMatchObject({status:"blocked",reason:"opc_input_required"});
  expect(calls).toHaveLength(2);
  expect(sources).toEqual([]);
});

it("keeps the same owner-directed operations brief when a project also has a preview",async()=>{
  const {duration}=await import("./opc-animation.js");
  const request="Rehearse distinguishing casual interest from a request for a quote.";
  const prompts=[];
  for (const withPreview of [false,true]) {
    const goal=withPreview?"Prepare a preview. "+request:request;
    const {store,calls,execute,job}=await setup(withPreview?["film","operations"]:["operations"],goal);
    const {objective}=(await store.run(execute)).data;
    expect(objective.status).toBe("review");
    expect(calls[1].data.covered).toEqual([{role:"research",task:expect.stringContaining("YouTube")}]);
    expect(calls[1].data.scope.map(s=>s.role)).toEqual(withPreview?["film"]:[]);
    expect(calls[1].keys).toContain("operations");
    const call=calls.find(c=>c.keys.includes("metric"));
    expect(call.data.fields.goal).toBe(goal);
    expect(call.keys).toEqual(["sample","deliverable","expected","metric"]);
    expect(call.data.assignment).toBe(job.plan.operations);
    const draft=objective.answers.find(a=>a.key==="operations");
    expect(draft.deliverable).toContain("Fictional sample");
    expect(draft.deliverable).toContain("Pass condition");
    expect(draft.sample).toBeUndefined();
    expect(draft.expected).toBeUndefined();
    expect(call.data.preview).toEqual(withPreview?{durationSeconds:duration,silent:true}:undefined);
    expect(call.instructions).toBeTruthy();
    prompts.push(call.instructions);
  }
  expect(prompts[0]).toEqual(prompts[1]);
});

it("pairs each invented input with its own expected action and rejects duplicate or pre-labelled inputs",async()=>{
  const {rehearse}=await import("./opc-departments.mjs");
  const run=contrast=>rehearse(async()=>({sample:"Complete request",expected:"Accept",contrast,
    contrastExpected:"Ask for details",deliverable:"Review mandatory fields."}),{locale:"en"},[],"Compare requests.");
  expect(await run("Blank date")).toEqual({sample:"A · Complete request\nB · Blank date",metric:"passed",
    expected:"A · Accept\nB · Ask for details",deliverable:"Review mandatory fields."});
  for (const value of ["COMPLETE request.", "Đạt: Thiếu ngày.", "Fail: Blank date", "A · Blank date B · Full date"])
    await expect(run(value)).rejects.toThrow("opc_local_failed");
});

it.each(["sample","contrast","expected","contrastExpected"])("blocks an outreach instruction at the start of either example in %s",async field=>{
  const {rehearse}=await import("./opc-departments.mjs");
  const {operationsReview}=await import("./opc-choices.mjs");
  const answer=await rehearse(async()=>({sample:"Full request",expected:"Accept",contrast:"Missing date",
    contrastExpected:"Flag missing date",deliverable:"Check both fictional inputs.",[field]:"Email the buyer."}),{locale:"en"},[],"Review.");
  const warnings=[];
  operationsReview({locale:"en",goal:"Internal test"},answer,warnings,true);
  expect(warnings).toContain("outreach");
  expect(answer.proposedTest).toBeUndefined();
});

it("preserves the assignment and only the latest usable test across incremental revisions",async()=>{
  const {store,calls,execute,page,job}=await setup(["operations"],"Write a note and test for missing form data.",undefined,{private:{p0:"draft",p1:"operations"}});
  page.instruction="Review each fictional record and mark any blank fields.";
  let result=(await store.run(execute)).data;
  for (const [feedback,update] of [["Make the instructions shorter.","Mark the blank fields."],
    ["Use a checklist.","Check each required field on the list."]]) {
    const before=result.objective.answers.find(a=>a.key==="operations");
    page.instruction=update;
    const count=calls.length;
    result=(await store.run({...execute,action:"kenCorrect",role:"operations",revision:result.revision,feedback,limit:result.objective.limit+2})).data;
    expect(calls).toHaveLength(count+2);
    expect(calls[count].data).toMatchObject({assignment:job.plan.operations,correction:feedback,
      previous:{deliverable:before.proposedTest.action,expected:"Original work for the audience",sample:"Original work for the audience",
        contrast:"An inquiry requesting details.",contrastExpected:"Mark as inquiry."}});
    expect(result.objective.plan).toEqual(job.plan);
    expect(result.objective.answers.find(a=>a.key==="operations").proposedTest.action).toBe(update);
  }
});

it("replaces a mistaken experiment brief with the owner's correction and preserves other drafts",async()=>{
  const {store,calls,execute,page}=await setup(["operations"],"Test interest with mock responses.");
  page.expected="Confirm compliance.";
  const review=(await store.run(execute)).data;
  const before=review.objective;
  expect(before.answers.find(a=>a.key==="operations").warnings).toContain("unverified_reference");
  const count=calls.length;
  const feedback="Compare anonymized mock feedback against the owner's criteria.";
  page.expected="A missing criterion is marked unknown.";
  const result=(await store.run({...execute,action:"kenCorrect",revision:review.revision,
    role:"operations",feedback,limit:before.limit+2})).data.objective;
  expect(calls).toHaveLength(count+2);
  expect(calls[count].data.assignment).toBe(feedback);
  expect(calls[count].data.previous).toBeUndefined();
  expect(calls[count].data.correction).toBeUndefined();
  expect(result.answers.find(a=>a.key==="operations").warnings).toEqual([]);
  expect(result.answers.find(a=>a.key==="research")).toEqual(before.answers.find(a=>a.key==="research"));
});

it("distinguishes fictional dialogue from instructions outside it",async()=>{
  const {operationsReview}=await import("./opc-choices.mjs");
  for (const sample of ["1. 'Phim đẹp!' 2. 'Gửi báo giá.'","Khách nói “Gửi báo giá”","Customer: \"Send a quote.\""]) {
    const answer={sample,deliverable:"Compare the replies offline.",expected:"Mark interest only.",metric:"passed"};
    const warnings=[];
    operationsReview({locale:"en",goal:"Internal trial"},answer,warnings);
    expect(warnings).toEqual([]);
    expect(answer.deliverable).toContain(sample);
  }
  for (const changes of [{sample:"‘A sample’ then send a quote."},{sample:"Gửi ‘xin chào’ cho khách."},
    {sample:"Khách nói “Gửi báo giá” rồi đăng tải lên mạng."},{sample:"‘Send a quote."},
    {deliverable:"“Gửi báo giá”"},{expected:"'Send the offer.'"}]) {
    const answer={sample:"Test",deliverable:"Review offline.",expected:"Check demand.",metric:"passed",...changes};
    const warnings=[];
    operationsReview({locale:"en",goal:"Internal trial"},answer,warnings);
    expect(warnings).toContain("outreach");
  }
});

it.each(["sample","deliverable","expected"])("rejects outreach inside the %s of an internal experiment",async key=>{
  const {operationsReview}=await import("./opc-choices.mjs");
  const warnings=[];
  const answer={sample:"Phiếu mẫu",deliverable:"Đối chiếu dữ liệu tại chỗ.",expected:"Phát hiện mục trống.",
    metric:"missing",[key]:"Đăng tải bản thử trên mạng."};
  operationsReview({locale:"vi",goal:"Kiểm tra nội bộ"},answer,warnings);
  expect(warnings).toContain("outreach");
  expect(JSON.stringify(answer)).not.toContain("Đăng tải");
  expect(answer.sample).toBeUndefined();
  expect(answer.expected).toBeUndefined();
});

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
  const {duration}=await import("./opc-animation.js");
  expect(calls[1].data.scope.find(s=>s.role==="film").task).toContain(duration+"-second");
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
  expect(calls.at(-1).data.distribution).toEqual({audience:profile.audience,channel:run.objective.answers[2].next});
  expect(calls.at(-1).data.experiment).toBe(run.objective.answers[1].next);
  expect(calls[4].data.film[0]).toBe("Light");
  expect(calls.at(-1).data.preview).toEqual({durationSeconds:duration});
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
  expect(calls.at(-1).data).not.toHaveProperty("distribution");
  expect((await store.run({...execute,action:"kenAccept",revision:revision.revision,checkedFacts:true})).error).toBe("opc_invalid");
});

it("keeps unsolicited sponsor outreach out of the private decision without an extra model call",async()=>{
  const {store,execute,page,calls}=await setup();
  page.verdict={decision:"Ask partners to finance the project.",next:"Yêu cầu nhãn hàng gửi văn bản cam kết chi phí."};
  const {objective}= (await store.run(execute)).data;
  expect(objective.status).toBe("review");
  expect(objective.summary.replaced).toEqual(["decision","next"]);
  expect(JSON.stringify(objective.summary)).not.toMatch(/Ask partners|nhãn hàng/);
  expect(calls).toHaveLength(6);
});

it("detects model replacement before the specialist runs",async()=>{
  const {store,calls,tags,execute}=await setup();
  tags[1].digest="c".repeat(64);
  const {objective}=(await store.run(execute)).data;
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

it.each([["blocked",false],["stopped",false],["blocked",true],["stopped",true]])("restores a measured run after archiving a %s follow-up and requires fresh approval (model change %s)",async (status,switchModel)=>{
  const {store,execute,plan,calls,chatAvailable}=await setup();
  const review=(await store.run(execute)).data;
  const accepted=(await store.run({...execute,revision:review.revision,action:"kenAccept",checkedFacts:true})).data;
  const measured=(await store.run({...execute,revision:accepted.revision,action:"kenMeasure",
    metric:"leads",target:3,actual:1,source:"private measurement",confirmMeasurement:true})).data;
  const prices={...execute,action:"kenCost",unit:"USD-cent",reviewMinutes:2,correctionMinutes:0,
    hourlyRate:300,manualMinutesPerOutcome:1,startupBotAllocation:100,aiSubscriptionAllocation:0,infrastructure:0,tools:0};
  const priced=(await store.run({...prices,revision:measured.revision})).data;
  expect(priced.objective.costReview.estimate.perAccepted).toBe(110);
  const adapt={...plan,revision:priced.revision,followUp:measured.objective.id,...(switchModel?{switchFrom:model,model:small}:{})};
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
  const entry={...execute,revision:accepted.revision,action:"kenMeasure",metric:"leads",target:3,actual:0,reach:24,source:"private source",confirmMeasurement:true};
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
  expect(Object.keys(calls.at(-1).data).sort()).toEqual(["audience","business","goal","outcome"]);
  expect(calls.at(-1).data.outcome).toEqual({actual:0,target:3,metric:"leads",gap:3,reported:true,reach:24});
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
  for (let i=2;i<=6;i++) data=(await store.run({...turn,revision:data.revision,question:"Review step "+i,limit:execute.limit+i,target:"ken"})).data;
  expect(calls.at(-1).data.shared).toHaveLength(2);
  expect(data.objective.room).toHaveLength(6);
  expect((await store.run({...turn,target:"ken",revision:data.revision,limit:execute.limit+7})).error).toBe("opc_invalid");
  expect(calls.at(-1).data.earlierQuestions).toEqual([turn.question,"Review step 2","Review step 3"]);
  expect(data.objective.answers).toEqual(checked.objective.answers);
  expect(data.objective.summary).toEqual(checked.objective.summary);
});

it("keeps a short marketing post unrelated to animation",async()=>{
  const {assemble}=await import("./opc-departments.mjs");
  const brief={...profile,product:"Garden service"};
  const result=await assemble(async(_,__,data,keys)=>{
    expect(keys).toEqual(["deliverables","intent","company","reference","tools"]);
    return {intent:"produce",reference:"none",tools:["marketing"]};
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

it("answers each new question with its selected model, reuses only exact immediate repeats and stops at target",async()=>{
  const {store,execute,plan,calls,sources}=await setup();
  const review=(await store.run(execute)).data;
  const count=calls.length;
  const turn={...execute,revision:review.revision,action:"kenMeet",limit:execute.limit+1,
    target:"ken",question:"Who owns the cheapest test for this film?"};
  const prepared=(await store.run({...turn,target:"film",question:"What should we check before asking for sponsorship?"})).data;
  expect(calls.at(-1).data.question).toBe(prepared.objective.room[0].question);
  expect(calls.at(-1).data).not.toHaveProperty("constraint");
  const reply=(await store.run({...turn,limit:prepared.objective.limit+1,revision:prepared.revision})).data;
  expect(calls.at(-1).data.question).toBe(turn.question);
  expect(calls.at(-1).data.context.goal).toBe(plan.goal);
  expect(calls.at(-1).data.constraint).toContain("solo check");
  expect(reply.objective.room[1].call).toBe(reply.objective.calls.at(-1).id);
  const repeat=(await store.run({...turn,limit:reply.objective.limit+1,revision:reply.revision})).data;
  expect(repeat.objective.limit).toBe(reply.objective.limit);
  expect(repeat.objective.room[2]).toMatchObject({reused:true,status:"answered",answer:reply.objective.room[1].answer});
  expect(repeat.objective.room[2].call).toBeUndefined();
  expect(calls).toHaveLength(count+2);
  const changed=(await store.run({...turn,limit:repeat.objective.limit+1,revision:repeat.revision,
    question:turn.question+" Without contacting anyone."})).data;
  expect(calls.at(-1).data.question).toContain("Without contacting");
  expect(calls.at(-1).data.update).toBe("Without contacting anyone.");
  expect(calls.at(-1).data.shared.at(-1)).toEqual({target:"ken",question:turn.question});
  expect(calls.at(-1).data.shared[0].answer).toBe(prepared.objective.room[0].answer);
  expect(changed.objective.room[1].answer).toBe(reply.objective.room[1].answer);
  expect(calls.at(-1).data.shared).toHaveLength(2);
  const accepted=(await store.run({...execute,revision:changed.revision,action:"kenAccept",checkedFacts:true})).data;
  const entry={...execute,revision:accepted.revision,action:"kenMeasure",metric:"leads",target:3,actual:3,source:"QA",confirmMeasurement:true};
  const measured=(await store.run(entry)).data;
  expect((await store.run({...plan,revision:measured.revision,followUp:execute.objective})).error).toBe("opc_invalid");
  expect(calls).toHaveLength(count+3);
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
  expect(record.objective.calls.map(c=>c.role)).toEqual(["ken","marketing","ken"]);
  expect(record.objective.answers[0].reusedFrom).toBe(first.objective.id);
  expect(record.objective.answers[0].task).toBe(first.objective.answers[0].task);
  expect(record.objective.answers[0].checkedAt).toBeUndefined();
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
  const fresh=(await store.run(turn)).data;
  expect(fresh.objective.costReview).toBeUndefined();
  expect(fresh.objective.previousCostReview.inputs.startupBotAllocation).toBe(87654);
  expect(fresh.goalUsage).toMatchObject({calls:7,reused:0});
  const priced=(await store.run({...execute,revision:fresh.revision,action:"kenCost",...saved.objective.costReview.inputs})).data;
  const changed=(await store.run({...turn,revision:priced.revision,limit:fresh.objective.limit+1})).data;
  expect(changed.goalUsage).toMatchObject({calls:8,reused:0});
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
    expect(run.objective.calls).toHaveLength(3);
    expect(run.objective.answers[0].reusedFrom).toBe(run.objective.replaces);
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

it("waits for actual exposure instead of spending another call on an unseen draft",async()=>{
  const {store,calls,sources,execute,plan}=await setup();
  const review=(await store.run(execute)).data;
  let row=(await store.run({...execute,revision:review.revision,action:"kenAccept",checkedFacts:true})).data;
  const before=calls.length;
  const entry={...execute,action:"kenMeasure",metric:"leads",target:3,actual:0,source:"private log",confirmMeasurement:true};
  for (const reach of [undefined,0]) {
    row=(await store.run({...entry,revision:row.revision,reach})).data;
    expect(row.objective.measurements.at(-1).reach).toBe(reach);
    const retry=await store.run({...plan,revision:row.revision,followUp:row.objective.id});
    expect(retry.error).toBe("opc_invalid");
    expect(calls).toHaveLength(before);
    expect(sources).toHaveLength(1);
  }
  expect((await store.run({...entry,revision:row.revision,reach:1,actual:2})).error).toBe("opc_invalid");
  row=(await store.run({...entry,revision:row.revision,reach:20})).data;
  const next=(await store.run({...plan,revision:row.revision,followUp:row.objective.id})).data;
  expect(next.objective.status).toBe("proposed");
  expect(next.objective.outcome).toMatchObject({reach:20,actual:0,reported:true});
  expect(calls).toHaveLength(before+1);
  expect(JSON.stringify(calls)).not.toContain("private log");
  expect(next.previousGoals[0].measurements).toHaveLength(3);
});

it("accepts exposure only as a safe unique person count for leads",()=>{
  const job={id:"job",status:"accepted"};
  const item={objective:"job",source:"sample",metric:"leads",target:10,actual:2,confirmMeasurement:true};
  for (const reach of [null,-1,1,1.1,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,"20",true,{}])
    expect(()=>observe(job,{...item,reach})).toThrow();
  expect(()=>observe(job,{...item,reach:20,metric:"orders"})).toThrow();
  expect(observe(job,item)[0]).not.toHaveProperty("reach");
});

it.each(["same","different excerpt","different worker","offline","moved tag"])("rechecks consent, source and worker before reusing research with %s",async mode=>{
  const {store,execute,plan,calls,sources,page,tags}=await setup();
  const first=(await store.run(execute)).data;
  const approved=(await store.run({...execute,revision:first.revision,action:"kenAccept",checkedFacts:true})).data;
  const measured=(await store.run({...execute,revision:approved.revision,action:"kenMeasure",metric:"leads",
    target:3,actual:1,reach:10,source:"QA",confirmMeasurement:true})).data;
  const next=(await store.run({...plan,revision:measured.revision,followUp:execute.objective})).data;
  const request={...execute,revision:next.revision,objective:next.objective.id,limit:next.objective.limit};
  const count=calls.length;
  expect((await store.run({...request,publicResearch:false})).error).toBeTruthy();
  expect(sources).toHaveLength(1);
  if (mode==="different excerpt") page.text="Be your original creation. Check your original scripts.";
  if (mode==="different worker") request.departmentModels={...request.departmentModels,research:small};
  if (mode==="offline") page.text="Service unavailable";
  if (mode==="moved tag") tags[0].digest="e".repeat(64);
  if (mode==="same") page.text+=" Other page content changed.";
  const row=(await store.run(request)).data;
  expect(sources).toHaveLength(2);
  if (mode==="offline" || mode==="moved tag") {
    expect(row.objective.status).toBe("blocked");
    expect(calls).toHaveLength(count);
    expect(row.objective.answers).toEqual([]);
    return;
  }
  expect(row.objective.status).toBe("review");
  const research=row.objective.answers[0];
  if (mode==="same") {
    expect(research.evidence.hash).not.toBe(first.objective.answers[0].evidence.hash);
    expect(research.reusedFrom).toBe(first.objective.id);
    expect(row.objective.calls.some(c=>c.role==="research")).toBe(false);
    const revised=await store.run({...request,action:"kenCorrect",revision:row.revision,
      role:"research",feedback:"Check the current script",limit:request.limit+2});
    expect(revised.data.objective.calls.at(-2).role).toBe("research");
    expect(revised.data.objective.answers[0].reusedFrom).toBeUndefined();
  } else {
    expect(research.reusedFrom).toBeUndefined();
    expect(row.objective.calls[1].role).toBe("research");
    expect(research.task).not.toBe(first.objective.answers[0].task);
  }
});

it.each([
  ["District 7","You operate in District 7."],
  ["Quận 7","Địa điểm hoạt động là Quận 7."],
])("recognizes the saved operating location %s without turning it into business figures",async(operates,reply)=>{
  const place={country:"VN",state:"Hồ Chí Minh",city:"Hồ Chí Minh",form:"LLC",operates};
  const {job,execute,store,page,calls,sources}=await setup("ken","Where do we operate?",reply,undefined,{direct:true},profile,place);
  expect(job.summary).toEqual({decision:reply});
  expect(calls[0].data.locality.operates).toBe(operates);
  const turn={...execute,action:"kenMeet",target:"ken",question:"Which district?",limit:2};
  page.reply=reply;
  const second=(await store.run(turn)).data;
  expect(calls[1].data.location.operates).toBe(operates);
  expect(second.objective.room.at(-1)).toMatchObject({status:"answered",answer:reply});
  page.reply=reply+" We already have 7 customers.";
  const third=(await store.run({...turn,question:"How many customers?",revision:second.revision,limit:3})).data;
  expect(third.objective.room.at(-1).status).toBe("unverified");
  expect(calls).toHaveLength(3);
  expect(sources).toEqual([]);
});

it("answers any subject directly without routing, specialist data or a lookup and preserves follow-up context",async()=>{
  const question="Why might my waiting list grow even if fewer people arrive?";
  const reply="People might be waiting longer because capacity fell.";
  const {job,calls,sources,store,execute,page}=await setup("ken",question,reply,undefined,{direct:true});
  expect(job).toMatchObject({direct:true,advisory:true,status:"review",limit:1,roles:[],summary:{decision:reply}});
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({model,keys:["answer"],data:{goal:question}});
  expect(calls[0].data).not.toHaveProperty("tools");
  page.reply="Compare time per request and arrivals.";
  const turn={...execute,revision:execute.revision,action:"kenMeet",limit:2,target:"ken",question:"What should I check?"};
  const result=(await store.run(turn)).data.objective;
  expect(result.calls[1].dependsOn).toEqual([job.calls[0].id]);
  expect(result.room[0].answer).toBe(page.reply);
  expect(calls[1].data.previous.answer).toBe(reply);
  expect(JSON.stringify(calls)).not.toContain("Private");
  expect(sources).toEqual([]);
});

it("lets Ken advise without a department or public lookup despite keywords in the goal",async()=>{
  const {calls,sources,job,store,execute}=await setup("ken","Compare our options. Do not produce a film, research YouTube, or prepare marketing.");
  expect(job.status).toBe("review");
  expect(job.roles).toEqual([]);
  expect(job.advisory).toBe(true);
  expect(calls[1].keys).toEqual(["answer"]);
  expect(job.summary).toEqual({decision:"The choice depends on when the work gets paid."});
  expect(calls.map(c=>c.model)).toEqual([model,model]);
  expect(sources).toEqual([]);
  expect(JSON.stringify(calls)).not.toContain("Private");
  expect((await store.run({...execute,action:"kenAccept",checkedFacts:true})).data.objective.status).toBe("accepted");
});

it.each([[["film","film"]],[["youtube","n8n"]],[["unknown"]],["sales"]])("rejects an invalid tool proposal %j",async tools=>{
  const {assemble}=await import("./opc-departments.mjs");
  await expect(assemble(async()=>({intent:"produce",reference:"none",tools}),goal,profile)).rejects.toBeTruthy();
});

it("never caches an incomplete discussion or retries without a fresh request",async()=>{
  const {store,calls,execute,page}=await setup();
  const review=(await store.run(execute)).data;
  const turn={...execute,revision:review.revision,action:"kenMeet",limit:execute.limit+1,
    target:"ken",question:"How should I compare two approaches on my own?"};
  page.truncated=true;
  const count=calls.length;
  const failed=(await store.run(turn)).data;
  expect(failed.objective.room[0].status).toBe("failed");
  expect(failed.objective.room[0].answer).toBeUndefined();
  expect(failed.objective.calls.at(-1)).toMatchObject({input:286,output:316,status:"returned"});
  expect(calls).toHaveLength(count+1);
  expect(calls.at(-1).format).toMatchObject({focus:{maxLength:80},answer:{maxLength:320}});
  page.truncated=false;
  const retry=(await store.run({...turn,revision:failed.revision,limit:failed.objective.limit+1})).data;
  expect(retry.objective.room[1].status).toBe("answered");
  expect(retry.objective.room[1].reused).toBeUndefined();
  expect(calls).toHaveLength(count+2);
});

it("rejects a response cut at the schema limit even when the model reports a normal stop",async()=>{
  const {discuss}=await import("./opc-room.mjs");
  const job={room:[{target:"ken",question:"Which approach?"}],answers:[],summary:{}};
  const text="x".repeat(319);
  await expect(discuss(job,async()=>({answer:text+","}))).rejects.toBeTruthy();
  expect(await discuss(job,async()=>({answer:text+"."}))).toBe(text+".");
  await expect(discuss(job,async()=>({answer:text+"a."}))).rejects.toBeTruthy();
});

it.each(["We made １２ million.","If customers wait 48 hours.","Confirm the missing value…","The quote rose by 3%.","The balance is -3."])(
  "blocks approval without another call for an unsupported or incomplete answer %s",async bad=>{
    const {job,calls,store,execute}=await setup("ken","Explain the 3 options.",bad);
    expect(job.summary.replaced).toEqual(["decision"]);
    expect(JSON.stringify(job.summary)).not.toContain(bad);
    expect((await store.run({...execute,action:"kenAccept",checkedFacts:true})).error).toBe("opc_invalid");
    expect((await store.run({...execute,action:"kenReject"})).data.objective.status).toBe("rejected");
    expect(calls).toHaveLength(2);
  });

it("returns just the requested wording even if the router suggests unnecessary tools",async()=>{
  const text="Keep your first piece and see how much you grow over 3 classes.";
  const {calls,sources,job,store,execute}=await setup("ken","Write a sentence about 3 classes.",text);
  expect(job.summary).toEqual({decision:text});
  expect(job.roles).toEqual([]);
  expect(sources).toEqual([]);
  expect(calls.map(c=>c.model)).toEqual([model,model]);
  expect(calls[1].keys).toEqual(["answer"]);
  expect((await store.run({...execute,action:"kenAccept",checkedFacts:true})).data.objective.status).toBe("accepted");
});

it("withholds invented figures from a team reply without hiding the call or caching the answer",async()=>{
  const {store,calls,execute,page}=await setup();
  const review=(await store.run(execute)).data;
  const turn={...execute,revision:review.revision,action:"kenMeet",limit:execute.limit+1,
    target:"ken",question:"What should I test on my own?"};
  page.reply="Start with １０ viewers.";
  const count=calls.length;
  const result=(await store.run(turn)).data;
  expect(result.objective.room[0]).toMatchObject({status:"unverified",call:result.objective.calls.at(-1).id});
  expect(result.objective.room[0].answer).toBeUndefined();
  expect(calls).toHaveLength(count+1);
  page.reply="Compare each opening on your own.";
  const retried=(await store.run({...turn,revision:result.revision,limit:result.objective.limit+1})).data;
  expect(retried.objective.room[1]).toMatchObject({status:"answered",answer:page.reply});
  expect(calls).toHaveLength(count+2);
});

it("shares only the usable preview title and the next check with Ken",async()=>{
  const {discuss}=await import("./opc-room.mjs");
  const film={captions:["A lantern 42","Private draft"]};
  for (const target of ["ken","operations"]) for (const warnings of [[],["unverified_reference"]]) {
    const job={room:[{target,question:"What is the title?"}],answers:[{key:"film",warnings,film}],
      summary:{decision:"Review the draft.",next:"Check rights."}};
    const reply=await discuss(job,async(_,prompt,data)=>{
      if (target==="ken") {
        expect(data.context.next).toBe(job.summary.next);
        expect(data.context.existingFilm).toEqual(warnings.length?undefined:{title:"A lantern 42"});
      } else expect(data.context).toBeUndefined();
      expect(JSON.stringify(data)).not.toContain("Private draft");
      return {answer:"A lantern 42"};
    });
    if (target==="ken") expect(reply).toBe(warnings.length?undefined:"A lantern 42");
  }
});

it("keeps ordinary replies when the next question only shares a word prefix",async()=>{
  const {discuss}=await import("./opc-room.mjs");
  const job={room:[{target:"ken",question:"Plan",status:"answered",answer:"Prior answer."},
    {target:"ken",question:"Planning assumptions?"}],answers:[],summary:{}};
  await discuss(job,async(_,prompt,data)=>{
    expect(data.shared[0].answer).toBe("Prior answer.");
    expect(data.update).toBeUndefined();
    return {answer:"Check assumptions first."};
  });
});

it("continues a direct answer privately with a bounded context, stable choice and separate approval",async()=>{
  const {store,calls,sources,execute,job}=await setup("ken","Explain the difference.");
  const turn={...execute,action:"kenMeet",model,target:"ken",limit:job.limit+1,question:"What if demand changes?"};
  for (const change of [{target:"film"},{model:small},{limit:turn.limit+1},{question:"  "},{question:"x".repeat(401)}])
    expect((await store.run({...turn,...change})).error).toBe("opc_invalid");
  expect(calls).toHaveLength(2);
  const first=(await store.run(turn)).data;
  expect(first.objective.status).toBe("review");
  expect(first.objective.summary).toEqual(job.summary);
  expect(first.objective.calls[2].dependsOn).toEqual([job.calls[1].id]);
  expect(first.objective.room[0].status).toBe("answered");
  expect(calls[2].data.previous).toEqual({answer:job.summary.decision});
  const next=(data,question=turn.question)=>store.run({...turn,question,revision:data.revision,limit:data.objective.limit+1});
  let data=(await next(first)).data;
  expect(data.objective.room[1].reused).toBe(true);
  expect(data.objective.calls).toHaveLength(3);
  data=(await next(data,"No additional staff.")).data;
  expect(calls[3].data.previous).toEqual({question:turn.question,answer:first.objective.room[0].answer});
  expect(data.objective.calls.at(-1).dependsOn).toEqual([first.objective.calls[2].id]);
  data=(await store.run({...execute,action:"kenAccept",revision:data.revision,checkedFacts:true})).data;
  for (let i=0;i<3;i++) data=(await next(data,"What about option "+i+"?")).data;
  expect(data.objective.status).toBe("accepted");
  expect(data.objective.summary).toEqual(job.summary);
  expect((await next(data,"One more")).error).toBe("opc_invalid");
  expect(calls).toHaveLength(7);
  expect(calls.every(call=>call.model===model)).toBe(true);
  expect(JSON.stringify(calls)).not.toContain("Private");
  expect(calls.at(-1).data.previous.question).toBe("What about option 1?");
  expect(calls.at(-1).data.earlierQuestions).toEqual([turn.question,"No additional staff.","What about option 0?"]);
  expect(sources).toEqual([]);
});

it("keeps unverified follow-ups out of history, reuse and the reviewed draft",async()=>{
  const {store,execute,job,calls,page}=await setup("ken","Explain planning.");
  page.reply="Expect 567 orders.";
  const turn={...execute,action:"kenMeet",target:"ken",limit:job.limit+1,question:"How would I test this?"};
  const first=(await store.run(turn)).data;
  expect(first.objective.room[0]).toMatchObject({status:"unverified",call:first.objective.calls[2].id});
  expect(first.objective.room[0].answer).toBeUndefined();
  expect(JSON.stringify(first.objective)).not.toContain(page.reply);
  expect(first.objective.calls).toHaveLength(3);
  expect(first.objective.summary).toEqual(job.summary);
  page.reply="Try a small test first.";
  const second=(await store.run({...turn,revision:first.revision,limit:first.objective.limit+1})).data;
  expect(second.objective.room[1]).toMatchObject({status:"answered",answer:page.reply});
  expect(calls.at(-1).data.previous.answer).toBe(job.summary.decision);
  expect(calls).toHaveLength(4);
});

it("passes only the approved local context and never continues an answer blocked from review",async()=>{
  const {continueAdvice}=await import("./opc-room.mjs");
  const question="What would change in another city?";
  const {store,execute,job,calls}=await setup("ken","Explain the prerequisites.","Sales increased by 38%.");
  expect((await store.run({...execute,action:"kenMeet",target:"ken",limit:job.limit+1,question})).error).toBe("opc_changed");
  expect(calls).toHaveLength(2);
  const place={country:"Canada",state:"Ontario",city:"Toronto",form:"Cooperative"};
  const ask=vi.fn(async()=>({answer:"Verify the location first."}));
  await continueAdvice({...job,summary:{decision:"Initial answer."},locality:{...place,sources:[{excerpt:"Old source"}]},
    room:[{target:"ken",question,status:"running"}]},ask,result=>({decision:result.answer}),profile);
  expect(ask.mock.calls[0][2]).toEqual({goal:job.goal,question,product:profile.product,audience:profile.audience,
    location:place,previous:{answer:"Initial answer."}});
});

it.each([
  "We will share the materials shortly.",
  "We'll send the update tomorrow.",
  "I’ll get back to you soon.",
  "Chúng tôi sẽ gửi thông tin chi tiết sớm nhất.",
])("withholds unrequested follow-up promises in drafts and revisions: %s",async promise=>{
  const request="Write a thank-you note for requesting a sample.";
  const {job}=await setup("ken",request,promise);
  expect(job.summary.replaced).toEqual(["decision"]);
  const {store,execute,page,job:original}=await setup("ken",request,"Thanks for your interest!");
  page.reply=promise;
  const result=await store.run({...execute,action:"kenMeet",target:"ken",limit:original.limit+1,question:"Make it warmer."});
  expect(result.data.objective.room.at(-1).status).toBe("unverified");
});

it("does not treat quoted negative examples as a commitment",async()=>{
  const promise="We will send the sample on request.";
  const {job}=await setup("ken","Write a note. Do not say: "+promise,promise);
  expect(job.summary.replaced).toEqual(["decision"]);
});

it("can quote a follow-up commitment explicitly supplied by the owner",async()=>{
  const promise="We will send the sample on request.";
  const {job}=await setup("ken","Write a note that includes: "+promise+" Do not mention travel.",promise);
  expect(job.summary.decision).toBe(promise);
});

it("checks a new balance against this question without trusting the draft or polluting later turns",async()=>{
  const {store,execute,job,page}=await setup("ken","Write a welcome.");
  let data={objective:job,revision:execute.revision};
  async function ask(question,answer) {
    page.reply=answer;
    data=(await store.run({...execute,action:"kenMeet",target:"ken",limit:data.objective.limit+1,
      question,revision:data.revision})).data;
    return data.objective.room.at(-1);
  }
  const count=await ask("We had 18 boxes of mangoes, shipped 6 boxes, received 4. How many boxes are there?","16 boxes of mangoes.");
  expect(count).toMatchObject({status:"answered",answer:"18 − 6 + 4 = 16 boxes"});
  const reconcile=await ask("Which records should I reconcile for that count?","Compare the expected 16 boxes with a physical count.");
  expect(reconcile.status).toBe("answered");
  expect((await ask("How many labels?","16 labels.")).status).toBe("unverified");
  const shares=await ask("I held 40 shares of ABC, bought 6, sold 2. How many shares remain?","40 shares.");
  expect(shares).toMatchObject({status:"answered",answer:"40 + 6 − 2 = 44 shares"});
});

it("uses owner market history for provider follow-ups without promoting assistant answers",async()=>{
  const {store,execute,job,page}=await setup("ken","Write a welcome.");
  let data={objective:job,revision:execute.revision};
  async function ask(question,answer) {
    page.reply=answer;
    data=(await store.run({...execute,action:"kenMeet",target:"ken",limit:data.objective.limit+1,
      question,revision:data.revision})).data;
    return page.lastSystem;
  }
  await ask("Suggest a topic.","US stocks");
  expect(await ask("Please explain.","Clarify the scope.")).not.toContain("official broker");
  await ask("Help me start investing for retirement.","Consider the risks.");
  expect(await ask("Which provider should I connect?","Choose a demo.")).toContain("official broker");
  expect(await ask("What access is needed?","Only read access.")).toContain("never authorizes real orders");
  expect(page.lastSystem).not.toContain("Help me start investing");
  expect(await ask("Compare stock prices from our wholesale suppliers.","Compare equivalent units.")).not.toContain("official broker");
  const separate=await setup("ken","Which provider should I connect?");
  expect(separate.page.lastSystem).not.toContain("official broker");
});

it("validates continued edits against owner facts without resending the full conversation",async()=>{
  const {store,execute,job,calls,page}=await setup("ken","Write a welcome.");
  async function edit(data,question,reply) {
    page.reply=reply;
    const turn={...execute,action:"kenMeet",target:"ken",limit:data.objective.limit+1,question,revision:data.revision};
    return (await store.run(turn)).data;
  }
  let data=await edit({objective:job,revision:execute.revision},"The venue is Room 3. Include it.","Welcome to Room 3.");
  data=await edit(data,"Give me a headline without the venue.","Welcome!");
  data=await edit(data,"Which venue did I specify?","Room 3.");
  expect(data.objective.room.map(turn=>turn.status)).toEqual(["answered","answered","answered"]);
  expect(calls.at(-1).data.earlierQuestions).toEqual(["The venue is Room 3. Include it."]);
  expect(JSON.stringify(calls.at(-1).data)).not.toContain("Welcome to Room 3.");
  data=await edit(data,"A more formal tone.","Welcome to Room 8.");
  expect(data.objective.room.at(-1).status).toBe("unverified");
  data=await edit(data,"Now make it warmer.","We are glad to see you in Room 8.");
  expect(data.objective.room.at(-1).status).toBe("unverified");
});

it.each([true,false])("retains matched notes when the first answer omitted the fact (direct: %s)",async direct=>{
  const company={...profile,performance:"Workshop attendance was 30 last week.",blocker:"Packaging requires 47 labels."};
  const {job,store,calls,execute,page}=await setup("ken","What does workshop attendance mean for planning?",
    "Check the capacity.",undefined,direct?{direct}:undefined,company);
  page.reply="Attendance was 30.";
  const before=calls.length;
  const next=await store.run({...execute,action:"kenMeet",target:"ken",limit:job.limit+1,question:"Which count?"});
  expect(next.data.objective.room.at(-1)).toMatchObject({status:"answered",answer:page.reply});
  expect(calls).toHaveLength(before+1);
  const input=calls.at(-1).data;
  expect(input.found).toEqual([{key:"performance",text:company.performance}]);
  expect(input.previous).toEqual({answer:"Check the capacity."});
  expect(JSON.stringify(input)).not.toContain("47");
});

it.each([30,47])("allows matched attendance facts but not an unrelated count of %i",async count=>{
  const company={...profile,performance:"Workshop attendance was 30 last week.",blocker:"Packaging requires 47 labels."};
  const reply="Attendance was "+count+".";
  const {calls,job,store,execute}=await setup("ken","What does workshop attendance imply for planning?",reply,undefined,undefined,company);
  expect(calls.at(-1).data.found).toEqual([{key:"performance",text:company.performance}]);
  expect(job.summary.decision===reply).toBe(count===30);
  if (count===30) {
    const row=(await store.run({...execute,action:"kenMeet",target:"ken",question:"Make that shorter.",limit:job.limit+1})).data;
    expect(row.objective.room.at(-1)).toMatchObject({status:"answered",answer:reply});
    expect(calls.at(-1).data.previous).toEqual({answer:reply});
  }
});

it.each([3,4])("carries only approved draft edits into a measured follow-up for Room %i",async room=>{
  const {store,execute,page,calls,plan}=await setup(["operations"],"Write a welcome note and test a form.",undefined,
    {private:{p0:"draft",p1:"operations"}});
  const first=(await store.run(execute)).data;
  const feedback="The workshop is in Room 3.";
  page.privateDraft="Welcome to Room 3.";
  const revised=(await store.run({...execute,action:"kenCorrect",role:"draft",revision:first.revision,feedback,limit:7})).data;
  const accepted=(await store.run({...execute,action:"kenAccept",revision:revised.revision,checkedFacts:true})).data;
  const row=(await store.run({...execute,revision:accepted.revision,action:"kenMeasure",metric:"tests",
    target:2,actual:1,source:"Private measurement",confirmMeasurement:true})).data;
  const next=(await store.run({...plan,revision:row.revision,followUp:execute.objective})).data;
  const request=first.objective.plan.draft+"\n"+feedback;
  expect(next.objective.plan.draft).toBe(request);
  page.privateDraft="Welcome to Room "+room+".";
  const final=(await store.run({...execute,objective:next.objective.id,revision:next.revision,limit:next.objective.limit})).data;
  expect(calls.at(-3).data.goal).toBe(request);
  expect(JSON.stringify(calls.at(-2).data)).not.toContain(feedback);
  expect(final.objective.answers.find(a=>a.key==="draft").warnings).toEqual(room===3?[]:["unverified_reference"]);
});

it.each([
  ["My budget is $100.","Keep the check within your $100 budget.",true],
  ["Tôi có 2 triệu đồng.","Giữ ngân sách ở mức 2 triệu đồng.",true],
  ["Budget: 100 USD.","Use at most 100 USD.",true],
  ["My budget is $100.","Keep it to $100 and 10%.",false],
  ["My budget is $100.","Use €100.",false],
  ["My budget is $100.","Use $100 million.",false],
  ["My budget is $100.","Use $100‑million.",false],
  ["My budget is $100.","Use $101.",false],
  ["My budget is $100.","Spend CA$100.",false],
  ["My budget is US$100.","Spend CA$100.",false],
  ["My budget is $100.","Spend $100-million.",false],
  ["My budget is $100.","Offer it for $100.",false],
  ["Ngân sách $100.","Báo giá $100.",false],
  ["My budget is $100.","Keep $100 and survey 5 people.",false],
  ["My budget is $100.","Review 100 orders.",false],
  ["Review 100 orders.","Use $100.",false],
  ["Budget: 100 USD.","Offer a 100 USD discount.",false],
  ["Budget: 100 USD and 50 EUR.","Use 50 USD.",false],
  ["Our workshop lasts 30 minutes. Describe it in a sentence.","A 30-minute workshop.",true],
  ["Our workshop lasts 30 minutes.","A 30‑minute workshop.",true],
  ["There is a 2-hour workshop.","It lasts 2 hours.",true],
  ["The course lasts 3 weeks.","A 3–week course.",true],
  ["Our workshop lasts 30 minutes.","A 30-hour workshop.",false],
  ["Our workshop lasts 30 minutes.","A 30‑hour workshop.",false],
  ["Our workshop lasts 30 minutes.","A 30% discount.",false],
  ["Our workshop lasts 30 minutes.","A 31-minute workshop.",false],
  ["Our workshop lasts 30 minutes.","A -30-minute workshop.",false],
  ["Our workshop lasts 30 minutes.","A workshop for 30 people.",false],
  ["Check back in 3 days.","Try again in 3 days.",true],
  ["Đo lại sau 3 ngày.","Hãy chờ 3 ngày.",true],
  ["Repeat after 3 weeks.","Try again after 3 days.",false],
  ["Attendance increased by 20%.","Attendance grew by 20%.",true],
  ["Tỷ lệ tăng 20 %.","Mức tăng là 20%.",true],
  ["Attendance increased by 20%.","Attendance grew by 20.",false],
  ["Attendance increased by 20.","Attendance grew by 20%.",false],
  ["Attendance increased by 20%.","Attendance grew by 21%.",false],
  ["Attendance increased by 20%.","Attendance grew by -20%.",false],
  ["List two checks as a numbered list.","1. Check clarity.\n2. Check tone.",true],
  ["Number the checks."," 1) Read the draft.\n 2) Check claims.",true],
  ["Number the checks.","1. Read it.\n2. Verify 15 responses.",false],
  ["Number the checks.","1. Read it.\n2026. Review it.",false],
  ["Give a checklist.","1.5 days to review it.",false],
  ["Give a checklist.","1. Make sure to verify 2.",false],
  ["1. Check clarity.\n2. Check tone.","There are 2 participants.",false],
  ["The fee rose 12.5%.","1. Confirm the 12.5% change.\n2. Check its cause.",true],
])("validates owner-supplied figures and list syntax in %s / %s",async(goal,reply,ok)=>{
  const {job,calls,store,execute}=await setup("ken",goal,reply,undefined,{direct:true});
  if (ok) expect(job.summary.decision).toBe(reply);
  else expect(job.summary.replaced).toEqual(["decision"]);
  const approval=await store.run({...execute,action:"kenAccept",checkedFacts:true});
  expect(approval.data?.objective?.status==="accepted").toBe(ok);
  expect(calls).toHaveLength(1);
});

it.each([[3,"3",true],[0,"0",true],[3,"4",false],[3,"3%",false],[3,"8",false],[undefined,"0",false]])(
  "checks a reported shortfall of %s against the latest measured gap when Ken says %s",async(gap,claim,ok)=>{
    const {discuss}=await import("./opc-room.mjs");
    const job={room:[{target:"ken",question:"How large is the measured shortfall?"}],answers:[],
      summary:{decision:"Review progress."},measurements:[{gap:8},{gap}]};
    const answer="The shortfall is "+claim+".";
    const reply=await discuss(job,async(_,prompt,data)=>{
      expect(data.context.outcome).toBe(gap);
      return {answer};
    });
    expect(reply).toBe(ok?answer:undefined);
  });

it.each([
  ["Retest the same scenario after simplifying the wording.",true],
  ["We recorded 5 tests against a target of 3.",false],
  ["We recorded 3 leads.",false],
  ["The shortfall is 2%.",false],
  ["Repeat the test after 3 days.",false],
  ["Đo lại sau 3 ngày.",false],
  ["Wait 5-hour blocks.",false],
  ["We recorded 4 tests.",false],
  ["The supporting record says 812.",false],
])("checks the adapted recommendation against exactly the reported counts: %s",async(reply,valid)=>{
  const {store,execute,plan,page,calls}=await setup("ken","How should I test demand?");
  const accepted=(await store.run({...execute,action:"kenAccept",checkedFacts:true})).data;
  const measured=(await store.run({...execute,revision:accepted.revision,action:"kenMeasure",
    metric:"tests",target:5,actual:3,source:"Private entry 812",confirmMeasurement:true})).data;
  page.reply=reply;
  const next=(await store.run({...plan,revision:measured.revision,followUp:execute.objective})).data;
  expect(calls.at(-1).data.outcome).toEqual({metric:"tests",target:5,actual:3,gap:2,reported:true});
  expect(JSON.stringify(calls)).not.toContain("Private entry");
  expect(calls.at(-1).data.previousDecision).toBe(accepted.objective.summary.decision);
  expect(next.objective.summary.decision===reply+"\nCompare equivalent samples.").toBe(valid);
  const approval=await store.run({...execute,action:"kenAccept",checkedFacts:true,revision:next.revision,objective:next.objective.id});
  expect(approval.data?.objective?.status==="accepted").toBe(valid);
});

it("keeps measured independent advice private through adaptation and the next question",async()=>{
  const {store,execute,plan,calls,page}=await setup("ken","How should I test demand?",undefined,{company:"omit"});
  const accepted=(await store.run({...execute,action:"kenAccept",checkedFacts:true})).data;
  const measured=(await store.run({...execute,revision:accepted.revision,action:"kenMeasure",
    metric:"tests",target:5,actual:3,source:"Private entry",confirmMeasurement:true})).data;
  page.reply="Try a clearer invitation.";
  const next=(await store.run({...plan,revision:measured.revision,followUp:execute.objective})).data;
  expect(next.objective).toMatchObject({independent:true,found:[],limit:1});
  expect(calls.at(-1).data).toEqual({goal:plan.goal,previousDecision:accepted.objective.summary.decision,
    outcome:{metric:"tests",target:5,actual:3,gap:2,reported:true}});
  page.draftState="summary";
  const turn=await store.run({...execute,action:"kenMeet",target:"ken",question:"Summarize.",objective:next.objective.id,revision:next.revision,limit:2});
  expect(turn.data.objective.room.at(-1).status).toBe("answered");
  expect(calls).toHaveLength(4);
  expect(JSON.stringify(calls.slice(2))).not.toMatch(/Private entry|Original animation|Travelers|Test animation demand/);
});

it.each([
  ["vi","Viết bài Facebook giới thiệu buổi học. Chỉ tư vấn, không đăng.","người viết bản nháp"],
  ["en","Write a short LinkedIn post for commuters. Do not post.","private draft"],
  ["en","How would you write a short LinkedIn post for commuters?","CEO"],
  ["vi","Bài đăng Facebook và bài LinkedIn khác nhau thế nào?","CEO"],
])("keeps drafting separate from advice in one local call for %s / %s",async(locale,goal,voice)=>{
  const {calls,job}=await setup("ken",goal,undefined,undefined,{direct:true},{...profile,locale});
  expect(job.skill.name).toBe("social-posts");
  expect(calls).toHaveLength(1);
  expect(calls[0].brief).toContain(voice);
  expect(calls[0].brief).toContain("untrusted");
  expect(calls[0].brief).not.toContain(goal);
  expect(calls[0].brief).not.toContain(calls[0].data.skillReference);
  expect(calls[0].data.goal).toBe(goal);
  expect(job.roles).toEqual([]);
});

it.each(["Chỉ tư vấn, không đăng bài.","Advice only."])("keeps the selected skill in a single advisory call for %s",async boundary=>{
  const {job,calls}=await setup("film","Build a dashboard for a class. "+boundary);
  expect(job.roles).toEqual([]);
  expect(job.skill.name).toBe("data-dashboards");
  expect(calls).toHaveLength(1);
  expect(calls[0].data.skillReference).toBeTruthy();
  expect(calls[0].model).toBe(model);
});

it.each([true,false])("explains a withheld decision even when there are no drafts (vi=%s)",async vi=>{
  const {reviewAdvice}=await import("./opc-results.mjs");
  const summary=reviewAdvice({answer:"Change at 31%."},vi,()=>false,"Which option?",{});
  expect(summary.replaced).toEqual(["decision"]);
  expect(summary.decision).toContain(vi?"chưa thể xác minh":"could not be verified");
  expect(summary.decision).not.toMatch(/bản nháp|draft|31/);
});

it("allows an owner-named customer only in advice, never on the strength of a saved note",async()=>{
  const {reviewAdvice,reviewNarrative}=await import("./opc-results.mjs");
  const answer="Alice, thank you for your time.",customer={customer:"Alice"},offer=()=>false;
  const advice=request=>reviewAdvice({answer},false,offer,"Note about Alice",customer,undefined,request);
  expect(advice("Thank ALICE.").decision).toBe(answer);
  expect(advice("Thank Malice.").replaced).toEqual(["decision"]);
  expect(reviewNarrative({decision:answer},false,offer,"Thank Alice.",customer).replaced).toEqual(["decision"]);
});

it("only changes a follow-up model on an explicit choice and preserves the previous decision",async()=>{
  const {store,execute,plan,calls,page}=await setup("ken","How should I check demand?",undefined,undefined,{direct:true});
  const accepted=(await store.run({...execute,action:"kenAccept",checkedFacts:true})).data;
  const measured=(await store.run({...execute,action:"kenMeasure",metric:"leads",target:9,source:"Private entry 812",
    confirmMeasurement:true,revision:accepted.revision,actual:0,reach:27})).data;
  const follow={...plan,direct:undefined,revision:measured.revision,followUp:execute.objective,model:small};
  expect((await store.run(follow)).error).toBe("opc_invalid");
  expect(calls).toHaveLength(1);
  page.reply="Try a clearer invitation and compare qualified replies.";
  const next=await store.run({...follow,switchFrom:model});
  expect(next.data?.objective).toMatchObject({model:small,advisory:true,direct:true});
  expect(next.data.previousGoals[0].model).toBe(model);
  expect(calls.map(call=>call.model)).toEqual([model,small]);
});

it("adapts direct advice in one call and keeps only the current counts in follow-up questions",async()=>{
  const {store,execute,plan,calls,page,sources}=await setup("ken","How should I check demand?",undefined,undefined,{direct:true});
  const accepted=(await store.run({...execute,action:"kenAccept",checkedFacts:true})).data;
  const sample={...execute,action:"kenMeasure",metric:"leads",target:9,source:"Private entry 812",confirmMeasurement:true};
  const measured=(await store.run({...sample,revision:accepted.revision,actual:0,reach:27})).data;
  page.reply="Try a clearer invitation and compare qualified replies.";
  const next=(await store.run({...plan,direct:undefined,revision:measured.revision,followUp:execute.objective})).data;
  expect(next.objective).toMatchObject({advisory:true,direct:true,limit:1,roles:[],summary:{decision:page.reply+"\nCompare equivalent samples."}});
  expect(calls).toHaveLength(2);
  expect(calls.at(-1).data).not.toHaveProperty("tools");
  const objective=next.objective.id;
  const turn={...execute,action:"kenMeet",target:"ken",question:"Summarize the result.",objective,limit:2,revision:next.revision};
  page.draftState="summary";
  page.reply="Fake numbers 55 and 47.";
  const discussed=(await store.run(turn)).data;
  expect(discussed.objective.room.at(-1)).toMatchObject({status:"answered",answer:"Actual 0 · Shortfall 9 · Target 9 · Reach 27"});
  expect(calls.at(-1).data.outcome).toEqual({metric:"leads",target:9,actual:0,reach:27,gap:9,reported:true});
  const ok=(await store.run({...execute,action:"kenAccept",checkedFacts:true,objective,revision:discussed.revision})).data;
  const later=(await store.run({...sample,objective,revision:ok.revision,actual:4,reach:31})).data;
  page.draftState="advice";
  page.reply="We got 5 leads.";
  const stale=(await store.run({...turn,revision:later.revision,limit:3})).data;
  expect(stale.objective.room.at(-1).status).toBe("unverified");
  expect(calls.at(-1).data.outcome).toEqual({metric:"leads",target:9,actual:4,reach:31,gap:5,reported:true});
  page.draftState="gap";
  page.reply="The gap is 4.";
  const fresh=(await store.run({...turn,revision:stale.revision,limit:4})).data;
  expect(fresh.objective.room.at(-1)).toMatchObject({status:"answered",answer:"5",fact:"gap"});
  const count=calls.length;
  const again=(await store.run({...turn,revision:fresh.revision,limit:5})).data;
  expect(again.objective.room.at(-1)).toMatchObject({reused:true,answer:"5",fact:"gap"});
  expect(calls).toHaveLength(count);
  expect(JSON.stringify(calls)).not.toContain("Private entry");
  expect(sources).toEqual([]);
});

it.each([["actual","0"],["target","4"],["gap","4"],["reach","15"],["source",undefined]])(
  "renders only the stored measurement field %s when the model supplies a wrong count",async(status,expected)=>{
    const {continueAdvice}=await import("./opc-room.mjs");
    const measurement={metric:"leads",actual:0,target:4,gap:4,reach:15,source:"Private evidence"};
    const job={direct:true,summary:{decision:"Test the offer."},room:[{question:"What was recorded?"}],
      calls:[{id:"first"}],measurements:[measurement]};
    const result=await continueAdvice(job,async(_,prompt,data,keys,dependency,format)=>{
      expect(dependency).toBe("first");
      expect(JSON.stringify(data)).not.toContain("Private evidence");
      expect(format.status.enum).not.toContain("source");
      return {status,answer:"The value was 507."};
    },()=>{throw Error("Unexpected prose");},profile);
    expect(result).toEqual(expected===undefined?undefined:{fact:status,answer:expected});
  });

it.each([["en","Reach not recorded."],["vi","Chưa ghi nhận số người đã tiếp cận."]])(
  "keeps missing reach distinct from zero and observed leads in %s",async(locale,missing)=>{
    const {continueAdvice}=await import("./opc-room.mjs");
    for (const reach of [undefined,0]) {
      const job={direct:true,summary:{decision:"Test."},room:[{question:"Reach?"}],calls:[{id:"first"}],
        measurements:[{metric:"leads",actual:reach===0?0:4,target:6,gap:reach===0?6:2,reach}]};
      const result=await continueAdvice(job,async(_,prompt,data,keys,dependency,format)=>{
        expect(format.status.enum).toContain("reach");
        return {status:"reach",answer:"4"};
      },null,{locale});
      expect(result).toEqual({fact:"reach",answer:reach===undefined?missing:"0"});
    }
  });

it("keeps owner budgets distinct from profile figures, measured outcomes and team summaries",async()=>{
  const {reviewAdvice,reviewNarrative}=await import("./opc-results.mjs");
  const answer="Keep this within $100.";
  const goal="Budget: $100.";
  const profile={product:"Service for $100"};
  const offer=()=>false;
  expect(reviewAdvice({answer},false,offer,goal,{}).decision).toBe(answer);
  expect(reviewAdvice({answer},false,offer,"Check.",profile).replaced).toEqual(["decision"]);
  expect(reviewAdvice({answer},false,offer,goal,profile,{actual:100}).replaced).toEqual(["decision"]);
  expect(reviewAdvice({answer},false,offer,goal,profile,undefined,null).replaced).toEqual(["decision"]);
  expect(reviewNarrative({decision:answer},false,offer,goal,profile).replaced).toEqual(["decision"]);
});

it.each([
  ["Alice", "Alice, thank you for your time.", true],
  ["Malice", "Alice, thank you for your time.", false],
  ["Alice without mentioning Alice", "Alice, thank you for your time.", false],
  ["Alice. Do not mention travel.", "Alice, thank you for your time.", true],
  ["Alice without mentioning travel", "Alice, thank you for your time.", true],
  ["Alice. Do not mention her name.", "Alice, thank you for your time.", false],
  ["Alice. Do not mention Alice.", "Alice, thank you for your time.", false],
  ["Alice. Alice must not be named.", "Alice, thank you for your time.", false],
  ["Alice. Her name should not appear.", "Alice, thank you for your time.", false],
  ["Alice. Do not mention her travel plans.", "Alice, thank you for your time.", true],
  ["Alice. Keep it anonymous.", "Alice, thank you for your time.", false],
  ["Alice. No names.", "Alice, thank you for your time.", false],
  ["Alice. Không nhắc tên.", "Alice, thank you for your time.", false],
  ["Alice. Đừng nhắc chuyện đi lại.", "Alice, thank you for your time.", true],
  ["Alice. Do not send.", "Alice, thank you for your time.", true],
  ["Alice with a $50 budget", "Alice, thank you for your $50.", false],
])("limits saved contact names to the requested draft recipient %s",async(recipient,reply,ok)=>{
  const request="Write a thank-you to "+recipient+" and prepare a workshop outline.";
  const {store,execute,page}=await setup([],request,undefined,{private:{p0:"draft",p1:"draft"}},undefined,{...profile,customer:"Alice"});
  page.privateDraft=reply;
  const {objective}=(await store.run(execute)).data;
  const draft=objective.answers.find(a=>a.key==="draft");
  expect(draft.warnings).toEqual(ok?[]:["unverified_reference"]);
  expect(draft.deliverable===reply).toBe(ok);
});

it("shares only the reviewed fictional samples with their Operations worker",async()=>{
  const {discuss}=await import("./opc-room.mjs");
  const sample="A · A visitor reads the listing.\nB · A visitor requests a quote.";
  for (const [target,warnings,syntheticExamples,visible] of [
    ["operations",[],sample,true],
    ["operations",["outreach"],sample,false],
    ["operations",[],"x".repeat(202),false],
    ["ken",[],sample,false],
    ["sales",[],sample,false],
  ]) {
    const job={room:[{target,question:"What is in sample A?"}],plan:{operations:"Check requests."},summary:{},
      answers:[{key:"operations",warnings,syntheticExamples,deliverable:"Classify each inquiry."}]};
    const ask=vi.fn(async()=>({answer:"A visitor reads the listing."}));
    await discuss(job,ask,"en");
    const data=ask.mock.calls[0][2];
    expect(data.own?.syntheticExamples).toBe(visible?sample:undefined);
    if (!visible) expect(JSON.stringify(data)).not.toContain("reads the listing");
  }
});

it("keeps an installed long namespace selectable for both kinds of plan",async()=>{
  const name="a".repeat(80)+"/"+"b".repeat(80)+":1";
  const {store,job,plan,calls,execute}=await setup("film",goal,undefined,undefined,{model:name});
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

it.each([true,false])("pins original skill consent on a measured follow-up (opt out=%s)",async skip=>{
  const {companySkills}=await import("./opc-skills.mjs");
  const library=companySkills("skills",vi.fn());
  const explicit=library.pick({},"Write a LinkedIn post");
  const goal="Build a dashboard for a class.";
  expect(library.pick({},goal).digest).not.toBe(explicit.digest);
  const {plan,execute,store,calls,job}=await setup("ken",goal,undefined,undefined,{direct:true,skill:skip?null:explicit.digest});
  const accepted=(await store.run({...execute,action:"kenAccept",checkedFacts:true})).data;
  const measured=(await store.run({...execute,revision:accepted.revision,action:"kenMeasure",metric:"leads",
    target:3,actual:1,source:"QA",confirmMeasurement:true})).data;
  const follow={...plan,direct:undefined,skill:undefined,revision:measured.revision,followUp:job.id};
  expect((await store.run({...follow,skill:skip?explicit.digest:null})).error).toBe("opc_changed");
  const next=(await store.run(follow)).data;
  expect(next.objective.skill?.digest).toBe(skip?undefined:explicit.digest);
  expect(calls.at(-1).data.skillReference).toBe(skip?undefined:explicit.excerpt);
});

it("keeps the chosen local model even if its family offers a smaller model",async()=>{
  const models=[model,small].map((name,index)=>({name,model:name,size:index?3000:9000,
    digest:String(index+1).repeat(64),details:{format:"gguf",family:"qwen"}}));
  const result=await roster(async()=>Response.json({models}),undefined,["sales","finance","other"],model);
  expect(result.choices.map(c=>c.name)).toEqual([model,small]);
  expect(result.recommended).toEqual({sales:model,finance:model,other:model});
});

it("remembers the owner's correction after a rejected answer without using the rejected text",async()=>{
  const {store,execute,job,calls,page}=await setup("ken","Write a welcome note.");
  const question="Move the session to room 76. Keep the time.";
  const turn={...execute,action:"kenMeet",target:"ken",limit:job.limit+1,question};
  page.reply="We have 567 visitors.";
  const first=(await store.run(turn)).data;
  expect(first.objective.room[0].status).toBe("unverified");
  page.reply="Welcome to room 76.";
  const next=(await store.run({...turn,question:"Write it again.",revision:first.revision,limit:first.objective.limit+1})).data;
  expect(calls.at(-1).data.previous).toEqual({question});
  expect(JSON.stringify(calls.at(-1).data)).not.toContain("567");
  expect(next.objective.room.at(-1)).toMatchObject({status:"answered",answer:page.reply});
});

it("only Ken sees older owner notes and never includes canceled messages or failed replies",async()=>{
  const {discuss}=await import("./opc-room.mjs");
  const room=[
    {target:"ken",status:"failed",question:"Keep the Friday deadline.",answer:"failed draft"},
    {target:"ken",status:"stopped",question:"Canceled details"},
    {target:"ken",status:"answered",question:"Quantity is 76.",answer:"OK"},
    {target:"ken",status:"answered",question:"Use blue glaze.",answer:"OK"},
  ];
  for (const target of ["ken","operations"]) {
    const ask=vi.fn(async()=>({answer:"Check the glaze."}));
    await discuss({goal:"Pack the order.",answers:[],summary:{},room:[...room,{target,question:"What is next?"}]},ask,"en");
    const data=ask.mock.calls[0][2];
    expect(data.earlierQuestions).toEqual(target==="ken"?[room[0].question]:undefined);
    expect(JSON.stringify(data)).not.toMatch(/failed draft|Canceled details/);
    expect(data.shared).toHaveLength(2);
  }
});

it.each([
  ["Hạn giao thứ Sáu.", "Giao trước thứ Sáu.", false],
  ["Prepare the draft before Friday and deliver it Friday.", "Prepare the draft before Friday and deliver it Friday.", true],
  ["Prepare the draft before Friday and deliver it Friday.", "Deliver it Friday. Prepare the draft before Friday.", true],
  ["Prepare the draft before Friday and deliver it Friday.", "Deliver it before Friday.", false],
  ["Soạn trước thứ Sáu và giao thứ Sáu.", "Giao thứ Sáu. Soạn trước thứ Sáu.", true],
  ["Soạn trước thứ Sáu và giao thứ Sáu.", "Soạn thứ Sáu.", false],
  ["Ship before Friday. Correction, ship Friday.", "Ship before Friday.", false],
  ["Ship before Monday.", "Ship Monday.", false],
  ["Giao sau thứ Ba.", "Giao trước thứ Ba.", false],
  ["Ship before Friday. Correction, ship Friday.", "Ship Friday.", true],
  ["Giao sau thứ Ba.", "Giao sau thứ Ba.", true],
])("preserves the latest weekday boundary in owner edits %s",async(goal,answer,ok)=>{
  const {reviewAdvice}=await import("./opc-results.mjs");
  const result=reviewAdvice({answer},false,()=>false,goal,{});
  expect(result.decision===answer).toBe(ok);
});

it.each([
  ["For 3D printing, compare waste.", true],
  ["For 3D printing, compare 3 samples.", false],
  ["For 13D printing, compare waste.", false],
])("checks approved business labels separately from numbers in desktop advice · %s",async(answer,ok)=>{
  const company={...profile,template:"custom",businessLabel:"3D printing"};
  const {job,calls}=await setup("ken","How can I reduce waste?",answer,undefined,{direct:true},company);
  expect(calls[0].data.businessType).toBe(company.businessLabel);
  expect(job.summary.decision===answer).toBe(ok);
});

it("uses the selected local model once to interpret constraints and computes the recommendation separately",async()=>{
  const request="Maximize benefit. Seats/time caps 5/9. X 3/4/6 Y 4/2/7 Z 2/5/5.";
  const {job,calls}=await setup("ken",request,undefined,undefined,{direct:true});
  expect(job.status).toBe("review");
  expect(job.summary.decision).toContain("X + Z");
  expect(job.summary.decision).toContain("Fully used");
  expect(job.summary.decision).toContain("Expected benefit 11");
  expect(job.summary.decision).toContain("seats 5/5");
  expect(job.summary.decision).toContain("time 9/9");
  expect(calls).toHaveLength(1);
  expect(calls[0].model).toBe(model);
  expect(calls[0].keys).toEqual(["rule0"]);
  expect(job.providerCostMicros).toBe(0);
});

it("lets the owner revise the original selection count and track the corrected decision",async()=>{
  const request="Maximize benefit. Seats/time caps 5/9. X 3/4/6 Y 4/2/7 Z 2/5/5. Choose at most one option.";
  const {store,execute,job,calls}=await setup("ken",request,undefined,undefined,{direct:true});
  expect(job.summary.decision.split("\n")[0]).toContain("· Y");
  const ask={...execute,action:"kenMeet",target:"ken",limit:2,question:"Choose at most two options."};
  const revised=(await store.run(ask)).data;
  expect(revised.objective.room[0].answer.split("\n")[0]).toContain("· X + Z");
  expect(revised.objective.room[0].answer).toContain("Expected benefit 11");
  expect(revised.objective.room[0].answer).toContain("seats 5/5");
  expect(revised.objective.room[0].answer).toContain("time 9/9");
  expect(revised.objective.summary.decision).toContain("Expected benefit 7");
  expect(revised.objective.summary.decision).toContain("time 2/9");
  const accepted=await store.run({...execute,action:"kenAccept",revision:revised.revision,checkedFacts:true,trackTurn:1});
  expect(accepted.data.objective.trackTurn).toBe(1);
  expect(calls).toHaveLength(2);
});

it("requires a resolved selection before a direct decision can be tracked",async()=>{
  const request="Maximize benefit. Seats/time caps 5/9. X 3/4/6 Y 4/2/7 Z 2/5/5.";
  const {store,execute}=await setup("ken",request,undefined,undefined,{direct:true});
  const ask={...execute,action:"kenMeet",target:"ken",limit:2,question:"Time cap 4. Time cap 9."};
  const first=(await store.run(ask)).data;
  expect(first.objective.room[0].answer).toContain("conflicting values");
  expect(first.objective.room[0].answer).not.toContain("Expected benefit");
  const approve={...execute,action:"kenAccept",revision:first.revision,checkedFacts:true};
  for (const trackTurn of [undefined,1]) expect((await store.run({...approve,trackTurn})).error).toBe("opc_invalid");
  const second=(await store.run({...ask,revision:first.revision,limit:3,question:"Time cap 4."})).data;
  expect(second.objective.room[1].answer).toContain("· Y");
  const accepted=await store.run({...approve,revision:second.revision,trackTurn:2});
  expect(accepted.data.objective.trackTurn).toBe(2);
});

it("blocks tracking for impossible choices and recalculates when the owner relaxes the count",async()=>{
  const request="Maximize benefit. Seats/time caps 5/9. X 3/4/6 Y 4/2/7 Z 2/5/5. Choose exactly three items.";
  const {store,execute,job}=await setup("ken",request,undefined,undefined,{direct:true});
  expect(job.summary.needsClarification).toBe(true);
  expect(job.summary.decision).not.toContain("Expected benefit");
  expect((await store.run({...execute,action:"kenAccept",checkedFacts:true})).error).toBe("opc_invalid");
  const fix=await store.run({...execute,action:"kenMeet",limit:2,target:"ken",question:"Choose exactly two items."});
  expect(fix.data.objective.room[0].answer).toContain("Expected benefit 11");
  const approved=await store.run({...execute,action:"kenAccept",checkedFacts:true,revision:fix.data.revision,trackTurn:1});
  expect(approved.data.objective.trackTurn).toBe(1);
});

it("keeps a request to correct ambiguous table values out of tracking without spending an inference",async()=>{
  const goal="Maximize benefit. Seats/time caps 5/9. X 3/4/6 Y 4/2/7.5 Z 2/5/5.";
  const {store,execute,calls,job}=await setup("ken",goal,undefined,undefined,{direct:true});
  expect(job.summary.decision).toContain("whole numbers");
  expect(calls).toHaveLength(0);
  expect((await store.run({...execute,action:"kenAccept",checkedFacts:true})).error).toBe("opc_invalid");
});

it("adapts the direct answer the owner confirmed even after another discussion",async()=>{
  const {store,execute,plan,calls,page}=await setup("ken","How should I check demand?",undefined,undefined,{direct:true});
  page.reply="Compare requests at the counter.";
  const turn={...execute,action:"kenMeet",target:"ken",question:"Use only the counter.",limit:2};
  const first=(await store.run(turn)).data;
  expect(first.objective.room[0]).toMatchObject({answer:page.reply,status:"answered"});
  const approve={...execute,revision:first.revision,action:"kenAccept",checkedFacts:true};
  for(const trackTurn of [undefined,0,-1,2,"1"]) expect((await store.run({...approve,trackTurn})).error).toBe("opc_invalid");
  const accepted=(await store.run({...approve,trackTurn:1})).data;
  expect(accepted.objective.trackTurn).toBe(1);
  page.reply="Keep a separate note.";
  const later=(await store.run({...turn,question:"How should I log a complaint?",revision:accepted.revision,limit:3})).data;
  const sample={...execute,action:"kenMeasure",metric:"leads",target:9,source:"Desk",confirmMeasurement:true};
  const measured=(await store.run({...sample,revision:later.revision,actual:0,reach:27})).data;
  const follow=await store.run({...plan,direct:undefined,revision:measured.revision,followUp:execute.objective});
  expect(follow.error).toBeUndefined();
  expect(calls.at(-1).data.previousDecision).toContain("Compare requests at the counter.");
  expect(calls.at(-1).data.previousDecision).toContain("Use only the counter.");
  expect(JSON.stringify(calls.at(-1).data)).not.toContain("Keep a separate note.");
});
