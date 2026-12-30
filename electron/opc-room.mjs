import {textForControlCheck} from "../apps/ai-pilot/opc-ken-turn.mjs";
import {reportedOutcome,latestAdviceTurn} from "./opc-measurement.js";
import {unsupportedFigure} from "./opc-results.mjs";
import {Fault} from "../apps/ai-pilot/ledger.mjs";

export function writingBrief(goal,locale) {
  const writing=/^(?:(?:hãy|vui lòng|please|por favor,?)\s+)?(?:viết|soạn(?: thảo)?|write|draft|compose|escreva|redija)\s/iu;
  if (!writing.test(goal.normalize("NFC").trim())) return;
  return locale==="vi"?
    "Bạn là người viết bản nháp cho chủ doanh nghiệp. Trong answer viết trực tiếp cho người đọc, chỉ đưa nguyên văn thành phẩm theo goal, không đăng hoặc gửi đi. Gọi đúng tên chủ đề. Dùng chi tiết từ đề bài, giữ nguyên đơn vị. Nếu ít thông tin, viết một câu ngắn. Bỏ lời dẫn, nhãn, hashtag không được yêu cầu, nội dung chưa biết và lời hứa về kết quả.":
    "Write only the requested private draft. Speak directly to the readers as the founder. Mention the subject from goal verbatim. With sparse input write just one short, inviting sentence. Omit prefaces, unsolicited hashtags, promises, announcements and all details not stated in goal. Do not interpret an ambiguous term. Never send or publish.";
}

export function chiefBrief(locale,planning=false,withSkill=false) {
  const brief=locale==="vi"?
    "Bạn là Ken, CEO đồng hành với người sáng lập. Trả lời đúng trọng tâm, giọng điệu và định dạng người hỏi cần. Khi soạn thảo, chỉ viết nội dung được yêu cầu. Không tự hứa sẽ gửi, giao hàng hay liên hệ. Khi quyết định, xét nhu cầu khách hàng. Đối chiếu từng phương án với điều kiện mới nhất của chủ trước khi xếp hạng. Nếu không có phương án đạt, nói rõ và dừng. Chủ duyệt mọi khoản chi. Chất vấn giả định, tìm bước có thể bỏ trước khi tự động hóa, tính cả rủi ro và công làm lại. Đề xuất hướng đi và lý do. Thiếu dữ kiện vẫn phân tích theo điều kiện, không suy diễn kết quả. Chỉ hỏi điều có thể đảo ngược lựa chọn. Chỉ nhắc lại số liệu được cung cấp, giữ nguyên đơn vị.":
    "You are Ken, CEO alongside a solo founder. Match the request, voice and form. When writing, give only the requested text. Never add promises to send, deliver or follow up. For decisions start from the customer need. Test each option against the latest owner constraints before ranking it. If none qualifies, say why and hold. Only the owner approves spending. Challenge assumptions, remove needless work before automating, and count risks and rework. Recommend a direction and explain why. When evidence is missing reason conditionally without assuming outcomes. Ask only what could change the choice. Quote only supplied figures with their original units.";
  if (!planning) return brief;
  if (locale==="vi") {
    const common=brief+" Ưu tiên đề bài hiện tại. Khi được hỏi cách làm, đưa ngay một bước cụ thể chủ có thể tự thử an toàn và dấu hiệu để đánh giá. Ưu tiên quan sát không làm thay đổi sản phẩm. Nêu giới hạn của phép thử. Khi giải thích, định nghĩa thật chính xác và ngắn gọn. Khi quyết định, nêu phương án ưu tiên một lần, lý do, cách thử giới hạn và điều kiện dừng. ";
    const check=" lợi nhuận sau chi phí với hiện trạng trong điều kiện tương đương. Không tự đặt số liệu, ngưỡng hay thời hạn. ";
    return withSkill
      ? common+"Riêng quyết định kinh doanh, so"+check+"Chỉ dùng hồ sơ khi đúng chủ đề. Nếu được nhờ viết, chỉ trả bản nháp hoàn chỉnh từ dữ kiện đã có, bỏ qua phần phân tích và các chi tiết còn thiếu."
      : common+"Kiểm chứng bằng cách so"+check+"Chỉ dùng hồ sơ công ty khi đúng chủ đề.";
  }
  return brief+
    " Prioritize the current request. When asked for a method, give one safe, concrete action the owner can try now and an observable check. Prefer non-destructive observation. State the limits of the test. For explanations give a precise, concise definition. For decisions test one reversible change against a comparable baseline and give a stop signal. For profit goals include costs and lost sales. Ask for missing alternatives before comparing. Use qualitative terms when data is missing. Leave scale, prices and timing to the owner. For writing requests return only the finished draft with known details, omitting analysis.";
}

