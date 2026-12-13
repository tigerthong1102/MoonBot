// Model selection is distinct from the text shown to a customer. Never interpolate
// a model-supplied question, promise or unsupported payment status in these fields.
const topics={
  needs:["What outcome matters most to you?","Kết quả nào quan trọng nhất với bạn?"],
  workflow:["How would you like to organize the work?","Bạn muốn sắp xếp công việc như thế nào?"],
  collaboration:["How would the people involved share the work?","Bạn muốn những người tham gia phối hợp công việc như thế nào?"],
  format:["What file format would you like to receive?","Bạn muốn nhận tệp ở định dạng nào?"],
  inputs:["What materials do you already have for this project?","Bạn đã có những tài liệu nào cho công việc này?"],
};
const pending={
  setupAccess:["simultaneous use and any setup fees","khả năng dùng đồng thời và phí cài đặt nếu có"],
  timingPrice:["both the requested deadline and price","cả thời hạn bàn giao lẫn mức giá bạn đề nghị"],
  setup:["setup and any related fees","việc cài đặt và các khoản phí liên quan"],
  timing:["the requested timeline and delivery terms","thời gian và điều kiện bàn giao"],
  pricing:["the requested price and payment terms","mức giá và điều kiện thanh toán khách đề nghị"],
  scope:["the requested scope","phạm vi công việc bạn cần"],
  access:["access and usage limits","quyền truy cập và giới hạn sử dụng"],
};
const invitations={
  needs:["Reply with what you need most.","Hãy trả lời và cho biết điều bạn cần nhất."],
  questions:["Reply with any questions you have.","Bạn có thắc mắc gì? Hãy trả lời để trao đổi thêm."],
};
const channels={email:["email","email"],post:["a community post","bài đăng trong cộng đồng"],message:["a direct message","tin nhắn trực tiếp"]};
const timing={sameDay:["on the day of approval, after the owner approves","trong ngày, sau khi chủ doanh nghiệp duyệt"],
  nextDay:["the day after owner approval","vào ngày sau khi chủ doanh nghiệp duyệt"]};
const salesActions={
  decision:{
    scope:["Compare the draft with the approved offer.","Đối chiếu bản nháp với phạm vi đã duyệt."],
    terms:["Review the quote before replying.","Rà lại điều khoản báo giá trước khi trả lời."],
  },
  risks:{
    request:["The buyer's requests still need confirmation.","Yêu cầu của khách còn cần xác nhận."],
    quote:["A quote alone does not establish a sale.","Chỉ có báo giá thì chưa thể xác nhận đơn hàng."],
  },
  next:{
    verify:["Check the original terms and mark unanswered questions.","Kiểm tra điều khoản gốc và đánh dấu câu hỏi chưa có lời giải đáp."],
    clarify:["List what needs clarification before replying to the buyer.","Liệt kê những điểm cần làm rõ trước khi trả lời khách."],
  },
};
const pick=(set,key,vi)=>Object.hasOwn(set,key)?set[key][Number(vi)]:undefined;
const choices=values=>({enum:Object.keys(values)});
// Keep specialized questions available only when the inquiry supports them.
// Unrecognized language falls back to clarifying the buyer's needs and scope.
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
    actions.decision.confirm=["Ask the owner for terms before discussing a price.","Xin xác nhận điều khoản từ chủ doanh nghiệp trước khi trao đổi giá."];
    actions.risks.missing=["The record has no approved quote.","Hồ sơ chưa có báo giá đã duyệt."];
  }
  if (roles.includes("operations")) actions.next.operations=[
    "Confirm who will carry out the proposed steps and record the outcome.",
    "Xác nhận người thực hiện các bước đề xuất và ghi lại kết quả.",
  ];
  if (roles.includes("marketing")) actions.next.marketing=[
    "Check the campaign copy against the approved product description before publication.",
    "Đối chiếu nội dung tiếp thị với mô tả sản phẩm đã duyệt trước khi đăng.",
  ];
  if (roles.includes("research")) actions.risks.research=[
    "A competitor's published price does not establish customer demand.",
    "Giá công khai của đối thủ chưa chứng minh được nhu cầu của khách.",
  ];
  return {
    schema:Object.fromEntries(Object.entries(actions).map(([key,options])=>[key,choices(options)])),
    resolve(summary,vi) {
      const replaced=[],result={};
      for (const [key,set] of Object.entries(actions)) {
        const text=pick(set,summary[key],vi);
        if (!text) replaced.push(key);
        result[key]=text??Object.values(set)[0][Number(vi)];
      }
      return replaced.length?{...result,replaced}:result;
    },
  };
}

