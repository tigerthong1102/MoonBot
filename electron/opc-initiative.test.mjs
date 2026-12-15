import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {openLocalCompany} from "./opc-store.mjs";

const model="test:9b";
const profile={version:1,approved:true,locale:"en",stage:"existing",template:"agency",name:"Alterations",
  goal:"Reduce rework",product:"Tailoring",audience:"Families",source:"Private inventory",
  priority:"No extra staff",blocker:"Unclear sizing",customer:"Private name",quote:"Private terms",consent:false};
const proposal={metric:"Rework rate",method:"removeStep",opportunity:"Sizing ambiguity may waste labor",change:"Remove the second transcription",
  test:"Compare errors with a single intake card",stop:"qualityLoss",tradeoff:"Reduce copying and avoid mistakes",authorTitle:"Tailor",assignment:"Draft a sizing card",
  auditTitle:"Fit auditor",challenge:"Find ambiguous units"};
const draft={work:"Sleeve length: ___",assumption:"The customer knows the unit."};
const audit={verdict:"ready",risk:"The unit is missing",final:"Sleeve length in cm: ___",check:"Compare against the original garment"};
const {metric:proposedMetric,test:initialTest,...planningFields}=proposal;
const later={...planningFields,method:"reverseOrder",assignment:"Sketch the measured edge",change:"Keep the card but replace verbal confirmation with a sketch"};
const replies=[proposal,draft,audit,later,{...draft,work:"Sketch with a labelled sleeve"},{...audit,final:"Sketch the measured edge and label its length in cm."}];
const dirs=[],stores=[];
beforeEach(()=>{
  const memory=vi.spyOn(process,"availableMemory").mockReturnValue(1024**3);
  return ()=>memory.mockRestore();
});
afterEach(()=>{
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir,{recursive:true,force:true});
});
async function setup(reply=i=>replies[i],override=()=>({}),company=profile) {
  const dir=mkdtempSync(join(tmpdir(),"initiative-"));
  dirs.push(dir);
  const row={model,name:model,digest:"b".repeat(64),size:100,details:{format:"gguf"}};
  const calls=[];
  const auth={action:"unlock",name:"private",passphrase:randomUUID()};
  async function open(create) {
    const store=openLocalCompany(dir,async(url,opts)=>{
      expect(opts.redirect).toBe("error");
      if (url==="http://127.0.0.1:11434/api/tags") return Response.json({models:[row]});
      if (url==="http://127.0.0.1:11434/api/show") return Response.json({...row,model_info:{"general.architecture":"llama"}});
      expect(url).toBe("http://127.0.0.1:11434/api/chat");
      const payload=JSON.parse(opts.body);
      expect(payload.model).toBe(model);
      expect(payload.tools).toBeUndefined();
      const index=calls.push(payload)-1;
      const response={...await reply(index,opts.signal)};
      const choices=payload.format.properties.challenge?.enum;
      if (choices) {
        delete response.test;
        if (response.challenge===proposal.challenge) response.challenge=choices.at(-1);
      }
      const risks=payload.format.properties.risk?.enum;
      if (risks && response.risk===audit.risk) response.risk=risks[0];
      const content=JSON.stringify(response);
      return Response.json({model,message:{content},done:true,done_reason:"stop",prompt_eval_count:30,eval_count:40,...override(index,payload)});
    });
    stores.push(store);
    expect((await store.run({...auth,create})).data.unlocked).toBe(true);
    return store;
  }
  const store=await open(true);
  const {id,revision}=(await store.run({action:"create",version:0,profile:company})).data;
  const start={id,revision,confirm:id,action:"kenLead",model,goal:profile.goal,localDrafts:true,limit:6};
  const action=(data,name,extra={})=>({id,confirm:id,revision:data.revision,objective:data.objective.id,action:name,...extra});
  const accept=(data,target=store,direction="max")=>target.run(action(data,"kenAccept",{checkedFacts:true,metric:"Rework rate",target:2.5,direction}));
  const report=(data,actual,extra={})=>action(data,"kenReport",{confirmMeasurement:true,metric:"Rework rate",direction:"max",
    target:2.5,actual,source:"Private worksheet",adjust:true,...extra});
  return {row,calls,start,store,action,accept,report,open,read:()=>store.run({action:"read",id})};
}

