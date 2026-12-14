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
    finance:"reconcile supplied ledger entries only",operations:"test a process or demand with fictional inputs",
    film:"produce a short original animation"};
  const references={youtube:"check YouTube monetization policy",n8n:"check n8n prices"};
  const options={
    deliverables:{},intent:{enum:["produce","advise"]},company:{enum:["omit","use"]},
    reference:{enum:[...Object.keys(sources),"none"]},
    tools:{type:"array",items:{type:"string",enum:tools},maxItems:tools.length,uniqueItems:true},
  };
  const parts=clauses(goal);
  const excluded=parts?.filter(text=>exclusion.test(text));
  const requested=parts?.filter(text=>!exclusion.test(text));
  const task=excluded?.length && requested?.length?{requested,excluded}:{goal};
  const instruction=profile.locale==="vi"?
    "Là CEO, liệt kê đầu việc được yêu cầu. Bỏ phần bị cấm. Nếu có bất kỳ việc nào cần làm hoặc soạn, kể cả thử nội bộ, chọn produce. Chỉ chọn advise nếu chủ chỉ hỏi ý kiến, khi đó tools rỗng và reference none. tools và references chỉ là lựa chọn. Chỉ ghép việc chủ yêu cầu. finance chỉ để đối chiếu sổ thu chi. Chọn reference khi có yêu cầu kiểm tra nguồn công khai. Chỉ dùng company use khi cần dữ liệu công ty, còn lại chọn omit.":
    "As CEO identify all requested outputs. Ignore excluded actions. Choose produce if ANY work or drafting is requested, even private work. For advice alone choose advise, tools [] and reference none. Tools and references are options. Match explicit assignments only. Use finance only for ledger reconciliation. Select a reference for a requested public source check. Set company to omit unless the saved profile is needed.";
  const {intent,company,reference,tools:chosen}=await ask("ken",instruction,
    {...task,product:profile.product,audience:profile.audience,found,outcome,references,tools:duties},Object.keys(options),undefined,options);
  if (!options.intent.enum.includes(intent) || !options.reference.enum.includes(reference) ||
      !Array.isArray(chosen) || chosen.some(k=>!tools.includes(k)) || new Set(chosen).size!==chosen.length) invalid();
  const namesSource=text=>text.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}]+/u).includes(reference);
  const named=(task.requested??[goal]).some(namesSource);
  const unrelated=!named && (company==="omit" || excluded?.some(namesSource));
  const source=reference==="none" || unrelated?null:sources[reference];
  const advice={roles:[],lead:"ken",missing:[],found,source:null};
  const answer=company==="omit"?{...advice,independent:true,found:[]}:advice;
  if (intent==="advise") {
    const parts=!outcome && chosen.every(k=>k==="marketing" || k==="operations")?openParts(goal):undefined;
    if (parts && (chosen.length>=2 || parts.constraints.length)) {
      if (source || chosen.length<2 || answer.independent) return {...answer,inspectParts:true};
    } else return answer;
  }
  if (!source && !chosen.length) {
    if (!outcome && openParts(goal)) return {...answer,roles:["draft"],lead:"draft"};
    return answer;
  }
  if (answer.independent && !source && !outcome && openParts(goal) &&
      chosen.includes("marketing") && chosen.every(k=>k==="operations" || k==="marketing"))
    return {...answer,roles:chosen.includes("operations")?["draft","operations"]:["draft"],lead:"draft"};
  const selected=source?[...chosen,"research"]:chosen;
  const lead=selected[0];
  const missing=selected.filter(k=>answer.independent?
    ["sales","finance","marketing"].includes(k):k!=="film" && !objectiveContract(k,profile).ready);
  const roles=selected.filter(k=>!missing.includes(k));
  const ordered=["research","film",...specialistIds.filter(k=>k!=="research")].filter(k=>roles.includes(k));
  return {...answer,roles:ordered,lead:ordered.includes(lead)?lead:ordered[0],missing,source:ordered.includes("research")?source:null};
}