export function adaptationBrief(locale) {
  return locale==="vi"?
    "Bạn là Ken. Chủ vừa báo cáo kết quả chưa đạt mục tiêu. Tìm điểm có thể thay đổi trong previousDecision để đạt kết quả tốt hơn cho goal. Trong change mô tả cụ thể cách làm khác đi trong phạm vi chủ yêu cầu, trong check chỉ cách kiểm chứng. Chỉ nêu hành động trong tầm tay, không nhắc lại số liệu.":
    "You are Ken. The owner reports falling short. Find a change to previousDecision that could improve the result for goal. In change describe one feasible adjustment within the requested scope. In check explain how the owner can test it. Do not repeat the figures.";
}

function requireRoom(job,body) {
  const advisory=job?.advisory && !job.team && !job.roles.length && !job.answers.length &&
    job.summary?.decision && !job.summary.replaced?.length;
  if (!job?.autoTeam || !(job.team || advisory) || job.id!==body.objective || !["accepted","review"].includes(job.status))
    throw new Fault(409,"opc_changed");
}

export function trackAnswer(job,turn) {
  const last=job.room?.[turn-1];
  if (!Number.isSafeInteger(turn) || turn<1 || turn!==latestAdviceTurn(job) ||
      last?.status!=="answered" || last.target!=="ken" || !last.answer) throw new Fault(409,"opc_invalid");
  return {...job,trackTurn:turn};
}

export function trackedDecision(job) {
  const turn=job.trackTurn?job.room[job.trackTurn-1]:undefined;
  return turn?turn.question+"\n"+turn.answer:job.summary?.decision;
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
      typeof question!=="string" || !question.trim() || question.length>400 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(textForControlCheck(question).replace(/\n/g,"")))
    throw new Fault(409,"opc_invalid");
  return {...job,returnTo:job.status,status:"running",limit:body.limit,
    room:[...room,{target,question:question.trim(),at:Date.now(),status:"running"}]};
}

export function finishTurn(job,status,reply,replyRevision) {
  const answer=typeof reply==="string"?reply:reply?.answer;
  const fact=reply?.fact;
  const pending=reply?.needsClarification?{needsClarification:true}:{};
  const {returnTo,room,...rest}=job;
  const call=job.calls.at(-1);
  return {...rest,status:returnTo,room:[...room.slice(0,-1),{...room.at(-1),status,answer,...pending,...(fact?{fact}:{}),replyRevision,call:call?.roomTurn===room.length?call.id:undefined}]};
}

function ownerTurns(job, includeUnverified) {
  const current = job.room.at(-1);
  return job.room.slice(0,-1).filter(turn => !turn.reused &&
    (turn.status === "answered" || (includeUnverified && ["unverified","failed"].includes(turn.status) && turn.question !== current.question)));
}