it("delegates real drafts, hands work to a different reviewer and adapts once after a measured miss",async()=>{
  const {store,calls,start,report,accept,open}=await setup();
  const first=(await store.run(start)).data;
  expect(first.objective.status).toBe("review");
  expect(first.objective.calls.map(c=>c.role)).toEqual(["ken","maker","reviewer"]);
  expect(first.objective.calls[2].dependsOn).toEqual(first.objective.calls.slice(0,2).map(c=>c.id));
  expect(JSON.parse(calls[2].messages[1].content).draft).toEqual(draft);
  expect(first.objective.initiative.review.final).toBe(audit.final);
  expect((await store.run(report(first,4))).error).toBe("opc_invalid");
  const approved=(await accept(first)).data;
  store.close();
  const reopened=await open(false);
  const request=report(approved,4);
  const second=(await reopened.run(request)).data;
  expect(second.objective.initiative.previous.result).toMatchObject({target:2.5,actual:4,met:false});
  for (const call of calls.slice(3,5)) {
    expect(JSON.parse(call.messages[1].content).lastTrial).toEqual({
      metric:"Rework rate",direction:"max",missed:true,change:proposal.change,risk:audit.risk
    });
  }
  expect(first.objective.initiative.plan.test).toBe(initialTest);
  expect(calls[3].format.properties).not.toHaveProperty("metric");
  expect(calls[3].format.properties).not.toHaveProperty("test");
  expect(second.objective.initiative.plan.metric).toBe(proposedMetric);
  expect(second.objective.initiative.review.final).toBe(replies[5].final);
  expect(second.objective.calls[5].dependsOn).toEqual(second.objective.calls.slice(3,5).map(c=>c.id));
  expect((await reopened.run(request)).error).toBe("opc_changed");
  const current=(await accept(second,reopened)).data;
  expect((await reopened.run(report(current,4,{target:5}))).error).toBe("opc_invalid");
  const result=(await reopened.run(report(current,4))).data;
  expect(result.objective.status).toBe("accepted");
  expect(result.goalUsage).toMatchObject({calls:6,input:180,output:240});
  expect(JSON.stringify(calls)).not.toContain("Private");
  expect(calls).toHaveLength(6);
});

it.each([[2,{},true],[2.5,{},true],[4,{direction:"min"},true],[4,{adjust:false},false]])(
  "avoids repeat inference at target or without adjustment consent (%s, %j)",async(actual,options,met)=>{
    const {store,calls,start,accept,report}=await setup();
    const current=(await accept((await store.run(start)).data,store,options.direction)).data;
    const result=(await store.run(report(current,actual,options))).data;
    expect(result.objective.initiative.result.met).toBe(met);
    expect((await store.run(report(result,6))).error).toBe("opc_invalid");
    expect(calls).toHaveLength(3);
  });

it("requires a fresh private approval and pins the model across rounds",async()=>{
  const {store,calls,start,accept,report,row}=await setup();
  for (const change of [{localDrafts:false},{limit:7},{model:"cloud:tag"},{confirm:"another"}])
    expect((await store.run({...start,...change})).error).toBeTruthy();
  expect(calls).toHaveLength(0);
  const current=(await accept((await store.run(start)).data)).data;
  row.digest="e".repeat(64);
  const result=(await store.run(report(current,5))).data;
  expect(result.objective.status).toBe("blocked");
  expect(calls).toHaveLength(3);
  expect(result.objective.initiative.previous.result.source).toBe("Private worksheet");
});

it.each([[0,{...proposal,test:"Assume profit of $780."}],[0,{...proposal,auditTitle:proposal.authorTitle}],
  [0,{...proposal,test:"Đạt ৫%"}],
  [2,{...audit,final:"A guaranteed refund."}],[2,{...audit,final:"Giữ dáng lâu hơn."}],
  [2,{...audit,final:"This lasts longer."}],[2,{...audit,final:"Sẵn sàng giao ngay."}],[2,{...audit,final:"Ảnh sẽ được xóa sau đó."}],
  [1,{...draft,work:"Publish to https://example.test now"}],[2,{...audit,verdict:"hold"}]])(
  "blocks ungrounded output, role collisions or review holds at step %d",async(step,bad)=>{
    const {store,calls,start,accept}=await setup(i=>i===step?bad:replies[i]);
    const result=(await store.run(start)).data;
    expect(result.objective.status).toBe("blocked");
    expect((await accept(result)).error).toBeTruthy();
    expect(calls).toHaveLength(step+1);
  });

it("stops a live assignment and cannot start a duplicate or write the late result",async()=>{
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  const {store,read,calls,start,action}=await setup(async i=>{
    if (i===1) { started.resolve();await resume.promise; }
    return replies[i];
  });
  const work=store.run(start);
  await started.promise;
  expect((await store.run(start)).error).toBe("opc_busy");
  const current=(await read()).data;
  const stop=await store.run(action(current,"kenStop",{attempt:current.objective.attempt}));
  resume.resolve();
  expect(stop.data.objective.status).toBe("stopped");
  expect((await work).data.objective.initiative.maker).toBeUndefined();
  expect(calls).toHaveLength(2);
});

it("rejects the same management approach even when the words change",async()=>{
  const {store,calls,start,report,accept}=await setup(i=>i===3?{...later,method:proposal.method}:replies[i]);
  const current=(await accept((await store.run(start)).data)).data;
  const result=await store.run(report(current,6));
  expect(result.data.objective.status).toBe("blocked");
  expect(calls[3].format.properties.method.enum).not.toContain(proposal.method);
  expect(calls).toHaveLength(4);
});

it("retains the owner's corrected metric and refuses an alternative definition on adjustment",async()=>{
  const firstPlan={...proposal,metric:"Time to completion"};
  const {store,calls,start,report,accept}=await setup(i=>i===0?firstPlan:replies[i]);
  const current=(await accept((await store.run(start)).data)).data;
  const revised=(await store.run(report(current,4))).data.objective.initiative;
  expect(revised.previous.plan.metric).toBe("Time to completion");
  expect(revised.plan.metric).toBe("Rework rate");
  for(const call of calls.slice(3)) expect(JSON.parse(call.messages[1].content).lastTrial.metric).toBe("Rework rate");
});

