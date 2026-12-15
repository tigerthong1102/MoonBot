import nativeText from "./native-text.cjs";

const translations=new Map([["en",nativeText.englishText]]);
export function specialistText(locale) {
  const language=nativeText.nativeLanguage(locale)??"en";
  if (!translations.has(language)) translations.set(language,nativeText.createNativeText({saved:language}));
  return translations.get(language).t;
}

// Model selection is distinct from the text shown to a customer. Never interpolate
// a model-supplied question, promise or unsupported payment status in these fields.
const topics={
  sunlight:"kenGoal.topics.sunlight",
  plants:"kenGoal.topics.plants",
  bookingRoles:"kenGoal.topics.bookingRoles",
  sharedCalendar:"kenGoal.topics.sharedCalendar",
  needs:"kenGoal.topics.needs",
  workflow:"kenGoal.topics.workflow",
  collaboration:"kenGoal.topics.collaboration",
  format:"kenGoal.topics.format",
  inputs:"kenGoal.topics.inputs",
};
const pending={
  payment:"kenGoal.pending.payment",
  setupAccess:"kenGoal.pending.setupAccess",
  timingPrice:"kenGoal.pending.timingPrice",
  setup:"kenGoal.pending.setup",
  timing:"kenGoal.pending.timing",
  pricing:"kenGoal.pending.pricing",
  scope:"kenGoal.pending.scope",
  access:"kenGoal.pending.access",
};
const invitations={
  needs:"kenGoal.invitations.needs",
  questions:"kenGoal.invitations.questions",
};
const channels={email:"kenGoal.channels.email",post:"kenGoal.channels.post",message:"kenGoal.channels.message"};
const timing={sameDay:"kenGoal.timing.sameDay",
  nextDay:"kenGoal.timing.nextDay"};
