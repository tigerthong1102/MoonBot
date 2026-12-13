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
  const context=(goal+" "+profile.product).normalize("NFC").toLowerCase();
  const movie=/phim|hoạt hình|\b(?:films?|movies?|animation|animated short|youtube shorts?)\b/u.test(context);
  const youtube=/youtube/u.test(context);
  const source=youtube?videoSource:/\bn8n\b/u.test(context)?"https://n8n.io/pricing/":null;
  const found=companySearch(goal,profile);
  const available=[...specialistIds.filter(k=>k!=="research"||source),...(movie?["film"]:[])];
  const duties={sales:"reply to a specific buyer inquiry",marketing:"draft promotional copy and a channel experiment",
    finance:"reconcile actual ledger entries only",operations:"prepare an internal trial with a measurable check",
    research:youtube?"check YouTube monetization policy":"check n8n pricing",film:"produce an original animated short and a monetization experiment"};
  const options={lead:{enum:available},...Object.fromEntries(available.map(k=>[k,{enum:["skip","use"]}]))};
  const choice=await ask("ken","First select the most important lead department. Then select the smallest team that can deliver the requested work. Choose use for each needed department and skip otherwise. Select at least one. For a movie production request use film. Include research for YouTube monetization. Marketing handles audience growth. Only select sales for a buyer reply and finance for reconciling real transactions. No assumptions about income.",
    {goal,product:profile.product,audience:profile.audience,found,outcome,departments:Object.fromEntries(available.map(k=>[k,duties[k]]))},Object.keys(options),undefined,options);
  if (Object.keys(options).some(k=>!options[k].enum.includes(choice[k]))) invalid();
  const request=goal.normalize("NFC").toLowerCase();
  const explicit={
    film:/(?:sản xuất|dựng|làm|tạo).{0,30}phim|\b(?:make|produce|create|animate)\b.{0,38}\b(?:movie|film|animation|animated short|youtube short)\b/u,
    marketing:/tiếp thị|quảng bá|\b(?:marketing|promote|campaign)\b/u,
    research:/chính sách|nghiên cứu|tra cứu|\b(?:policy|research|pricing)\b/u,
    sales:/trả lời khách|phản hồi khách|\breply to (?:a |the )?(?:buyer|customer)\b/u,
    finance:/đối chiếu (?:dòng tiền|thu chi|sổ)|\breconcile\b/u,
    operations:/quy trình|vận hành|\b(?:workflow|sop)\b/u,
  };
  const requested=available.filter(k=>k===choice.lead || choice[k]==="use" || explicit[k].test(request));
  const production=requested.includes("film");
  const separateOps=explicit.operations.test(request) || /kiểm thử|chất lượng|kiểm định|\b(?:qa|operations|quality|test cases)\b/u.test(request);
  const selected=requested.filter(k=>k!=="operations" || !production || separateOps);
  const missing=selected.filter(k=>k!=="film" && !objectiveContract(k,profile).ready);
  const roles=selected.filter(k=>!missing.includes(k));
  const ordered=["research","film",...specialistIds.filter(k=>k!=="research")].filter(k=>roles.includes(k));
  return {roles:ordered,lead:ordered.includes(choice.lead)?choice.lead:ordered[0],missing,found,source:ordered.includes("research")?source:null};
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
