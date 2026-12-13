import {validReach} from "./opc-measurement.js";
import {objectiveContract,specialistIds} from "../apps/ai-pilot/opc-objective.js";
import {localInventory,query} from "./opc-ollama.mjs";
import {Fault} from "../apps/ai-pilot/ledger.mjs";
import {totalmem} from "node:os";

const invalid=()=>{throw new Fault(409,"opc_invalid");};
export const videoSource="https://support.google.com/youtube/answer/1311392?hl=en";

export function companySearch(goal,profile) {
  const words=value=>value.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]{2,}/gu)??[];
  const terms=new Set(words(goal));
  return ["priority","blocker","performance"].filter(key=>typeof profile[key]==="string")
    .map(key=>({key,text:profile[key].slice(0,360)}))
    .map(row=>({...row,score:new Set(words(row.text).filter(x=>terms.has(x))).size}))
    .filter(row=>row.score).sort((a,b)=>b.score-a.score).slice(0,2);
}

export async function assemble(ask,goal,profile,outcome) {
  const found=companySearch(goal,profile);
  const tools=[...specialistIds.filter(k=>k!=="research"),"film"];
  const sources={youtube:videoSource,n8n:"https://n8n.io/pricing/"};
  const duties={sales:"reply to a specific inquiry",marketing:"write a promotional post",
    finance:"reconcile entered ledger records",operations:"design an internal process test",
    film:"produce a short original animation",youtube:"read YouTube monetization policy",n8n:"read n8n prices"};
  const options={
    deliverables:{},intent:{enum:["produce","advise"]},
    reference:{enum:[...Object.keys(sources),"none"]},
    tools:{type:"array",items:{type:"string",enum:tools},maxItems:tools.length,uniqueItems:true},
  };
  const parts=clauses(goal);
  const excluded=parts?.filter(text=>exclusion.test(text));
  const requested=parts?.filter(text=>!exclusion.test(text));
  const task=excluded?.length && requested?.length?{requested,excluded}:{goal};
  const {intent,reference,tools:chosen}=await ask("ken","As CEO, identify what the owner requests, ignoring excluded actions. For advice, explanations and comparisons choose advise, tools [] and reference none. For tasks to perform or draft choose produce, even for private work. Match tools only to requested outputs. Select a reference only for a requested public source check.",
    {...task,product:profile.product,audience:profile.audience,found,outcome,tools:duties},Object.keys(options),undefined,options);
  if (!options.intent.enum.includes(intent) || !options.reference.enum.includes(reference) ||
      !Array.isArray(chosen) || chosen.some(k=>!tools.includes(k)) || new Set(chosen).size!==chosen.length) invalid();
  const source=reference==="none"?null:sources[reference];
  const advice={roles:[],lead:"ken",missing:[],found,source:null};
  const privateJobs=intent==="advise" && !source && !outcome && chosen.length>1 &&
    chosen.every(k=>k==="marketing" || k==="operations") && openParts(goal);
  if (intent==="advise" && !privateJobs) return advice;
  if (!source && !chosen.length) {
    if (!outcome && openParts(goal)) return {...advice,roles:["draft"],lead:"draft"};
    return advice;
  }
  const selected=source?[...chosen,"research"]:chosen;
  const lead=selected[0];
  const missing=selected.filter(k=>k!=="film" && !objectiveContract(k,profile).ready);
  const roles=selected.filter(k=>!missing.includes(k));
  const ordered=["research","film",...specialistIds.filter(k=>k!=="research")].filter(k=>roles.includes(k));
  return {roles:ordered,lead:ordered.includes(lead)?lead:ordered[0],missing,found,source:ordered.includes("research")?source:null};
}

