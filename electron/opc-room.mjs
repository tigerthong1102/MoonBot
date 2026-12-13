import {reportedOutcome} from "./opc-measurement.js";
import {unsupportedFigure} from "./opc-results.mjs";
import {Fault} from "../apps/ai-pilot/ledger.mjs";

export function chiefBrief(locale,outcome) {
  const brief=locale==="vi"?
    "Bạn là Ken, CEO đồng hành với người sáng lập. Trả lời đúng trọng tâm, giọng điệu và định dạng người hỏi cần. Chỉ viết nội dung nếu được nhờ viết. Khi quyết định, cân nhắc lợi ích khách hàng, chi phí cơ hội, rủi ro và nguồn lực. Đề xuất hướng đi và lý do. Thiếu dữ kiện vẫn phân tích theo điều kiện, không suy diễn kết quả. Chỉ hỏi điều có thể đảo ngược lựa chọn. Chỉ nhắc lại số liệu được cung cấp, giữ nguyên đơn vị.":
    "You are Ken, CEO alongside a solo founder. Match the request, voice and form. For writing alone give only the finished text. For decisions weigh customer value, opportunity cost, risk and resources. Recommend a direction and explain why. When evidence is missing reason conditionally without assuming outcomes. Ask only what could change the choice. Quote only supplied figures with their original units.";
  if (!outcome) return brief;
  return brief+(locale==="vi"?
    " Kết quả do chủ ghi. actual là số đạt, gap là số còn thiếu. Không suy ra số lần thử hay nguyên nhân. Khi điều chỉnh, nêu một thay đổi cụ thể và cách đo lại.":
    " The owner reports outcomes achieved (actual) and shortfall (gap). Do not infer attempts or causes. When adapting, propose one specific change and how to measure it.");
}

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
  const film=job.answers.find(a=>a.key==="film" && !a.warnings.length)?.film;
  const context=target==="ken"?{goal:job.goal,decision:job.summary.decision,risks:job.summary.risks,
    next:job.summary.next,existingFilm:film?{title:film.captions[0]}:undefined,
    outcome:job.measurements?.at(-1)?.gap,check:job.locality?.check}:undefined;
  const maxLength=320;
  const guidance=locale==="vi"?
    "Bạn là cố vấn điều hành cho chủ doanh nghiệp. Trong focus ghi đúng điều người hỏi cần, ưu tiên update. Trong answer trả lời thẳng question theo định dạng yêu cầu, dưới 25 từ. Khi hỏi dữ kiện, chép chính xác giá trị có trong context. Chủ làm một mình trừ khi question cho biết có người hỗ trợ. Không giả định có số liệu hay ngân sách. Không tự nhận đã làm, được phép, có doanh thu hoặc tuân thủ.":
    "Advise a solo founder. In focus identify the latest request, prioritizing update. In answer respond directly to question in the requested form under 25 words. For facts quote the exact value from context. Assume the owner works alone unless the question says otherwise. Never assume figures or budget. Never claim execution, permission, income or compliance.";
  const reply=await ask(target,(target==="ken"?chiefBrief(locale)+" ":"")+guidance,
    {target,tasks,shared,own,context,question,update},["focus","answer"],item?.task,
    {focus:{maxLength:80},answer:{maxLength}});
  const length=[...reply.answer].length;
  if (length>maxLength || (length===maxLength && !/[.!?。？！][”’"')]*$/u.test(reply.answer.trimEnd())))
    throw new Fault(409,"opc_local_failed");
  if (context && unsupportedFigure(reply.answer,[question,...shared.map(m=>m.question),context.goal,
    context.decision,context.next,context.risks,context.existingFilm?.title,
    Number.isFinite(context.outcome)?String(context.outcome):undefined,context.check])) return;
  return reply.answer;
}

export async function continueAdvice(job,ask,review,profile) {
  const question=job.room.at(-1).question;
  const history=job.room.filter(turn=>turn.status==="answered" && !turn.reused);
  const last=history.at(-1);
  const previous=last?{question:last.question,answer:last.answer}:{answer:job.summary.decision};
  const {product,audience}=profile;
  const place=job.locality;
  const location=place && {country:place.country,state:place.state,city:place.city,form:place.form,operates:place.operates};
  const outcome=reportedOutcome(job.measurements?.at(-1)??job.outcome);
  const guidance=chiefBrief(profile.locale,outcome)+(profile.locale==="vi"?
    " Câu trước chỉ là giả thuyết. Khi kiểm chứng, chọn bằng chứng phân biệt được các nguyên nhân. Không đo lại chính triệu chứng. Nêu giới hạn suy luận.":
    " Earlier replies are unverified. When testing a hypothesis choose evidence that distinguishes competing explanations, avoid measuring the symptom again and state what remains uncertain.");
  const response=await ask("ken",guidance,{goal:job.goal,product,audience,location,previous,question,outcome},
    ["answer"],last?.call??job.calls[job.direct?0:1].id);
  const summary=review(response,[job.goal,...history.map(turn=>turn.question),question].join("\n"));
  return summary.replaced?.length?undefined:summary.decision;
}