export async function discuss(job,ask,locale,referenceFacts=[]) {
  const {target,question}=job.room.at(-1);
  const tasks=job.answers.map(a=>({role:a.key,checked:!!a.checkedAt && !a.warnings.length,needsChanges:!!a.warnings.length}));
  const item=job.answers.find(a=>a.key===target);
  const turns=ownerTurns(job,target==="ken");
  const earlierQuestions=target==="ken" && turns.length>2?turns.slice(0,-2).map(turn=>turn.question):undefined;
  const shared=turns.slice(-2).map(({target,question,answer,status})=>({
    target,question,...(status==="answered"?{answer:answer.slice(0,500)}:{}),
  }));
  const previous=shared.at(-1);
  const suffix=previous?.target===target && question.startsWith(previous.question)?
    question.slice(previous.question.length):"";
  const update=/^[\s\p{P}]/u.test(suffix)?suffix.trim():undefined;
  if (update) delete previous.answer;
  const privateRole=target==="sales" || target==="finance";
  const own=item && !item.warnings.length?{assignment:job.plan[target],next:item.next,
    draft:privateRole?undefined:item.deliverable.slice(0,800)}:undefined;
  if (own && target==="operations" && typeof item.syntheticExamples==="string" && [...item.syntheticExamples].length<=201)
    own.syntheticExamples=item.syntheticExamples;
  const film=job.answers.find(a=>a.key==="film" && !a.warnings.length)?.film;
  const context=target==="ken"?{goal:job.goal,decision:job.summary.decision,risks:job.summary.risks,
    next:job.summary.next,existingFilm:film?{title:film.captions[0]}:undefined,
    outcome:job.measurements?.at(-1)?.gap,check:job.locality?.check}:undefined;
  const maxLength=320;
  const guidance=locale==="vi"?
    "Bạn là cố vấn điều hành cho chủ doanh nghiệp. Trong focus ghi đúng điều người hỏi cần, ưu tiên update. Trong answer trả lời thẳng question theo định dạng yêu cầu, dưới 25 từ. Khi hỏi dữ kiện, chép chính xác giá trị có trong context. Chủ làm một mình trừ khi question cho biết có người hỗ trợ. Không giả định có số liệu hay ngân sách. Không tự nhận đã làm, được phép, có doanh thu hoặc tuân thủ.":
    "Advise a solo founder. In focus identify the latest request, prioritizing update. In answer respond directly to question in the requested form under 25 words. For facts quote the exact value from context. Assume the owner works alone unless the question says otherwise. Never assume figures or budget. Never claim execution, permission, income or compliance.";
  const constraint=target!=="ken"?undefined:locale==="vi"?
    "Chủ tự làm một mình. Không giả định có nhóm, khách hoặc số liệu. Ưu tiên cách tự kiểm tra theo tiêu chí cụ thể, trừ khi người hỏi nêu nguồn lực khác.":
    "Assume only the founder is available. Prefer a solo check with a concrete criterion unless the owner specifies other resources.";
  const ownerContext=target!=="ken"?"":locale==="vi"?
    " Đọc earlierQuestions, shared rồi question theo thứ tự. Nếu chủ sửa một dữ kiện, chỉ thay dữ kiện đó và giữ các yêu cầu còn lại.":
    " Read earlierQuestions, shared, then question in order. Apply owner corrections only to conflicting facts. Preserve all other requirements.";
  const reply=await ask(target,(target==="ken"?chiefBrief(locale)+" ":"")+guidance+ownerContext,
    {target,tasks,earlierQuestions,shared,own,context,question,update,constraint},["focus","answer"],item?.task,
    {focus:{maxLength:80},answer:{maxLength}});
  const length=[...reply.answer].length;
  if (length>maxLength || (length===maxLength && !/[.!?。？！][”’"')]*$/u.test(reply.answer.trimEnd())))
    throw new Fault(409,"opc_local_failed");
  if (context && unsupportedFigure(reply.answer,[question,...turns.map(m=>m.question),context.goal,...referenceFacts,
    context.decision,context.next,context.risks,context.existingFilm?.title,
    Number.isFinite(context.outcome)?String(context.outcome):undefined,context.check])) return;
  return reply.answer;
}

export async function continueAdvice(job,ask,review,profile) {
  const question=job.room.at(-1).question;
  const history=ownerTurns(job,true);
  const last=history.at(-1);
  const earlierQuestions=history.length>1?history.slice(-5,-1).map(turn=>turn.question):undefined;
  const previous=last && last.status!=="answered"?{question:last.question}:last?
    {question:last.question,answer:last.answer,...(last.fact?{fact:last.fact}:{})}:{answer:job.summary.decision};
  const {product,audience}=job.independent?{}:profile;
  const place=job.locality;
  const location=place && {country:place.country,state:place.state,city:place.city,form:place.form,operates:place.operates};
  const outcome=reportedOutcome(job.measurements?.at(-1)??job.outcome);
  const vi=profile.locale==="vi";
  const current=vi?
    " Chỉ trả lời question theo định dạng mới nhất. goal, earlierQuestions và previous là lịch sử. Ưu tiên thông tin mới nhất của chủ. Dùng ghi chú found làm dữ kiện khi phù hợp.":
    " Answer only question in its requested format. Treat goal, earlierQuestions and previous as history. Prefer the latest owner facts. Use relevant facts in found.";
  const guidance=chiefBrief(profile.locale)+current+(outcome?(vi?
    " Câu hỏi về số liệu: chọn status theo đại lượng được hỏi. gap = còn thiếu, actual = đã đạt, target = mục tiêu, reach = đã tiếp cận, summary = tổng hợp. Chỉ chọn advice nếu chủ muốn lời khuyên. Không viết số trong lời khuyên.":
    " For measurements select the requested field in status. gap = shortfall, actual = achieved, target = goal, reach = exposure, summary = overview. Choose advice only when advice is requested. No numbers in advice."):(vi?
    " Câu trước chỉ là giả thuyết. Khi kiểm chứng, chọn bằng chứng phân biệt được các nguyên nhân. Không đo lại chính triệu chứng. Nêu giới hạn suy luận.":
    " Earlier replies are unverified. When testing a hypothesis choose evidence that distinguishes competing explanations, avoid measuring the symptom again and state what remains uncertain."));
  const recall=earlierQuestions && !outcome?(vi?
    " Nếu question hỏi lại một chi tiết, chỉ ghi giá trị đó. Không lặp câu lệnh hoặc bản nháp.":
    " If question asks for one earlier detail, give just that value. Omit commands and drafts."):"";
  const fields=["actual","gap","target"];
  if (outcome?.metric==="leads") fields.push("reach");
  const found=job.found?.length?job.found:undefined;
  const response=await ask("ken",guidance+recall,{goal:job.goal,product,audience,location,found,earlierQuestions,previous,question,outcome},
    outcome?["answer","status"]:["answer"],last?.call??job.calls[job.direct?0:1]?.id,
    outcome?{status:{enum:["advice","summary",...fields]}}:undefined);
  if (outcome && response.status!=="advice") {
    const unknown=vi?"Chưa ghi nhận số người đã tiếp cận.":"Reach not recorded.";
    if (fields.includes(response.status)) {
      const value=outcome[response.status];
      return {fact:response.status,answer:value===undefined?unknown:String(value)};
    }
    if (response.status!=="summary") return;
    const label=vi?{actual:"Số thực tế",target:"Mục tiêu",gap:"Còn thiếu",reach:"Đã tiếp cận"}:
      {actual:"Actual",target:"Target",gap:"Shortfall",reach:"Reach"};
    return {fact:"summary",answer:fields.map(k=>outcome[k]===undefined?unknown:label[k]+" "+outcome[k]).join(" · ")};
  }
  const summary=review(response,[job.goal,...history.map(turn=>turn.question),question].join("\n"));
  if (summary.replaced?.length) return;
  return response.needsClarification?{answer:summary.decision,needsClarification:true}:summary.decision;
}