it("keeps a reported miss separate from missing evidence and invalid numbers",async()=>{
  const {store,calls,start,report,accept}=await setup();
  const current=(await accept((await store.run(start)).data)).data;
  for(const change of [{metric:"New measure"},{direction:"min"},{target:3},{actual:null},{target:Infinity},{actual:"0"},{metric:" "},{source:""},{confirmMeasurement:false}]) {
    expect((await store.run(report(current,3,change))).error).toBe("opc_invalid");
  }
  expect(calls).toHaveLength(3);
});

it.each([["2 items: (1) size, (2) shape","review"],["2 items: (1) size, (2) shape at $2","blocked"],
  ["2 items: (1) size, (3) shape","blocked"],["2 items: (1) size","blocked"]])(
  "distinguishes a verified list from an unsupported figure: %s",async(work,status)=>{
    const {store,start}=await setup(i=>i===1?{...draft,work}:replies[i]);
    expect((await store.run(start)).data.objective.status).toBe(status);
  });

it.each([["Kiểm tra đủ 2 bước","review"],["Kiểm tra đủ 3 bước","blocked"],["Charge $2 per step","blocked"]])(
  "checks a reviewer's count against the actual final list: %s",async(check,status)=>{
    const final="1. Đo lại tay áo\n2. Đối chiếu với áo mẫu";
    const {store,start}=await setup(i=>i===2?{...audit,final,check}:replies[i]);
    expect((await store.run(start)).data.objective.status).toBe(status);
  });

it.each([["Kiểm tra xem đã ghi rõ ở mục 1 không.","review"],["Check step 2!","review"],
  ["Đọc kỹ mục 2 trong bản nháp trước khi dùng.","review"],["Read item 2 in the draft before use.","review"],
  ["Charge $3 for item 2 in the draft.","blocked"],["Đọc mục 3 trong bản nháp.","blocked"],
  ["Check step 3","blocked"],["Check item 1.5","blocked"],["Check item 1 USD","blocked"],
  ["Check item 1%","blocked"],["Charge $7 for item 2.","blocked"]])(
  "limits numbered references to existing draft labels in the review check: %s",async(check,status)=>{
    const final="1. Check unit\n2. Check size";
    const {store,start}=await setup(i=>i===2?{...audit,final,check}:replies[i]);
    expect((await store.run(start)).data.objective.status).toBe(status);
  });

it("stops an abbreviated repeat assignment before waking either specialist again",async()=>{
  const before={...proposal,assignment:"Request a clear close up photograph of the damaged part"};
  const after={...later,assignment:"Request a photograph of the damaged part"};
  const {store,calls,start,report,accept}=await setup(i=>i===0?before:i===3?after:replies[i]);
  const current=(await accept((await store.run(start)).data)).data;
  const result=await store.run(report(current,6));
  expect(result.data.objective.status).toBe("blocked");
  expect(calls).toHaveLength(4);
});

it.each([0,8])("honors a stop signal even with adjustment enabled and actual %s",async actual=>{
  const {store,calls,start,report,accept}=await setup();
  const approved=(await accept((await store.run(start)).data)).data;
  const final=(await store.run(report(approved,actual,{stopNow:true,adjust:true}))).data;
  expect(final.objective.initiative.result).toMatchObject({actual,stopNow:true,met:false});
  expect(calls).toHaveLength(3);
});

it.each([false,true])("withholds an unapproved promise before review and checks the replacement (unsafe=%s)",async unsafe=>{
  const work="Sẽ có quà tặng bất ngờ.";
  const {store,calls,start}=await setup(i=>i===1?{...draft,work}:i===2 && unsafe?{...audit,final:work}:replies[i]);
  const result=(await store.run(start)).data;
  expect(result.objective.status).toBe(unsafe?"blocked":"review");
  expect(result.objective.initiative.maker.withheld).toBe(true);
  expect(JSON.stringify(result)).not.toContain(work);
  expect(JSON.stringify(calls)).not.toContain(work);
  expect(calls).toHaveLength(3);
  if (!unsafe) expect(result.objective.initiative.review.final).toBe(audit.final);
});

it.each(["Kính gửi [Tên học viên],","Hello {{customer name}}","[Ｔｅｌ] [Ｅｍａｉｌ]","Tên người nhận: ___",
  "Thông tin khách hàng: ___","Contact details: ___","Phone number: ___","Ｅｍａｉｌ： ___"])(
  "excludes unsolicited data fields from both drafts and the reviewer input: %s",async field=>{
    const {store,calls,start}=await setup(i=>i===1?{...draft,work:field}:i===2?{...audit,final:field}:replies[i]);
    const result=(await store.run(start)).data;
    expect(result.objective.status).toBe("blocked");
    expect(result.objective.initiative.maker.withheld).toBe(true);
    expect(JSON.stringify(result)).not.toContain(field);
    expect(JSON.stringify(calls)).not.toContain(field);
    expect(calls).toHaveLength(3);
  });

