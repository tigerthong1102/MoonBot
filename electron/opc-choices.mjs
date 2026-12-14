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
  needs:"kenGoal.topics.needs",
  workflow:"kenGoal.topics.workflow",
  collaboration:"kenGoal.topics.collaboration",
  format:"kenGoal.topics.format",
  inputs:"kenGoal.topics.inputs",
};
const pending={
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
  const time=/thời hạn|bao lâu|giao hàng|giao trong|\d+\s*(?:ngày|giờ|tuần)|\b(?:delivery|deadline|hours?|days?|by tomorrow)\b/u.test(q);
  const price=/giảm giá|chiết khấu|báo giá|mức giá|giá này|\b(?:discount|price|pricing|quote)\b/u.test(q);
  const file=/tệp|định dạng|thiết kế|in ấn|\b(?:files?|format|design|pdf|printing)\b/u.test(context);
  const topicsForBuyer=access?["collaboration","workflow"]:file?["format","inputs"]:["needs","workflow"];
  const checks=setup && access?["setupAccess"]:time && price?["timingPrice"]:
    [setup && "setup",access && "access",time && "timing",price && "pricing"].filter(Boolean);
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

export function campaignReview(fields,answer,warnings) {
  const t=specialistText(fields.locale);
  const extra=answer.deliverable.normalize("NFC").replaceAll(fields.product.normalize("NFC"),"");
  if (/(?:mới|đã|vừa)\s+(?:chính thức\s+)?(?:ra mắt|phát hành|có mặt)|(?:thử|sử dụng|dùng|đăng ký|tải) ngay|\b(?:just launched|now available|available now|already released|try (?:it )?now|sign up today)\b/iu.test(extra))
    warnings.push("availability");
  const cta=pick(invitations,answer.cta,t);
  const channel=pick(channels,answer.channel,t);
  const when=pick(timing,answer.next,t);
  if (!cta || !channel || !when) warnings.push("incomplete");
  if (cta) answer.deliverable=answer.deliverable.trim()+"\n"+cta;
  answer.next=channel && when?t("kenGoal.campaignChannel",{channel,when}):"";
  delete answer.channel;
  delete answer.cta;
}

export function salesReview(fields,answer,warnings) {
  const t=specialistText(fields.locale);
  const question=pick(topics,answer.deliverable,t);
  const check=pick(pending,answer.pending,t);
  const allowed=salesSchema(fields);
  if (!question || !check || !allowed.deliverable.enum.includes(answer.deliverable) ||
      !allowed.pending.enum.includes(answer.pending)) warnings.push("unverified_reference");
  if (!warnings.length) answer.topic=answer.deliverable;
  else delete answer.pending;
  const hello=t("kenGoal.salesHello",{customer:fields.customer});
  const scope=check?t("kenGoal.salesCheck",{scope:check}):"";
  answer.deliverable=[hello,fields.product,...(warnings.length?[]:[scope,question])].join("\n");
  answer.basis=fields.question;
  answer.next=t("kenGoal.salesNext");
}

// A generated action and measurement sit between owner approval and a check of
// actual results. Neither the plan nor a draft authorizes external execution.
export function operationsReview(fields,answer,warnings) {
  const t=specialistText(fields.locale);
  const action=answer.deliverable.trim();
  const metric=answer.metric.trim();
  if (metric.length<5 || /\bSOP\b|số (?:lượng )?bước|number of steps/iu.test(metric) || /[\p{N}%≥>]/u.test(metric) || metric===action || /^\d+[.)]/u.test(action) ||
      /\b(?:already|at least|minimum|call them)\b|ít nhất|tối thiểu|đã liên hệ|đã hoàn thành/iu.test(action+" "+metric)) warnings.push("incomplete");
  answer.deliverable=t("kenGoal.operationsSteps",{action,metric});
  answer.basis=fields.goal;
  answer.next=t("kenGoal.operationsNext");
  delete answer.metric;
}