export function campaignReview(fields,answer,warnings) {
  const vi=fields.locale==="vi";
  const extra=answer.deliverable.normalize("NFC").replaceAll(fields.product.normalize("NFC"),"");
  if (/(?:mới|đã|vừa)\s+(?:chính thức\s+)?(?:ra mắt|phát hành|có mặt)|(?:thử|sử dụng|dùng|đăng ký|tải) ngay|\b(?:just launched|now available|available now|already released|try (?:it )?now|sign up today)\b/iu.test(extra))
    warnings.push("availability");
  const cta=pick(invitations,answer.cta,vi);
  const channel=pick(channels,answer.channel,vi);
  const when=pick(timing,answer.next,vi);
  if (!cta || !channel || !when) warnings.push("incomplete");
  if (cta) answer.deliverable=answer.deliverable.trim()+"\n"+cta;
  answer.next=channel && when?(vi?"Đề xuất dùng ":"Suggested channel is ")+channel+", "+when+".":"";
  delete answer.channel;
  delete answer.cta;
}

export function salesReview(fields,answer,warnings) {
  const vi=fields.locale==="vi";
  const question=pick(topics,answer.deliverable,vi);
  const check=pick(pending,answer.pending,vi);
  const allowed=salesSchema(fields);
  if (!question || !check || !allowed.deliverable.enum.includes(answer.deliverable) ||
      !allowed.pending.enum.includes(answer.pending)) warnings.push("unverified_reference");
  if (!warnings.length) answer.topic=answer.deliverable;
  else delete answer.pending;
  const hello=vi?"Chào "+fields.customer+",":"Hi "+fields.customer+",";
  const scope=check?(vi?"Mình cần kiểm tra thêm về ":"I need to check ")+check+".":"";
  answer.deliverable=[hello,fields.product,...(warnings.length?[]:[scope,question])].join("\n");
  answer.basis=fields.question;
  answer.next=vi?"Đối chiếu từng yêu cầu của khách với phạm vi và điều khoản đã duyệt.":"Check each customer request against the approved scope and terms.";
}

const trialMetrics={
  passed:["Test cases that produced the expected result","Số trường hợp thử cho kết quả đúng dự kiến"],
  rework:["Test cases that needed manual correction","Số trường hợp thử phải sửa thủ công"],
  missing:["Sample records with missing information","Số bản ghi mẫu thiếu thông tin"],
  conflicts:["Conflicts detected in the sample data","Số xung đột phát hiện trong dữ liệu mẫu"],
};
export const operationsSchema={metric:choices(trialMetrics)};