it.each([[1,"length",true,"review",3],[0,"length",true,"blocked",1],
  [2,"length",true,"blocked",3],[1,"length",false,"blocked",2],[1,"error",true,"blocked",2]])(
  "uses only the reserved reviewer for an exhausted maker response (%i %s %s)",async(index,reason,full,status,total)=>{
    const {store,calls,start}=await setup(undefined,(i,payload)=>i===index?{
      done_reason:reason,eval_count:full?payload.options.num_predict:1,message:{content:'{"work":"partial-canary'}
    }:{});
    const result=(await store.run(start)).data;
    expect(result.objective.status).toBe(status);
    expect(JSON.stringify([result,calls])).not.toContain("partial-canary");
    expect(calls).toHaveLength(total);
    if (status==="review") {
      expect(result.objective.initiative.maker.withheld).toBe(true);
      expect(result.objective.initiative.review.final).toBe(audit.final);
      expect(result.objective.calls[1].output).toBe(calls[1].options.num_predict);
      expect(JSON.parse(calls[2].messages[1].content)).not.toHaveProperty("draft");
    }
  });

it("gives the reviewer the prior accepted artifact and blocks a shortened copy after a failed question",async()=>{
  const first="Which sleeve of the jacket needs adjusting today?";
  const {store,calls,start,report,accept}=await setup(i=>i===2?{...audit,final:first}:
    i===5?{...audit,final:"Which sleeve of the jacket needs adjusting?"}:replies[i]);
  const approved=(await accept((await store.run(start)).data)).data;
  const result=(await store.run(report(approved,5))).data;
  expect(result.objective.status).toBe("blocked");
  expect(result.objective.initiative.review).toBeUndefined();
  expect(JSON.parse(calls[5].messages[1].content).lastTrial.avoidFinal).toBe(first);
  expect(calls).toHaveLength(6);
});

it.each([["Viết 3 câu hỏi","review"],["Write 4 questions","review"],["Interview 5 people","blocked"],
  ["Write 3 questions and charge $3","blocked"],["Write 10 questions","blocked"]])(
  "distinguishes a small internal writing brief from an unsupported claim: %s",async(assignment,status)=>{
    const {store,start}=await setup(i=>i===0?{...proposal,assignment}:replies[i]);
    expect((await store.run(start)).data.objective.status).toBe(status);
  });

it.each([
  ["Fields on the card. Blank fields: item, defect, action, status.", "1. Item: __\n2. Defect: __\n3. Action (start with a verb): __\n4. Status: __"],
  ["空欄：教材、課題、修正、確認者。","教材：___\n課題：___\n修正：___\n確認者：___"],
  ["فیلدهای خالی: درس، موضوع، اصلاح، تأیید.","درس: ___\nموضوع: ___\nاصلاح: ___\nتأیید: ___"],
  ["Use blank spaces for job ID, size, quantity and approval. Hold if incomplete.", "Job ID: ___\nSize: ___\nQuantity: ___\nApproval: ___\nHold if incomplete."],
  ["Tạo mẫu có chỗ trống cho mã việc, quy cách, số lượng và duyệt mẫu. Dừng nếu thiếu thông tin.", "Mã việc: ___\nQuy cách: ___\nSố lượng: ___\nDuyệt mẫu: ___\nDừng nếu thiếu thông tin."],
  ["Use blank fields for part, finish, last change and approval.", "Part: ___\nFinish: ___\nLast change: ___\nApproval: ___"],
  ["Tạo phiếu có ô trống cho bài học, lỗi, cách sửa và người duyệt.", "Bài học: ___\nLỗi: ___\nCách sửa: ___\nNgười duyệt: ___"],
])("preserves the owner's list through both handoffs for %s",async(goal,final)=>{
  const {store,calls,start}=await setup(i=>i===2?{...audit,final}:replies[i]);
  const job=(await store.run({...start,goal})).data.objective;
  expect(job.status).toBe("review");
  expect(job.initiative.maker).toMatchObject({withheld:true});
  expect(job.initiative.review.final).toBe(final);
  expect(calls).toHaveLength(3);
  for (const payload of calls.slice(1)) {
    const rows=JSON.parse(payload.messages[1].content).requiredRows;
    expect(rows).toHaveLength(final.split("\n").length);
    expect(rows.slice(0,4).every(line=>line.endsWith(": ___"))).toBe(true);
    if (goal.includes("job ID")) expect(rows).toEqual(["job ID: ___","size: ___","quantity: ___","approval: ___","Hold if incomplete"]);
  }
  expect(JSON.parse(calls[2].messages[1].content)).not.toHaveProperty("draft");
});

it.each(["", "Hold if complete.", "Hold if size exceeds zero."])(
  "holds a form that drops or changes a stop condition (%s)",async(line)=>{
    const goal="Use blank spaces for size, color and finish. Hold if incomplete.";
    const final="Size: ___\nColor: ___\nFinish: ___\n"+line;
    const {store,start}=await setup(i=>i===2?{...audit,final}:replies[i]);
    const job=(await store.run({...start,goal})).data.objective;
    expect(job).toMatchObject({status:"blocked",reason:"opc_trial_hold"});
    expect(job.initiative.review).toBeUndefined();
  },
);