const salesActions={
  decision:{
    scope:"kenGoal.salesActions.scope",
    terms:"kenGoal.salesActions.terms",
  },
  risks:{
    request:"kenGoal.salesActions.request",
    quote:"kenGoal.salesActions.quote",
  },
  next:{
    verify:"kenGoal.salesActions.verify",
    clarify:"kenGoal.salesActions.clarify",
  },
};
const pick=(set,key,t)=>Object.hasOwn(set,key)?t(set[key]):undefined;
const choices=values=>({enum:Object.keys(values)});
export function salesSchema(fields) {
  const q=fields.question.normalize("NFC").toLowerCase();
  const context=q+" "+fields.product.normalize("NFC").toLowerCase();
  const setup=/cài đặt|thiết lập|\b(?:set[ -]?up|installation|install)\b/u.test(q);
  const sharedUse=/(?:dùng|sử dụng|áp dụng) cho (?:[2-9]|[1-9]\d+|hai|ba|bốn|nhiều) (?:người|nhiếp ảnh gia|nhân viên|tài khoản|thành viên)|\b(?:can|could) (?:two|three|multiple|[2-9]|[1-9]\d+) (?:photographers|users|people|staff members|employees) (?:use|share|access|log in)\b/u.test(q);
  const access=sharedUse || /(?:dùng|sử dụng|truy cập|đăng nhập|dùng cho).{0,64}(?:cùng lúc|đồng thời)|cùng sử dụng|dùng chung|người dùng|quyền truy cập|\b(?:multi[- ]user|simultaneous access|user limit|shared access|use it together|access rights|concurrent users)\b/u.test(q);
  const timeline=q.replace(/\d+\s*giờ (?:có )?nắng|\bhours? of (?:direct )?(?:sun|sunlight)\b/gu,"");
  const time=/thời hạn|bao lâu|giao hàng|giao trong|\d+\s*(?:ngày|giờ|tuần)|\b(?:delivery|deadline|hours?|days?|by tomorrow)\b/u.test(timeline);
  const priceText=q.replace(/(?:báo giá|giá này) (?:có )?(?:bao )?gồm (?:phí )?(?:cài đặt|thiết lập)|\b(?:quote|price) (?:include[sd]?|cover[s]?) (?:the )?(?:set[ -]?up|installation)\b/gu,"");
  const price=/giảm giá|chiết khấu|báo giá|mức giá|giá này|giá bao nhiêu|\b(?:discount|price|pricing|quote|how much)\b/u.test(priceText);
  const payment=/thanh toán|trả góp|đặt cọc|\b(?:pay|payment|deposit|installments?)\b/u.test(q);
  const file=/tệp|định dạng|thiết kế|in ấn|\b(?:files?|format|design|pdf|printing)\b/u.test(context);
  const calendar=/lịch (?:hẹn|chụp|đặt)|đặt lịch|\b(?:scheduling|calendars?|appointments?|bookings?)\b/u.test(context);
  const plants=/cây (?:cảnh|trồng|trong nhà)|chăm sóc cây|làm vườn|\b(?:houseplants?|plant care|gardening)\b/u.test(context);
  const topicsForBuyer=access && calendar?["sharedCalendar","bookingRoles"]:
    access?["collaboration","workflow"]:file?["format","inputs"]:plants?["plants","sunlight"]:["needs","workflow"];
  const checks=[];
  const concurrent=sharedUse || /cùng lúc|đồng thời|cùng sử dụng|\b(?:simultaneous|together|concurrent)\b/u.test(q);
  if (setup && access && concurrent) checks.push("setupAccess");
  else {
    if (setup) checks.push("setup");
    if (access) checks.push("access");
  }
  if (time && price) checks.push("timingPrice");
  else if (time || price) checks.push(time?"timing":"pricing");
  if (payment) checks.push("payment");
  return {deliverable:{enum:topicsForBuyer},pending:{enum:checks.length?checks:["scope"]}};
}
export const campaignSchema={cta:choices(invitations),channel:choices(channels),next:choices(timing)};
export function salesActionsFor(roles,quote) {
  if (!roles.includes("sales")) return;
  const {decision,risks,next}=salesActions;
  const actions={decision:{...decision},risks:{...risks},next:{...next}};
  if (!quote) {
    delete actions.decision.terms;
    delete actions.risks.quote;
    actions.decision.confirm="kenGoal.salesActions.confirm";
    actions.risks.missing="kenGoal.salesActions.missing";
  }
  if (roles.includes("operations")) actions.next.operations="kenGoal.salesActions.operations";
  if (roles.includes("marketing")) actions.next.marketing="kenGoal.salesActions.marketing";
  if (roles.includes("research")) actions.risks.research="kenGoal.salesActions.research";
  return {
    schema:Object.fromEntries(Object.entries(actions).map(([key,options])=>[key,choices(options)])),
    resolve(summary,locale) {
      const t=specialistText(locale);
      const replaced=[],result={};
      for (const [key,set] of Object.entries(actions)) {
        const text=pick(set,summary[key],t);
        if (!text) replaced.push(key);
        result[key]=text??t(Object.values(set)[0]);
      }
      return replaced.length?{...result,replaced}:result;
    },
  };
}

export function usableFilmCopy(text,title) {
  const normalize=value=>value.normalize("NFC").toLowerCase().replace(/\s+/gu," ").trim();
  const copy=normalize(text),name=normalize(title);
  if (!name || !copy.includes(name) || copy.replace(name,"").trim().length<10) return false;
  return !declinesWork(copy);
}