const exclusion=/^(?:(?:please|vui lòng|xin)\s+)?(?:không(?! có(?:\s|$))|chưa(?! có(?:\s|$))|đừng|cấm|do not|don['’]t|never|no|without|avoid)(?:\s|$)/iu;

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

const placeGuidance=locality=>locality?" Use location and business form only to frame a question for the owner. Never assert a law, fee, deadline, permission or compliance or recommend filing or forming a company.":"";

export async function privatePlan(ask,job,profile) {
  if (!job.autoTeam || job.reuse || job.outcome || job.sourceUrl || job.missing?.length ||
      !job.roles.every(k=>["draft","operations","marketing"].includes(k))) return;
  const split=openParts(job.goal);
  if (!split || Object.keys(split.parts).length<job.roles.length) return;
  const {parts,constraints}=split;
  const skills=job.independent?(job.roles.includes("operations") || job.inspectParts?["draft","operations"]:["draft"]):[...["operations","marketing"].filter(k=>objectiveContract(k,profile).ready),"draft"];
  const vi=profile.locale==="vi";
  const labels=vi?{operations:"kiểm thử",draft:"soạn thảo",marketing:"quảng bá",context:"bối cảnh"}:{};
  const choices=new Map([...skills,"context"].map(k=>[labels[k]??k,k]));
  const fields=Object.fromEntries(Object.keys(parts).map(k=>[k,{enum:[...choices.keys()]}]));
  const prompt=skills.length===1?(vi?
    "Chọn soạn thảo cho mọi yêu cầu viết nội dung. Chỉ chọn bối cảnh cho thông tin nền. Mọi bản nháp đều riêng tư. Không cần chi tiết bổ sung để viết bản nháp chung.":
    "Assign every writing request to draft. Reserve context for background. The owner will review privately. General writing needs no further inputs."):job.independent?(vi?
    "Giao việc nội bộ theo từng phần. Mọi yêu cầu viết, soạn nội dung hoặc phân tích đều chọn soạn thảo, kể cả khi thiếu chi tiết. Chọn kiểm thử cho thử nghiệm giả lập. Chỉ chọn bối cảnh nếu không có việc cần làm. constraints giới hạn cách làm, không hủy việc soạn nháp.":
    "Assign each writing or analysis request to draft even if details are missing. Assign simulated tests to operations. Only background without a task is context. Constraints limit execution, not preparation of private drafts."):vi?
    "Phân loại từng phần theo việc cần làm. Kiểm thử gồm rà soát và thử nghiệm với dữ liệu giả. Soạn thảo gồm viết và phân tích. Quảng bá chỉ cho giới thiệu sản phẩm. Bối cảnh chỉ cho thông tin nền, việc bị cấm hay ngoài khả năng. Mọi việc làm nội bộ. Tuân thủ constraints. Ghi thứ tự và lý do trong strategy, hỏi dữ liệu thiếu trong questions. Không suy diễn kết quả.":
    "As CEO assign each requested output once. Use operations for checks and experiments, marketing only for product promotion, draft for ordinary writing and analysis. Use context only for background, exclusions or unsupported work. Give a strategy explaining the order of work, then questions about missing inputs. All work stays private for owner review. Respect constraints. No assumptions about staff, customers or funds. No legal conclusions.";
  const clarification=job.inspectParts?(profile.locale==="vi"?
    " Nếu chủ chỉ hỏi ý kiến, chọn bối cảnh cho mọi phần. Trong strategy bắt buộc chọn hướng tạm thời ngay cả khi thiếu dữ liệu. Nêu lý do và dấu hiệu để đổi hướng. Không viết số, thời hạn hay ưu đãi. Nếu có việc cần làm, phân công từng việc.":
    " For advice alone use context for every part. In strategy answer as CEO with a provisional choice, reason and a low-cost check that could change it, even with incomplete evidence. Otherwise assign each requested task."):"";
  const locality=job.independent?undefined:job.locality;
  const data=job.independent?{parts,constraints}:
    {parts,product:profile.product,audience:profile.audience,constraints,found:job.found,locality};
  const response=await ask("ken",prompt+clarification+placeGuidance(locality),data,
    [...Object.keys(parts),"strategy","questions"],undefined,fields);
  const plan={strategy:response.strategy,questions:response.questions},context=[...constraints],unassigned=[];
  const roles=[];
  for (const [id,text] of Object.entries(parts)) {
    const role=choices.get(response[id]);
    if (role==="context") {
      context.push(text);
      unassigned.push(text);
      continue;
    }
    if (!skills.includes(role)) invalid();
    if (!roles.includes(role)) roles.push(role);
    plan[role]=[plan[role],text].filter(Boolean).join("\n");
  }
  if (!roles.length && job.independent && skills.length===1 && !job.inspectParts) {
    return {roles:["draft"],plan:{...plan,draft:Object.values(parts).join("\n")},context:constraints,unassigned:[]};
  }
  if (!roles.length && job.inspectParts) return {roles,answer:plan.strategy};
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
    placeGuidance(locality),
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
  const action=correction?"checkInputs":"deliverable";
  const prompt=fields.locale==="vi"?
    "Chỉ thử assignment trên giấy. sample và contrast là hai đầu vào giả khác nhau, một đủ điều kiện, một thiếu hoặc sai. Theo đúng tiêu chí của chủ. Nếu thiếu, chỉ thay đổi dữ kiện được nêu trong đề, dùng tên trường mô tả rõ ý nghĩa, không tự thêm điều kiện bắt buộc. Không ghi kết quả hay nhãn đạt trong đầu vào. expected là cách xử lý sample, contrastExpected là cách xử lý contrast. Trong "+action+" nêu thao tác kiểm tra chung. Không giả định có hệ thống, nhân viên, chi phí hay doanh thu. Không liên hệ ai hoặc đăng bài.":
    "Test only assignment on paper. Give two distinct fictional inputs in sample and contrast, one meeting the criterion and one missing it. Use only anonymous field labels and present/absent values. Copy the label from assignment. Never write any names, addresses, numbers, IDs or account details. Follow the owner criterion without inventing mandatory fields. Keep verdicts out of inputs. In expected state how to handle sample. In contrastExpected state how to handle contrast. In "+action+" explain the common check. No assumed systems, staff, costs, revenue, publishing or outreach.";
  const cases=["sample","expected","contrast","contrastExpected"];
  const keys=correction?[action,...cases]:[...cases,action];
  const hypothesis=source && !source.warnings.length?source.hypothesis:undefined;
  const alignment=hypothesis?(fields.locale==="vi"?
    " Đối chiếu tín hiệu trong hypothesis. Chỉ dùng hai quan sát giả định đã có sẵn trên giấy. Mô tả dấu hiệu ủng hộ và phản ví dụ, không đề xuất hành động ra ngoài. Chủ chỉ phân loại dữ liệu, không gửi gì. Mọi kết quả là giả định.":
    " Classify two fictional observations already on paper, one supporting the signal in hypothesis and one counterexample. No external steps, outreach or actual outcomes."):"";
  const test=correction && !prior?.warnings.length && prior?.proposedTest;
  const unpack=value=>/^A · (.+)\nB · (.+)$/su.exec(value);
  const inputs=test && unpack(prior.syntheticExamples),outputs=test && unpack(test.passCondition);
  const previous=inputs && outputs?{sample:inputs[1],expected:outputs[1],contrast:inputs[2],contrastExpected:outputs[2],deliverable:test.action}:
    test?{sample:prior.syntheticExamples,deliverable:test.action,expected:test.passCondition}:undefined;
  const revision=correction?(fields.locale==="vi"?
    " Áp dụng correction. Trong checkInputs hãy chỉ rõ cần đối chiếu tiêu chí nào trên hai mẫu. Dùng một câu ngắn bắt đầu bằng động từ. Giữ ví dụ còn phù hợp và tuân thủ context. Không thêm tên, số hoặc ngày cụ thể.":
    " Apply correction. In checkInputs give one concise command naming the criterion to inspect in both samples. Keep valid examples and respect context. No added names, numbers or dates."):"";
  const limits=Object.fromEntries(keys.map(k=>[k,{maxLength:k===action?200:96}]));
  const result=await ask("operations",prompt+alignment+revision,{product,audience,context,hypothesis,assignment,previous,correction},keys,hypothesis?source.task:undefined,limits);
  for (const key of keys) {
    // Rehearsals describe presence or absence. Do not persist or forward
    // plausible contact details even if the model says they are fictional.
    const value=result[key].normalize("NFKC");
    if (/[^\s@]+@[^\s@]+\.[^\s@]+|(?:\p{Nd}[(). +-]*){7}/u.test(value)) throw new Fault(409,"opc_local_failed");
    const length=[...result[key]].length;
    const cap=limits[key].maxLength;
    if (key!==action && /(?:^|\s)[AB] · /u.test(result[key])) throw new Fault(409,"opc_local_failed");
    if (length>cap || (length===cap && !/[.!?。？！]$/u.test(result[key].trim()))) throw new Fault(409,"opc_local_failed");
  }
  const normalized=text=>text.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]/gu,"");
  if (normalized(result.sample)===normalized(result.contrast) ||
      [result.sample,result.contrast].some(text=>/^(?:(?:không )?đạt|(?:không )?hợp lệ|(?:in)?valid|pass(?:ed)?|fail(?:ed)?)\s*[:·–-]/iu.test(text.trim())))
    throw new Fault(409,"opc_local_failed");
  const pair=(a,b)=>"A · "+a.trim()+"\nB · "+b.trim();
  return {sample:pair(result.sample,result.contrast),expected:pair(result.expected,result.contrastExpected),
    deliverable:result[action],metric:"passed"};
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