it.each([
  ["Compare the marked size with the original pattern before cutting.", "review"],
  ["Hold if incomplete", "blocked"],
  ["Validate that filled fields contain non-empty text before release.", "blocked"],
  ["Size: ___", "blocked"],
  ["Verify customer name: ___", "blocked"],
  ["Compare the size against https://example.org", "blocked"],
])("retains required form rows on a missed target and checks the added safeguard %s",async(safeguard,status)=>{
  const goal="Use blank spaces for size, color and finish. Hold if incomplete.";
  const final="Size: ___\nColor: ___\nFinish: ___\nHold if incomplete.";
  const {store,start,report,accept,calls}=await setup(i=>i===2?{...audit,final}:
    i===5?{risk:audit.risk,field:"size",safeguard,check:audit.check,verdict:"ready"}:replies[i]);
  const approved=(await accept((await store.run({...start,goal})).data)).data;
  const job=(await store.run(report(approved,5))).data.objective;
  expect(job.status).toBe(status);
  expect(calls).toHaveLength(6);
  if (status==="review") {
    expect(job.initiative.review.final).toBe(final+"\n"+safeguard);
    expect(job.initiative.review).not.toHaveProperty("safeguard");
  } else expect(job.initiative.review).toBeUndefined();
});

it.each(["", "Last change", "Change: ___", "Last change: confirmed", "Last change and color: ___"])(
  "holds an incomplete form even after a ready verdict (%s)",async(line)=>{
    const goal="A card with blank fields for color, last change, and size.";
    const final="Color: ___\n"+line+"\nSize: ___";
    const {store,calls,start,accept}=await setup(i=>i===2?{...audit,final}:replies[i]);
    const data=(await store.run({...start,goal})).data;
    expect(data.objective).toMatchObject({status:"blocked",reason:"opc_trial_hold"});
    expect(data.objective.initiative.review).toBeUndefined();
    expect((await accept(data)).error).toBeTruthy();
    expect(calls).toHaveLength(3);
  },
);

it("does not impose a form on an ordinary list in the brief",async()=>{
  const {store,calls,start}=await setup();
  const run=await store.run({...start,goal:"Reduce rework on sleeves, cuffs and seams."});
  expect(run.data.objective.status).toBe("review");
  expect(JSON.parse(calls[2].messages[1].content)).not.toHaveProperty("requiredRows");
});

it("keeps a requested field list subject to personal data restrictions",async()=>{
  const goal="Phiếu có ô trống cho mẫu, tên khách và màu.";
  const final="Mẫu: ___\nTên khách：___\nMàu: ___";
  const {store,start}=await setup(i=>i===2?{...audit,final}:replies[i]);
  const result=(await store.run({...start,goal})).data;
  expect(result.objective).toMatchObject({status:"blocked",reason:"opc_trial_hold"});
});

it.each([false,true])("separates a repeated brief from a deliverable and retains the decision context (repair=%s)",async repair=>{
  const assignment="Chuẩn bị câu hỏi kiểm tra trước khi tổng kết";
  const {store,calls,start}=await setup(i=>i===0?{...proposal,assignment}:
    i===1?{...draft,work:"Chuẩn bị câu hỏi kiểm tra trước khi ôn tập cùng nhau."}:repair?audit:{...audit,final:assignment+"!"});
  const job=(await store.run(start)).data.objective;
  expect(job.status).toBe(repair?"review":"blocked");
  expect(job.initiative.maker.withheld).toBe(true);
  const input=JSON.parse(calls[2].messages[1].content);
  expect(input).toMatchObject({change:proposal.change,metric:proposal.metric});
  expect(input).not.toHaveProperty("draft");
  expect(job.initiative.review?.final).toBe(repair?audit.final:undefined);
  expect(calls).toHaveLength(3);
});

it("keeps an actual fillable card when its labels follow the brief",async()=>{
  const assignment="Sleeve length in cm and colour";
  const final="Sleeve length in cm: ___ and colour: ___";
  const {store,start}=await setup(i=>i===0?{...proposal,assignment}:i===1?{...draft,work:final}:{...audit,final});
  const job=(await store.run(start)).data.objective;
  expect(job.status).toBe("review");
  expect(job.initiative.maker.work).toBe(final);
});

it.each([0,2])("stops on placeholder-only decision text at stage %s",async stage=>{
  const {store,start,calls}=await setup(i=>i!==stage?replies[i]:
    i===0?{...proposal,change:"_"}:{...audit,final:"___"});
  const job=(await store.run(start)).data.objective;
  expect(job.status).toBe("blocked");
  expect(job.initiative.review).toBeUndefined();
  expect(calls).toHaveLength(stage+1);
});