export function declinesWork(text) {
  const copy=text.normalize("NFC").toLowerCase().replace(/\s+/gu," ").trim();
  const refusal=/\b(?:i|we) (?:cannot|can['’]t|refuse to|(?:am |are )?unable to) (?:write|draft|comply|fulfil[l]?|assist|provide|help|complete|create|generate|respond|process)\b/u;
  const rejected=/(?:không thể (?:thực hiện|đáp ứng|xử lý) (?:được )?yêu cầu|(?:tôi|chúng tôi|mình) không thể (?:hỗ trợ|giúp|cung cấp|viết|tạo)|dữ liệu đầu vào.{0,80}vi phạm chính sách)/u;
  return refusal.test(copy) || rejected.test(copy);
}

export function campaignReview(fields,answer,warnings,invitation) {
  const t=specialistText(fields.locale);
  const extra=answer.deliverable.normalize("NFC").replaceAll(fields.product.normalize("NFC"),"");
  if (/(?:mới|đã|vừa)\s+(?:chính thức\s+)?(?:ra mắt|phát hành|có mặt)|(?:thử|sử dụng|dùng|đăng ký|tải) ngay|\b(?:just launched|now available|available now|already released|try (?:it )?now|sign up today)\b/iu.test(extra))
    warnings.push("availability");
  const cta=invitation??pick(invitations,answer.cta,t);
  const channel=pick(channels,answer.channel,t);
  const when=pick(timing,answer.next,t);
  if (!cta || !channel || !when) warnings.push("incomplete");
  if (cta && !warnings.length) answer.deliverable=answer.deliverable.trim()+"\n"+cta;
  answer.next=channel && when?t("kenGoal.campaignChannel",{channel,when}):"";
  delete answer.channel;
  delete answer.cta;
}

export function salesReview(fields,answer,warnings) {
  const t=specialistText(fields.locale);
  const design=/(?:thiết kế|\bdesign\b)/iu.test(fields.product.normalize("NFC"));
  const question=design && answer.deliverable==="inputs"?
    t("kenGoal.designInputs"):
    pick(topics,answer.deliverable,t);
  const checks={...pending};
  if (design) {
    checks.scope="kenGoal.design.scope";
  }
  if (/giảm giá|chiết khấu|\bdiscount\b/iu.test(fields.question.normalize("NFC"))) {
    checks.pricing="kenGoal.design.pricing";
    checks.timingPrice="kenGoal.design.timingPrice";
  }
  const check=pick(checks,answer.pending,t);
  const allowed=salesSchema(fields);
  if (!question || !check || !allowed.deliverable.enum.includes(answer.deliverable) ||
      !allowed.pending.enum.includes(answer.pending)) warnings.push("unverified_reference");
  const hello=t("kenGoal.salesHello",{customer:fields.customer});
  const lines=[hello,fields.product];
  const options=allowed.pending.enum;
  const ordered=warnings.length?options:[answer.pending,...options.filter(key=>key!==answer.pending)];
  if (!warnings.length) {
    answer.topic=answer.deliverable;
    if (ordered.length>1) answer.otherChecks=ordered.slice(1);
    const items=ordered.map(key=>pick(checks,key,t));
    const list=new Intl.ListFormat(nativeText.nativeLanguage(fields.locale)??"en").format(items);
    lines.push(t("kenGoal.salesCheck",{scope:list}),question);
  } else delete answer.pending;
  answer.deliverable=lines.join("\n");
  answer.basis=fields.question;
  const task=t("kenGoal.salesChecklist");
  answer.next=[task,...ordered.map(key=>"• "+pick(checks,key,t))].join("\n");
}

const trialMetrics={
  passed:"kenGoal.trialMetrics.passed",
  rework:"kenGoal.trialMetrics.rework",
  missing:"kenGoal.trialMetrics.missing",
  conflicts:"kenGoal.trialMetrics.conflicts",
};
export const operationsSchema={metric:choices(trialMetrics)};

export function proposesOutreach(text) {
  const normalized=text.normalize("NFC").toLowerCase().replace(/\s+/gu," ");
  const requests=normalized
    .replace(/\b(?:never|don't|do not|without) (?:ask(?:ing)?|invit(?:e|ing)|request(?:ing)?)\b/gu,"")
    .replace(/(?:không|chưa|đừng) (?:mời|nhờ|yêu cầu|liên hệ) /gu," ");
  if (/\b(?:ask|invite|request) (?:(?:all|each|our|your|the|every|a|existing|potential) ){0,3}(?:customers?|clients?|buyers?|partners?|studios?|guests?|users?)\b/u.test(requests) ||
      /(?:^|[^\p{L}])(?:mời|nhờ|yêu cầu|liên hệ) (?:(?:các|từng|mọi|tất cả) )?(?:khách|đối tác|studio|người dùng|người mua|học viên)(?!\p{L})/u.test(requests)) return true;
  const value=normalized
    .replace(/\b(?:presence of|contains?|requires?|check for|missing|valid) (?:both )?(?:e-?mail and phone|phone and e-?mail)(?= (?:fields?|for|in|on|numbers?)\b|[.,;:]|$)/gu," ")
    .replace(/\b(?:do not|don't|never|without) (?:call(?:ing)?|messag(?:e|ing)|phon(?:e|ing)|text(?:ing)?|send(?:ing)?|contact(?:ing)?|publish(?:ing)?|email(?:ing)?)\b/gu,"")
    .replace(/(?:không|chưa) (?:liên hệ|gọi|nhắn tin) (?:khách hàng|khách|studio|đối tác) (?:hay|hoặc) (?:liên hệ|gọi|nhắn tin)(?=\s)/gu,"")
    .replace(/(?:không|chưa) (?:gửi|nhắn tin|liên hệ|gọi(?: điện| cho)?|đăng (?:bài|tải|lên))(?=\s|$|[.!?,;])/gu,"")
    // Exempt only the action with an explicit test destination. Keep any
    // following instructions in the text so a second recipient is checked.
    .replace(/\b(?:send (?:(?!(?:to|and|then|email|contact|call) )[\p{L}\d-]+ ){0,12}to |call )(?:the |a )?(?:local |mock |sandbox |test )+(?:api|endpoint|server|inbox)\b(?! (?:and|or) (?:to )?(?:(?:the|all|our|each|every|a) ){0,2}(?:clients?|customers?|studios?|owners?|buyers?|partners?)\b)/gu," ")
    .replace(/(?:^|(?<=\s))gửi (?:(?!(?:đến|cho|tới|và|rồi|gọi|gửi) )[\p{L}\d-]+ ){0,12}(?:đến|tới|cho) (?:máy chủ|api|endpoint|hộp thư) (?:thử nghiệm|giả lập|cục bộ)(?! (?:và|hoặc) (?:cho |đến |tới )?(?:tất cả |các |từng )?(?:khách|studio|đối tác|người mua))(?=\s|$|[.!?,;])/gu," ");
  return /(?:^|[^\p{L}])(?:gửi|nhắn tin|gọi (?:điện|cho|khách|từng|studio|đối tác|người mua)|liên hệ (?:với|từng|các|khách|studio|đối tác|người mua|chủ)|đăng (?:bài|tải|lên))(?=\s|$)/u.test(value) ||
    /\b(?:send|reach out to|publish|contact(?! (?:permissions?|lists?|details?|info(?:rmation)?|records?|fields?|data)\b)|call (?:each|the|every|all|customers?|clients?))\b/u.test(value) ||
    /(?:^|[.!?,;] |\b(?:then|and|to|please) )(?:e-?mail|message|text|phone|call|dm) (?!response|draft|template|volume|count|rate|(?:present|absent|missing|field)(?=[,.;:]|$))/u.test(value);
}

// A generated action and measurement sit between owner approval and a check of
// actual results. Neither the plan nor a draft authorizes external execution.
export function operationsReview(fields,answer,warnings,separateSample=false) {
  const t=specialistText(fields.locale);
  const {sample,expected}=answer;
  delete answer.sample;
  delete answer.expected;
  const action=answer.deliverable.trim();
  const metric=pick(trialMetrics,answer.metric,t);
  const sampleInstructions=sample?.replace(/(^|[\s:(])(?:"[^"\r\n]+"|'[^'\r\n]+'|“[^”\r\n]+”|‘[^’\r\n]+’)(?=$|[\s.,;:!?)])/gu,"$1 ");
  const cases=text=>separateSample && text?text.split(/^[AB] · /mu):[text];
  if ([...cases(sampleInstructions),action,...cases(expected)].some(text=>text && proposesOutreach(text.trim()))) {
    warnings.push("outreach");
    answer.deliverable=t("kenGoal.outreachBlocked");
    answer.basis=fields.goal;
    answer.next=t("kenGoal.outreachNext");
    delete answer.metric;
    return;
  }
  if (!metric || /^\d+[.)]/u.test(action) ||
      /\b(?:already|at least|minimum|call them)\b|ít nhất|tối thiểu|đã liên hệ|đã hoàn thành/iu.test(action)) warnings.push("incomplete");
  if (separateSample && !warnings.length) answer.proposedTest={action,passCondition:expected,metric:answer.metric};
  const trial=separateSample?t("kenGoal.testPassCondition",{action,expected}):
    sample && expected?t("kenGoal.testExample",{sample,action,expected}):action;
  answer.deliverable=t("kenGoal.operationsSteps",{action:trial,metric:metric??t("kenGoal.chooseMeasure")});
  answer.basis=fields.goal;
  answer.next=t("kenGoal.operationsNext");
  delete answer.metric;
}
