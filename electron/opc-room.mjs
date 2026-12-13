import {Fault} from "../apps/ai-pilot/ledger.mjs";

function requireRoom(job,body) {
  const advisory=job?.advisory && !job.team && !job.roles.length && !job.answers.length &&
    job.summary?.decision && !job.summary.replaced?.length;
  if (!job?.autoTeam || !(job.team || advisory) || job.id!==body.objective || !["accepted","review"].includes(job.status))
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

export async function discuss(job,ask,locale) {
  const {target,question}=job.room.at(-1);
  const tasks=job.answers.map(a=>({role:a.key,checked:!!a.checkedAt && !a.warnings.length,needsChanges:!!a.warnings.length}));
  const item=job.answers.find(a=>a.key===target);
  const shared=job.room.slice(0,-1).filter(m=>m.status==="answered" && !m.reused).slice(-2)
    .map(({target,question,answer})=>({target,question,answer:answer.slice(0,500)}));
  const previous=shared.at(-1);
  const suffix=previous?.target===target && question.startsWith(previous.question)?
    question.slice(previous.question.length):"";
  const update=/^[\s\p{P}]/u.test(suffix)?suffix.trim():undefined;
  if (update) delete previous.answer;
  const privateRole=target==="sales" || target==="finance";
  const own=item && !item.warnings.length?{assignment:job.plan[target],next:item.next,
    draft:privateRole?undefined:item.deliverable.slice(0,800)}:undefined;
  const context=target==="ken"?{goal:job.goal,decision:job.summary.decision,risks:job.summary.risks,
    outcome:job.measurements?.at(-1)?.gap,check:job.locality?.check}:undefined;
  const maxLength=320;
  const guidance=locale==="vi"?
    "Trong focus ghi ràng buộc của câu hỏi, ưu tiên update. Trong answer nêu cách làm và dấu hiệu cụ thể để chọn phương án bằng một câu dưới 25 từ. Không mặc định có nhân sự, tiền hay dữ liệu. Không tự nhận đã làm, được phép, có doanh thu hoặc tuân thủ.":
    "In focus identify the constraint in the question, prioritizing update. In answer respond in one sentence under 25 words. Give a method and a decision criterion using only available resources. Never claim execution, permission, income or compliance.";
  const reply=await ask(target,guidance,
    {target,tasks,shared,own,context,question,update},["focus","answer"],item?.task,
    {focus:{maxLength:80},answer:{maxLength}});
  const length=[...reply.answer].length;
  if (length>maxLength || (length===maxLength && !/[.!?。？！][”’"')]*$/u.test(reply.answer.trimEnd())))
    throw new Fault(409,"opc_local_failed");
  return reply.answer;
}

export async function continueAdvice(job,ask,review,profile) {
  const question=job.room.at(-1).question;
  const last=job.room.findLast(turn=>turn.status==="answered" && !turn.reused);
  const previous=last?{question:last.question,answer:last.answer}:{answer:job.summary.decision};
  const {product,audience}=profile;
  const place=job.locality;
  const location=place && {country:place.country,state:place.state,city:place.city,form:place.form,operates:place.operates};
  const guidance="You are Ken, CEO for a solo founder. Respond only to the latest question in the requested form. Treat the previous answer as unverified. If asked how to check something, give the first concrete check and the evidence still needed. A discrepancy is a reason to investigate, never proof of a cause. No diagnosis, claims of execution or tax or legal conclusions. Respect the founder's constraints.";
  const response=await ask("ken",guidance,{goal:job.goal,product,audience,location,previous,question},
    ["answer"],last?.call??job.calls[1].id);
  const summary=review(response,[job.goal,previous.question,question].filter(Boolean).join("\n"));
  if (summary.replaced?.length) throw new Fault(409,"opc_local_failed");
  return summary.decision;
}