it.each([
  ["Gửi bản nháp trước khi làm chi tiết", "Phương án: Gửi bản nháp cho chủ duyệt trước khi làm chi tiết."],
  ["Review the sample before committing to production", "Alternative: Review the sample together before committing to production."],
  ["納品前に確認する", "納品前に確認する。"],
])("rejects a ready verdict that rephrases the decision without producing the work: %s",async(change,final)=>{
  const {store,start,accept,calls}=await setup(i=>i===0?{...proposal,change}:i===2?{...audit,final}:draft);
  const data=(await store.run(start)).data;
  expect(data.objective).toMatchObject({status:"blocked",reason:"opc_trial_hold"});
  expect(data.objective.initiative.review).toBeUndefined();
  expect((await accept(data)).error).toBeTruthy();
  expect(calls).toHaveLength(3);
});

it("keeps a substantive example that also quotes the proposed change",async()=>{
  const change="Start with a question about progress";
  const final=change+". What did you manage to do on your own today that you needed help with last time?";
  const {store,start}=await setup(i=>i===0?{...proposal,change}:i===2?{...audit,final}:draft);
  expect((await store.run(start)).data.objective.status).toBe("review");
});

it("uses the owner's words for the reported problem and lets the reviewer challenge the whole proposal",async()=>{
  const goal="I mix up bookings after changes. Draft a confirmation note. No client names.";
  const {store,start,calls}=await setup(i=>i===0?{...proposal,opportunity:"Clients give incorrect requests."}:replies[i]);
  const job=(await store.run({...start,goal})).data.objective;
  expect(job.initiative.plan.opportunity).toBe("I mix up bookings after changes.");
  const options=calls[0].format.properties.opportunity.enum;
  expect(options.every(s=>goal.includes(s))).toBe(true);
  const input=JSON.parse(calls[2].messages[1].content);
  expect(input).toMatchObject({opportunity:job.initiative.plan.opportunity,tradeoff:proposal.tradeoff,test:proposal.test,
    challenge:proposal.challenge,assignment:proposal.assignment,draft});
  expect(JSON.stringify(calls.slice(1))).not.toContain("Clients give incorrect requests.");
  expect(calls).toHaveLength(3);
});

it.each(["Customers keep entering the wrong size.","Khách cung cấp thông tin sai lệch."])(
  "does not pass an unverified attribution through to specialists or the owner · %s",async challenge=>{
    const {store,start,calls,accept}=await setup(i=>i===0?{...proposal,challenge}:replies[i]);
    const data=(await store.run({...start,goal:"I make errors after changes. Help me prevent them."})).data;
    expect(data.objective.status).toBe("blocked");
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(data.objective)).not.toContain(challenge);
    expect((await accept(data)).error).toBeTruthy();
  });

it("withholds the plan and draft if the independent review finds an unsupported premise",async()=>{
  const {store,start,calls,accept}=await setup(i=>i===2?{...audit,verdict:"inventedFact"}:replies[i]);
  const data=(await store.run(start)).data;
  expect(calls[2].format.properties.verdict.enum).toContain("inventedFact");
  expect(data.objective.status).toBe("blocked");
  expect(data.objective.initiative).toEqual({round:1});
  expect((await accept(data)).error).toBeTruthy();
  expect(calls).toHaveLength(3);
});

it("anchors a trial to fields in the reported problem while retaining all requested blanks",async()=>{
  const goal="I sometimes mix up color or quantity. Use blank fields for size, color, quantity and approval. Stop if incomplete.";
  const final="size: ___\ncolor: ___\nquantity: ___\napproval: ___\nStop if incomplete";
  const {store,start,calls}=await setup(i=>i===1?{...draft,work:final}:i===2?{...audit,final}:replies[i]);
  const {objective}=(await store.run({...start,goal})).data;
  expect(objective.status).toBe("review");
  expect(calls[0].format.properties.challenge.enum).toEqual(["color","quantity"]);
  expect(calls[0].format.properties).not.toHaveProperty("test");
  expect(calls[1].format.properties.work).not.toHaveProperty("enum");
  expect(calls[2].format.properties.risk.enum).toEqual(["color","quantity"]);
  expect(calls[2].format.properties.final).not.toHaveProperty("enum");
  const {plan,review}=objective.initiative;
  expect(plan.challenge).toContain("quantity");
  expect(plan.test).toContain(plan.metric);
  expect(review.risk).toContain("color");
  expect(review.final).toBe(final);
});

it.each([0,2])("rejects a field invented by role %i even when the provider ignores the schema",async index=>{
  const goal="Use blank fields for type, color and size.";
  const {store,start,accept,calls}=await setup(i=>i!==index?replies[i]:i===0?
    {...proposal,challenge:"client name"}:{...audit,risk:"client name",final:"type: ___\ncolor: ___\nsize: ___"});
  const data=(await store.run({...start,goal})).data;
  expect(data.objective.status).toBe("blocked");
  expect(data.objective.initiative.review).toBeUndefined();
  expect((await accept(data)).error).toBeTruthy();
  expect(calls).toHaveLength(index+1);
});