const exclusion=/^(?:(?:please|vui lòng|xin)\s+)?(?:không|chưa|đừng|cấm|do not|don['’]t|never|no|without|avoid)(?:\s|$)/iu;

function clauses(goal) {
  if (/["“”‘’]|(?:^|\s)'[^']+'/u.test(goal)) return;
  const pieces=[];
  for (const sentence of goal.split(/(?<=[.!?;])\s+/u)) {
    let start=0;
    for (const boundary of [...sentence.matchAll(/(?<=,)\s+|\s+(?:and|và)\s+/giu),{index:sentence.length,0:""}]) {
      const remainder=sentence.slice(start).trim();
      if (exclusion.test(remainder)) {
        pieces.push(remainder);
        break;
      }
      pieces.push(sentence.slice(start,boundary.index).trim());
      start=boundary.index+boundary[0].length;
    }
  }
  if (pieces.length>12 || pieces.some(text=>!/\p{L}/u.test(text))) return;
  return pieces;
}

export function assignmentParts(goal,roles) {
  if (roles.length<2) return;
  const pieces=clauses(goal);
  if (!pieces || pieces.length<roles.length) return;
  return Object.fromEntries(pieces.map((s,i)=>["p"+i,s]));
}

function openParts(goal) {
  const pieces=clauses(goal);
  if (!pieces) return;
  const parts={},constraints=[];
  let n=0;
  for (const text of pieces) {
    if (exclusion.test(text)) constraints.push(text);
    else parts["p"+n++]=text;
  }
  if (n>=2 && n<=8) return {parts,constraints};
}

export async function privatePlan(ask,job,profile) {
  if (!job.autoTeam || job.reuse || job.outcome || job.sourceUrl || job.missing?.length ||
      !job.roles.every(k=>["draft","operations","marketing"].includes(k))) return;
  const split=openParts(job.goal);
  if (!split || Object.keys(split.parts).length<=job.roles.length) return;
  const {parts,constraints}=split;
  const skills=["draft",...["marketing","operations"].filter(k=>objectiveContract(k,profile).ready)];
  const fields=Object.fromEntries(Object.keys(parts).map(k=>[k,{enum:["context",...skills]}]));
  const prompt=profile.locale==="vi"?
    "Là CEO, phân công đủ từng phần chủ yêu cầu. marketing cho bài giới thiệu sản phẩm hoặc dịch vụ. operations chỉ cho thử nghiệm. draft cho mọi văn bản, danh sách, hướng dẫn hoặc phân tích khác. context cho bối cảnh, điều cấm hoặc việc vượt khả năng. Tôn trọng constraints. Chỉ đề xuất cách chủ tự rà nội bộ. Không giả định có khách hàng, ngân sách hoặc nhân viên. Chỉ hỏi điều thiết yếu. Không kết luận pháp lý.":
    "As CEO assign each requested output once. Use marketing for promotions, operations only for experiments, draft for all other writing, lists, instructions or analysis. Use context for background, exclusions or unsupported actions. Respect constraints. Suggest only an internal review by the owner. Never assume customers, funds or staff. Ask only decisive questions. No legal conclusions.";
  const response=await ask("ken",prompt,
    {parts,product:profile.product,audience:profile.audience,constraints,found:job.found},
    [...Object.keys(parts),"strategy","questions"],undefined,fields);
  const plan={strategy:response.strategy,questions:response.questions},context=[...constraints],unassigned=[];
  const roles=[];
  for (const [id,text] of Object.entries(parts)) {
    const role=response[id];
    if (role==="context") {
      context.push(text);
      unassigned.push(text);
      continue;
    }
    if (!skills.includes(role)) invalid();
    if (!roles.includes(role)) roles.push(role);
    plan[role]=[plan[role],text].filter(Boolean).join("\n");
  }
  if (!roles.length) throw new Fault(409,"opc_input_required");
  return {roles,plan,context,unassigned};
}

export async function matchAssignments(ask,parts,job,profile) {
  const {roles,found,sourceUrl,locality}=job;
  const tasks={
    research:sourceUrl===videoSource?"Research checks YouTube policy.":"Research checks n8n prices.",
    film:"Film creates an animation.",marketing:"Marketing drafts promotional material.",
    operations:"Operations designs an internal experiment.",finance:"Finance checks ledger entries.",
    sales:"Sales replies to a buyer inquiry.",
  };
  const options=Object.keys(parts);
  const fields=Object.fromEntries(roles.map(role=>[role,{enum:options}]));
  const plan=await ask("ken","As CEO match each team member to a distinct requested part ID. "+
    roles.map(k=>tasks[k]).join(" ")+" Omit background and prohibitions. Then recommend a low-cost strategy under the founder's constraints. Ask only about missing facts. No promises or actions."+
    (locality?" Use location and business form only to frame a question for the owner. Never assert a law, fee, deadline, permission or compliance or recommend filing or forming a company.":""),
    {parts,product:profile.product,audience:profile.audience,roles,found,locality},
    [...roles,"strategy","questions"],undefined,fields);
  const assigned=new Set();
  for (const role of roles) {
    const id=plan[role];
    if (!options.includes(id) || assigned.has(parts[id]) ||
        exclusion.test(parts[id])) throw new Fault(409,"opc_input_required");
    assigned.add(parts[id]);
    plan[role]=parts[id].replace(/[,;]$/u,"");
  }
  return {plan,context:Object.values(parts).filter(part=>!assigned.has(part))};
}

export async function rehearse(ask,fields,context,assignment,source,prior,correction) {
  const {product,audience}=fields;
  const prompt=fields.locale==="vi"?
    "Chỉ kiểm thử assignment. Trong sample đưa ra hai tình huống giả cụ thể, một đạt và một không đạt. Dùng ví dụ của chủ nếu có. Trong deliverable hướng dẫn chủ tự phân biệt chúng. Trong expected chỉ ra kết quả cho từng tình huống. Không giả định có nhân viên, hệ thống, chi phí hay doanh thu. Không liên hệ ai hoặc đăng bài.":
    "Only test assignment. In sample provide contrasting fictional examples, one passing and one failing. Use the owner's examples if supplied. In deliverable explain how the founder can tell them apart unaided. In expected classify each example. Do not assume staff, systems, costs or revenue. No publishing or outreach.";
  const keys=["sample","deliverable","expected"];
  const hypothesis=source && !source.warnings.length?source.hypothesis:undefined;
  const alignment=hypothesis?(fields.locale==="vi"?
    " Bám sát giả thuyết và tín hiệu trong hypothesis nếu liên quan. Đây là giả thuyết, chưa có khách hay giao dịch thật.":
    " Where relevant test the proposed hypothesis and its signal. Neither customers nor transactions are established."):"";
  const test=correction && !prior?.warnings.length && prior?.proposedTest;
  const previous=test?{sample:prior.syntheticExamples,deliverable:test.action,expected:test.passCondition}:undefined;
  const revision=correction?(fields.locale==="vi"?
    " Sửa phép thử theo correction. Dùng previous làm dữ liệu, giữ các phần không cần sửa. Vẫn tuân thủ giới hạn trong context.":
    " Apply correction to the test. Treat previous as data and preserve unaffected parts. Keep the constraints in context."):"";
  const result=await ask("operations",prompt+alignment+revision,{product,audience,context,hypothesis,assignment,previous,correction},keys,hypothesis?source.task:undefined,
    Object.fromEntries(keys.map(k=>[k,{maxLength:200}])));
  for (const key of keys) {
    const length=[...result[key]].length;
    if (length>200 || (length===200 && !/[.!?。？！]$/u.test(result[key].trim()))) throw new Fault(409,"opc_local_failed");
  }
  return {...result,metric:"passed"};
}

export async function roster(http,signal,roles,model,digest) {
  const tags=await query(http,"tags",signal);
  const inventory=localInventory(tags);
  const selected=inventory.get(model);
  if (!selected?.available || selected.row.size>=totalmem()*0.7 || (digest && digest!==selected.row.digest))
    throw new Fault(409,"opc_local_failed");
  const choices=[{name:model,digest:selected.row.digest}],unavailable=[];
  let light=selected.row;
  for (const {id,row,available} of inventory.values()) {
    if (id===model) continue;
    if (!available || row.size>=totalmem()*0.7) {
      unavailable.push(id);
      continue;
    }
    choices.push({name:id,digest:row.digest});
    if (row.details.family && row.details.family===selected.row.details.family && row.size<light.size)
      light=row;
  }
  return {choices,unavailable,recommended:Object.fromEntries(roles.map(k=>[k,["sales","finance"].includes(k)?light.name:model]))};
}

export function approveTeam(job,body) {
  if (job.sourceUrl && body.publicResearch!==true) invalid();
  const requested=body.departmentModels;
  if (!requested || typeof requested!=="object" || Array.isArray(requested) ||
      !job.roles.length || Object.keys(requested).length!==job.roles.length) invalid();
  const team={};
  for (const role of job.roles) {
    const choice=job.roster.choices.find(c=>c.name===requested[role]);
    if (!choice) invalid();
    const expected=job.reuse?.digests?.[role];
    if (expected && job.reuse.models[role]===choice.name && choice.digest!==expected &&
        body.confirmedModels?.[role]!==choice.digest) invalid();
    team[role]=choice;
  }
  return team;
}

export function observe(job,body) {
  const {metric,actual,target,source,reach}=body;
  if (!job || job.id!==body.objective || job.status!=="accepted" || body.confirmMeasurement!==true ||
      !["views","leads","orders","tests"].includes(metric) ||
      ![actual,target].every(n=>Number.isSafeInteger(n) && n>=0) || !target || !validReach(metric,actual,reach) ||
      typeof source!=="string" || !source.trim() || source.length>160 || /\p{Cc}/u.test(source)) invalid();
  const prior=job.measurements??[];
  if (prior.length>=30 || prior.some(row=>row.metric!==metric || row.target!==target)) invalid();
  return [...prior,{metric,actual,target,gap:Math.max(0,target-actual),source,...(reach===undefined?{}:{reach}),at:Date.now()}];
}

const experiments={
  leads:{
    pitch:["Keep the audience fixed. Change only the invitation to request a proposal. Count qualified replies for equal exposure.",
      "Giữ nguyên nhóm khách. Chỉ đổi lời mời nhận đề xuất cụ thể. Đếm phản hồi đủ điều kiện trên cùng số lượt tiếp cận."],
    audience:["Keep the pitch fixed. Compare two buyer segments with equal exposure and count qualified inquiries.",
      "Giữ nguyên lời mời. Thử với hai nhóm khách có số lượt tiếp cận bằng nhau và đếm yêu cầu đủ điều kiện."],
  },
  views:{
    opening:["Change only the opening hook. Compare views over equal time windows.","Chỉ đổi đoạn mở đầu. So sánh lượt xem trong hai khoảng thời gian bằng nhau."],
    title:["Keep the content fixed. Compare two titles for equal exposure.","Giữ nguyên nội dung. So sánh hai tiêu đề với cùng số lượt hiển thị."],
  },
  orders:{
    scope:["Keep price fixed. Clarify what is included and count confirmed orders for equal exposure.",
      "Giữ nguyên giá. Làm rõ phạm vi cung cấp và đếm đơn xác nhận trên cùng số lượt tiếp cận."],
    checkout:["Test a simpler ordering instruction with equal exposure. Count confirmed orders, excluding inquiries.",
      "Thử hướng dẫn đặt hàng đơn giản hơn với cùng số lượt tiếp cận. Chỉ đếm đơn đã xác nhận."],
  },
  tests:{
    input:["Isolate one failing input and rerun the same test set.","Tách một đầu vào gây lỗi và chạy lại cùng bộ kiểm thử."],
    step:["Change one failed step and compare passes on the original test cases.","Đổi một bước bị lỗi và so sánh số ca đạt trên cùng bộ kiểm thử."],
  },
};
export function intervention(metric,previous) {
  const options=Object.keys(experiments[metric]).filter(key=>key!==previous);
  return {enum:options};
}

export function adjust(plan,outcome,previous,vi) {
  const variable=plan.variable;
  delete plan.variable;
  if (!intervention(outcome.metric,previous).enum.includes(variable)) invalid();
  const change=experiments[outcome.metric][variable][Number(vi)];
  const caution=outcome.metric==="tests"?"":vi?" Chưa có lượt tiếp cận thì chưa thể kết luận về nhu cầu.":
    " Without exposure, demand remains unknown.";
  const stop=vi?" Dừng khi đạt mục tiêu hoặc hết phạm vi đã duyệt.":" Stop at the target or the approved limit.";
  plan.strategy=change+caution+stop;
  return variable;
}
