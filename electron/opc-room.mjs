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

export function finishTurn(job,status,answer,replyRevision) {
  const {returnTo,room,...rest}=job;
  const call=job.calls.at(-1);
  return {...rest,status:returnTo,room:[...room.slice(0,-1),{...room.at(-1),status,answer,replyRevision,call:call?.roomTurn===room.length?call.id:undefined}]};
}

export async function discuss(job,ask) {
  const {target,question}=job.room.at(-1);
  const tasks=job.answers.map(a=>({role:a.key,checked:!!a.checkedAt && !a.warnings.length,needsChanges:!!a.warnings.length}));
  const item=job.answers.find(a=>a.key===target);
  const shared=job.room.slice(0,-1).filter(m=>m.status==="answered" && !m.reused).slice(-2)
    .map(({target,question,answer})=>({target,question,answer:answer.slice(0,500)}));
  const previous=shared.at(-1);
  const update=previous?.target===target && question.startsWith(previous.question)?
    question.slice(previous.question.length).trim():undefined;
  const privateRole=target==="sales" || target==="finance";
  const own=item && !item.warnings.length?{assignment:job.plan[target],next:item.next,
    draft:privateRole?undefined:item.deliverable.slice(0,800)}:undefined;
  const context=target==="ken"?{goal:job.goal,decision:job.summary.decision,risks:job.summary.risks,
    outcome:job.measurements?.at(-1)?.gap,check:job.locality?.check}:undefined;
  const maxLength=320;
  const reply=await ask(target,
    "As the requested role, name the requested outcome and binding constraint in focus. In answer respond to that specific question. Adapt to the latest update. Give a concrete method using only available resources and say how to choose or check the result. Never claim execution, permission, income or compliance. Write one concise sentence in answer. No commentary on formatting.",
    {target,tasks,shared,own,context,question,update},["focus","answer"],item?.task,
    {focus:{maxLength:80},answer:{maxLength}});
  if ([...reply.answer].length>=maxLength && !/[.!?。？！][”’"')]*$/u.test(reply.answer.trimEnd()))
    throw new Fault(409,"opc_local_failed");
  return reply.answer;
}