it("keeps an independent reviewer from introducing an accusation with a ready verdict",async()=>{
  const {store,start,accept}=await setup(i=>i===2?{...audit,risk:"Customers keep entering the wrong size."}:replies[i]);
  const data=(await store.run(start)).data;
  expect(data.objective.status).toBe("blocked");
  expect(data.objective.initiative).toEqual({round:1});
  expect((await accept(data)).error).toBeTruthy();
});

it("does not turn a withheld draft into evidence for the reviewer",async()=>{
  const {store,start,calls}=await setup(i=>i===1?{...draft,assumption:"Khách gửi thông tin sai."}:replies[i]);
  const {objective}=(await store.run(start)).data;
  expect(objective.initiative.maker.withheld).toBe(true);
  expect(JSON.parse(calls[2].messages[1].content)).not.toHaveProperty("draft");
  expect(objective.initiative.review.final).toBe(audit.final);
});

it.each(["Orders slipped after 2026-12-01.", "I record revisions at https://example.test/orders."])(
  "keeps a verified owner quotation without allowing new claims in the proposal · %s",async quote=>{
    const goal=quote+" Draft a review card.";
    const {store,start}=await setup();
    const {objective}=(await store.run({...start,goal})).data;
    expect(objective.status).toBe("review");
    expect(objective.initiative.plan.opportunity).toBe(quote);
    const unsafe=await setup(i=>i===0?{...proposal,change:"Publish at https://example.test/another."}:replies[i]);
    expect((await unsafe.store.run({...unsafe.start,goal})).data.objective.status).toBe("blocked");
  });

it("keeps additional checklist content with required blanks through reassignment",async()=>{
  const goal="Use blank fields for size, color and finish. Include a checklist to compare each value with the original order.";
  const final="Size: ___\nColor: ___\nFinish: ___\nChecklist\nCompare each value with the original order.\nHold on any discrepancy.";
  const safeguard="Verify size against the signed measurements before cutting.";
  const {store,start,calls,report,accept}=await setup(i=>i===1?{...draft,work:final}:i===2?{...audit,final}:
    i===5?{verdict:"ready",field:"size",safeguard,risk:audit.risk,check:audit.check}:replies[i]);
  const first=(await store.run({...start,goal})).data;
  expect(first.objective.initiative.review.final).toBe(final);
  for (const [i,key] of [[1,"work"],[2,"final"]]) {
    const schema=calls[i].format.properties[key];
    expect(schema.enum).toBeUndefined();
    expect(schema.minLength).toBeLessThan(final.length);
  }
  const second=(await store.run(report((await accept(first)).data,5))).data.objective;
  expect(second.status).toBe("review");
  expect(second.initiative.review.final).toBe(final+"\n"+safeguard);
});

it.each([
  ["Phiếu có 3 ô trống theo đúng yêu cầu.", "review"],
  ["The form has 3 blank fields.", "review"],
  ["The form has 2 blank fields.", "blocked"],
  ["The form has 3 blank fields. Pay $300.", "blocked"],
])("checks counts against the real form after separating inline fields · %s",async(check,status)=>{
  const goal="Use blank fields for part, material and revision.";
  const final="part: ___; material: ___； revision: ___";
  const {store,start}=await setup(i=>i===1?{...draft,work:final}:i===2?{...audit,final,check}:proposal);
  const {objective}=(await store.run({...start,goal})).data;
  expect(objective.status).toBe(status);
  if (status==="review") {
    expect(objective.initiative.review.final).toBe("part: ___\nmaterial: ___\nrevision: ___");
    expect(objective.initiative.maker.work).toBe(objective.initiative.review.final);
  }
});

it.each([
  ["Check whether customers enter wrong units.", "review"],
  ["Verify whether staff give wrong details.", "review"],
  ["Kiểm tra xem khách nhập sai đơn vị không.", "review"],
  ["Check whether customers enter wrong units. Staff give wrong details.", "blocked"],
  ["Check whether customers enter wrong units, but staff give wrong details.", "blocked"],
  ["Customers enter wrong units. Check whether staff give wrong details.", "blocked"],
  ["Could customers enter wrong sizes?", "review"],
  ["If customers enter wrong sizes, can we catch it privately?", "review"],
  ["Nếu khách ghi sai thì phát hiện thế nào?", "review"],
  ["Liệu khách nhập sai không?", "review"],
  ["Customers enter wrong sizes. Can we check?", "blocked"],
  ["Do customers enter wrong sizes? Staff give wrong details.", "blocked"],
  ["If customers enter wrong sizes, staff give wrong details.", "blocked"],
  ["Is it time to fix this? Customers enter wrong sizes.", "blocked"],
])("separates a hypothetical check from a separate unsupported assertion · %s",async(challenge,status)=>{
  const {store,start,calls}=await setup(i=>i===0?{...proposal,challenge}:replies[i]);
  const {objective}=(await store.run(start)).data;
  expect(objective.status).toBe(status);
  expect(calls).toHaveLength(status==="review"?3:1);
});

