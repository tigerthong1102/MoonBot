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
  const film=job.answers.find(a=>a.key==="film" && !a.warnings.length);
  const context=target==="ken"?{decision:job.summary.decision,
    existingFilm:film?{title:film.film.captions[0],next:job.summary.next}:undefined,
    outcome:job.measurements?.at(-1)?.gap,check:job.locality?.check}:undefined;
  const reply=await ask(target,
    "Reply as target. All listed drafts already exist. Reuse them. Give the cheapest next test, responsible role and observable evidence of willingness to pay where relevant. Never report contact, compliance or income. No publication or spending. An internal screening measures quality only. A buyer test requires owner permission and a real buyer. Never request a contract before showing a preview. Keep the answer within 26 words.",
    {target,question,tasks,shared,own,context},["answer"],item?.task);
  if (target==="ken" && film && shared.at(-1)?.answer.trim()===reply.answer.trim()) {
    return job.summary.decision+" "+job.summary.next;
  }
  return reply.answer;
}
