import {Fault} from "../apps/ai-pilot/ledger.mjs";

function requireRoom(job,body) {
  if (!job?.autoTeam || !job.team || job.id!==body.objective || !["accepted","review"].includes(job.status))
    throw new Fault(409,"opc_changed");
}

export function checkTask(job,body) {
  requireRoom(job,body);
  const item=job.answers.find(a=>a.task===body.task && a.key===body.role);
  if (!item || item.warnings.length || typeof body.checked!=="boolean") throw new Fault(409,"opc_invalid");
  return {...job,answers:job.answers.map(a=>a===item?{...a,checkedAt:body.checked?Date.now():null}:a)};
}

export function openTurn(job,body) {
  requireRoom(job,body);
  const {target,question}=body;
  const room=job.room??[];
  if (room.length>=6 || body.limit!==job.limit+1 || typeof target!=="string" ||
      !(target==="ken" || job.roles.includes(target)) ||
      body.model!==(target==="ken"?job.model:job.team[target].name) ||
      typeof question!=="string" || !question.trim() || question.length>400 || /[\p{Cc}\p{Cf}]/u.test(question.replace(/\n/g,"")))
    throw new Fault(409,"opc_invalid");
  return {...job,returnTo:job.status,status:"running",limit:body.limit,
    room:[...room,{target,question:question.trim(),at:Date.now(),status:"running"}]};
}

export function finishTurn(job,status,answer) {
  const {returnTo,room,...rest}=job;
  const call=job.calls.at(-1);
  return {...rest,status:returnTo,room:[...room.slice(0,-1),{...room.at(-1),status,answer,call:call?.roomTurn===room.length?call.id:undefined}]};
}

export async function discuss(job,ask) {
  const {target,question}=job.room.at(-1);
  const tasks=job.answers.map(a=>({role:a.key,checked:!!a.checkedAt && !a.warnings.length,needsChanges:!!a.warnings.length}));
  const item=job.answers.find(a=>a.key===target);
  const shared=job.room.slice(0,-1).filter(m=>m.status==="answered").slice(-2)
    .map(({target,question,answer})=>({target,question,answer:answer.slice(0,500)}));
  const privateRole=target==="sales" || target==="finance";
  const own=item && !item.warnings.length?{assignment:job.plan[target],next:item.next,
    draft:privateRole?undefined:item.deliverable.slice(0,800)}:undefined;
  const context=target==="ken"?{strategy:job.plan.strategy,decision:job.summary.decision,risks:job.summary.risks,
    outcome:job.measurements?.at(-1)?.gap,check:job.locality?.check}:undefined;
  const reply=await ask(target,
    "Respond to the founder in this private project discussion as the designated team member. Answer the question with a practical proposal and name who should verify it. No external action has occurred. Never assert approval, legal compliance, money or results. A checked draft is not a business outcome. Do not invent details.",
    {target,question,tasks,shared,own,context},["answer"],item?.task);
  return reply.answer;
}