function proposesOutreach(text) {
  const value=text.normalize("NFC").toLowerCase().replace(/\s+/gu," ")
    .replace(/\b(?:do not|don't|never|without) (?:call(?:ing)?|messag(?:e|ing)|phon(?:e|ing)|text(?:ing)?|send(?:ing)?|contact(?:ing)?|publish(?:ing)?|email(?:ing)?)\b/gu,"")
    .replace(/(?:không|chưa) (?:liên hệ|gọi|nhắn tin) (?:khách hàng|khách|studio|đối tác) (?:hay|hoặc) (?:liên hệ|gọi|nhắn tin)(?=\s)/gu,"")
    .replace(/(?:không|chưa) (?:gửi|nhắn tin|liên hệ|gọi(?: điện| cho)?|đăng bài)(?=\s|$|[.!?,;])/gu,"")
    // Exempt only the action with an explicit test destination. Keep any
    // following instructions in the text so a second recipient is checked.
    .replace(/\b(?:send (?:(?!(?:to|and|then|email|contact|call) )[\p{L}\d-]+ ){0,12}to |call )(?:the |a )?(?:local |mock |sandbox |test )+(?:api|endpoint|server|inbox)\b(?! (?:and|or) (?:to )?(?:(?:the|all|our|each|every|a) ){0,2}(?:clients?|customers?|studios?|owners?|buyers?|partners?)\b)/gu," ")
    .replace(/(?:^|(?<=\s))gửi (?:(?!(?:đến|cho|tới|và|rồi|gọi|gửi) )[\p{L}\d-]+ ){0,12}(?:đến|tới|cho) (?:máy chủ|api|endpoint|hộp thư) (?:thử nghiệm|giả lập|cục bộ)(?! (?:và|hoặc) (?:cho |đến |tới )?(?:tất cả |các |từng )?(?:khách|studio|đối tác|người mua))(?=\s|$|[.!?,;])/gu," ");
  return /(?:^|[^\p{L}])(?:gửi|nhắn tin|gọi (?:điện|cho|khách|từng|studio|đối tác|người mua)|liên hệ (?:với|từng|các|khách|studio|đối tác|người mua|chủ)|đăng (?:bài|lên))(?=\s|$)/u.test(value) ||
    /\b(?:send|reach out to|publish|contact(?! (?:permissions?|lists?|details?|information|records?)\b)|call (?:each|the|every|all|customers?|clients?))\b/u.test(value) ||
    /(?:^|[.!?,;] |\b(?:then|and|to|please) )(?:e-?mail|message|text|phone|call|dm) (?!response|draft|template|volume|count|rate)/u.test(value);
}

// A generated action and measurement sit between owner approval and a check of
// actual results. Neither the plan nor a draft authorizes external execution.
export function operationsReview(fields,answer,warnings) {
  const vi=fields.locale==="vi";
  const action=answer.deliverable.trim();
  const metric=pick(trialMetrics,answer.metric,vi);
  if (proposesOutreach(action)) {
    warnings.push("outreach");
    answer.deliverable=vi?"Cần sửa bước liên hệ bên ngoài. Chưa gửi nội dung nào.":"Revise the outreach step. Nothing has been sent.";
    answer.basis=fields.goal;
    answer.next=vi?"Đề xuất bước thử nội bộ. Kiểm tra quyền liên hệ của từng người trước khi trao đổi.":
      "Propose an internal test. Verify permission for each recipient before any outreach.";
    delete answer.metric;
    return;
  }
  if (!metric || /^\d+[.)]/u.test(action) ||
      /\b(?:already|at least|minimum|call them)\b|ít nhất|tối thiểu|đã liên hệ|đã hoàn thành/iu.test(action)) warnings.push("incomplete");
  answer.deliverable=(vi?[
    "1. Trước khi bắt đầu, chủ doanh nghiệp duyệt phạm vi, nguồn lực và lịch thực hiện.",
    "2. Sau khi duyệt, chủ doanh nghiệp thực hiện bước sau · "+action,
    "3. Cuối kỳ thử nghiệm, chủ doanh nghiệp ghi kết quả thực tế, kể cả số 0 · "+(metric??"Cần chọn lại chỉ số."),
  ]:[
    "1. Before starting, the owner approves the scope, resources and schedule.",
    "2. After approval, the owner carries out this step · "+action,
    "3. At the end of the trial, the owner records actual results, including zero · "+(metric??"Choose a valid measure."),
  ]).join("\n");
  answer.basis=fields.goal;
  answer.next=vi?"Kiểm tra danh sách và quyền liên hệ trước mọi trao đổi bên ngoài.":"Verify the contact list and permissions before any external outreach.";
  delete answer.metric;
}