it.each([
  ["Customers enter wrong sizes.", "Customers enter wrong sizes", "review"],
  ["Customers enter wrong sizes.", "Intake: Customers enter wrong sizes. Verify units.", "review"],
  ["Khách nhập sai kích cỡ.", "Khách nhập sai kích cỡ", "review"],
  ["Customers enter wrong sizes.", "Customers enter wrong addresses", "blocked"],
  ["Customers enter wrong sizes.", "Customers enter wrong sizes. Staff give wrong details.", "blocked"],
  ["Do customers enter wrong sizes?", "Customers enter wrong sizes", "blocked"],
  ["If customers enter wrong sizes, double check.", "Customers enter wrong sizes", "blocked"],
])("uses complete owner evidence for %s → %s",async(problem,challenge,status)=>{
  const {store,start,calls}=await setup(i=>i===0?{...proposal,challenge}:replies[i]);
  const {objective}=(await store.run({...start,goal:problem+" Draft a sizing card."})).data;
  expect(objective.status).toBe(status);
  expect(calls).toHaveLength(status==="review"?3:1);
});

it("the CEO reads the approved custom business type without sharing it with unrelated roles",async()=>{
  const {store,calls,start}=await setup(undefined,undefined,{...profile,template:"custom",businessLabel:"Heirloom restoration"});
  expect((await store.run(start)).data.objective.status).toBe("review");
  const [system,user]=calls[0].messages;
  expect(JSON.parse(user.content)).toMatchObject({businessType:"Heirloom restoration",goal:start.goal});
  expect(system.content).toContain("businessType as context only");
  expect(system.content).toContain("quote businessType exactly");
  expect(system.content).not.toContain("Heirloom restoration");
  expect(JSON.stringify(calls.slice(1))).not.toContain("Heirloom restoration");
});

it.each([
  ["Compare waste for 3D printing", "review"],
  ["Compare 3 samples for 3D printing", "blocked"],
])("validates numbered company names separately from claims in the CEO plan · %s",async(assignment,status)=>{
  const {store,start}=await setup(i=>i===0?{...proposal,assignment}:replies[i],undefined,
    {...profile,template:"custom",businessLabel:"3D printing"});
  expect((await store.run(start)).data.objective.status).toBe(status);
});

it.each(["unknown","realEstate"])("uses localized categories and avoids guessing an unspecified business · %s",async template=>{
  const {store,calls,start}=await setup(undefined,undefined,{...profile,template});
  expect((await store.run(start)).data.objective.status).toBe("review");
  const [system,user]=calls[0].messages;
  expect(JSON.parse(user.content).businessType).toBe(template);
  expect(system.content).toContain("Localize the business category");
  expect(system.content).toContain("If unknown, do not infer it");
  expect(system.content).not.toContain("quote businessType exactly");
});

it.each([
  ["Tạo phiếu có ô trống cho mẫu, màu men, số lượng, thay đổi cuối và điều kiện dừng trước đóng gói.",
    "mẫu: ___ màu men: ___ số lượng: ___ thay đổi cuối: ___ điều kiện dừng trước đóng gói: ___",
    "mẫu: ___\nmàu men: ___\nsố lượng: ___\nthay đổi cuối: ___\nđiều kiện dừng trước đóng gói: ___",
    "Phiếu có 5 ô trống theo yêu cầu."],
  ["Use blank fields for job ID, size, quantity and approval. Hold if incomplete.",
    "Job ID: ___; Size: __\tQuantity: ____   Approval: ___\nHold if incomplete.\nCheck against the order.",
    "Job ID: ___\nSize: __\nQuantity: ____\nApproval: ___\nHold if incomplete.\nCheck against the order.",
    "The form has 4 blank fields."],
  ["空欄：名称、材料、確認。","名称：___ 材料：___ 確認：___","名称：___\n材料：___\n確認：___",audit.check],
])("separates compact requested rows before handing the draft to the reviewer · %s",async(goal,work,expected,check)=>{
  const {store,start,calls}=await setup(i=>i===1?{...draft,work}:i===2?{...audit,final:work,check}:proposal);
  const {objective}=(await store.run({...start,goal})).data;
  expect(objective.status).toBe("review");
  expect(objective.initiative.maker.work).toBe(expected);
  expect(JSON.parse(calls[2].messages[1].content).draft.work).toBe(expected);
  expect(objective.initiative.review.final).toBe(expected);
  expect(calls).toHaveLength(3);
});

it.each([
  "Size: ___ Color: ___",
  "Size: ___ Wrong color: ___ Finish: ___",
  "Size: ___ Color: ___ Color: ___ Finish: ___",
  "Size: ___ Color: red Finish: ___",
  "Size: ___ Color: ___ Finish: ___ Name: ___",
  "Size: ___ Color: ___ Finish: ___\nPay $300.",
])("keeps incomplete, ambiguous or unsupported compact drafts on hold · %s",async work=>{
  const goal="Use blank fields for size, color and finish.";
  const {store,start,calls}=await setup(i=>i===1?{...draft,work}:i===2?{...audit,final:work}:proposal);
  const {objective}=(await store.run({...start,goal})).data;
  expect(objective.status).toBe("blocked");
  expect(objective.initiative.review).toBeUndefined();
  if (calls.length===3) expect(JSON.parse(calls[2].messages[1].content)).not.toHaveProperty("draft");
});
