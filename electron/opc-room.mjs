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

export function buyerStep(job,vi) {
  const {target,question}=job.room.at(-1);
  if (job.measurements?.at(-1)?.gap===0 ||
      job.answers.some(a=>a.warnings?.length) || job.roles.some(k=>k==="finance" || k==="sales")) return;
  const film=job.answers.find(a=>a.key==="film")?.film;
  if (!film) return;
  const text=question.normalize("NFC");
  if (target==="film" && /kiểm tra.{0,32}trước khi.{0,38}tài trợ|check.{0,24}before.{0,28}sponsor/iu.test(text)) {
    return vi?"Phòng phim rà quyền sử dụng hình ảnh, nhạc và quyền chiếu thử. Chuẩn bị bản xem riêng và danh sách hạng mục tài trợ để chủ doanh nghiệp duyệt trước khi liên hệ.":
      "Production checks visual, music and preview rights. Prepare a private preview and proposed sponsor deliverables for owner approval before contact.";
  }
  if (target!=="ken" || !/(?:phép thử|cách thử|thử nghiệm) (?:rẻ|ít tốn kém) nhất|\b(?:cheapest|lowest[ -]cost) (?:test|experiment)\b/iu.test(text)) return;
  const lead=job.roles.includes("marketing")?
    (vi?"Tiếp thị chuẩn bị lời mời. Chủ doanh nghiệp kiểm tra quyền và duyệt trước khi chia sẻ.":
      "Marketing prepares the invitation. The owner checks rights and approves any sharing."):
    (vi?"Chủ doanh nghiệp chuẩn bị lời mời và kiểm tra quyền trước khi chia sẻ.":
      "The owner prepares the invitation and checks rights before sharing.");
  return [lead,job.summary.decision,job.summary.next].join(" ");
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
