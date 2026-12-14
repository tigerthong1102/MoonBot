// Model selection is distinct from the text shown to a customer. Never interpolate
// a model-supplied question, promise or unsupported payment status in these fields.
const topics={
  needs:["What outcome matters most to you?","Kết quả nào quan trọng nhất với bạn?"],
  workflow:["How would you like to organize the work?","Bạn muốn sắp xếp công việc như thế nào?"],
  collaboration:["What should each person be able to view or change?","Mỗi người cần xem hoặc chỉnh sửa những gì?"],
  sharedCalendar:["Would you prefer a shared calendar or a separate one for each person?","Bạn muốn dùng chung một lịch hay mỗi người có lịch riêng?"],
  bookingRoles:["Who needs to add or change appointments, and who only needs to view them?","Ai cần tạo hoặc sửa lịch hẹn, ai chỉ cần xem lịch?"],
  plants:["Which plants would you like help with first?","Bạn muốn chăm sóc những loại cây nào trước?"],
  sunlight:["About how many hours of direct sunlight do the plants get each day?","Mỗi ngày cây nhận được khoảng bao nhiêu giờ nắng trực tiếp?"],
  format:["What file format would you like to receive?","Bạn muốn nhận tệp ở định dạng nào?"],
  inputs:["What materials do you already have for this project?","Bạn đã có những tài liệu nào cho công việc này?"],
};
const pending={
  setupAccess:["simultaneous use and any setup fees","khả năng dùng đồng thời và phí cài đặt nếu có"],
  timingPrice:["the delivery schedule and requested pricing","thời hạn bàn giao và mức giá bạn đề nghị"],
  setup:["setup and any related fees","việc cài đặt và các khoản phí liên quan"],
  timing:["the requested timeline and delivery terms","thời gian và điều kiện bàn giao"],
  pricing:["pricing","mức giá áp dụng"],
  payment:["payment terms","điều kiện thanh toán"],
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
  const vi=fields.locale==="vi";
  const extra=answer.deliverable.normalize("NFC").replaceAll(fields.product.normalize("NFC"),"");
  if (/(?:mới|đã|vừa)\s+(?:chính thức\s+)?(?:ra mắt|phát hành|có mặt)|(?:thử|sử dụng|dùng|đăng ký|tải) ngay|\b(?:just launched|now available|available now|already released|try (?:it )?now|sign up today)\b/iu.test(extra))
    warnings.push("availability");
  const cta=invitation??pick(invitations,answer.cta,vi);
  const channel=pick(channels,answer.channel,vi);
  const when=pick(timing,answer.next,vi);
  if (!cta || !channel || !when) warnings.push("incomplete");
  if (cta && !warnings.length) answer.deliverable=answer.deliverable.trim()+"\n"+cta;
  answer.next=channel && when?(vi?"Đề xuất dùng ":"Suggested channel is ")+channel+", "+when+".":"";
  delete answer.channel;
  delete answer.cta;
}

export function salesReview(fields,answer,warnings) {
  const vi=fields.locale==="vi";
  const design=/(?:thiết kế|\bdesign\b)/iu.test(fields.product.normalize("NFC"));
  const question=design && answer.deliverable==="inputs"?
    (vi?"Bạn đã có sẵn nội dung và hình ảnh hay cần hỗ trợ chuẩn bị phần nào?":"Which text or images are ready, and what still needs preparing?"):
    pick(topics,answer.deliverable,vi);
  const checks={...pending};
  if (design) {
    checks.scope=["the design brief","yêu cầu thiết kế"];
  }
  if (/giảm giá|chiết khấu|\bdiscount\b/iu.test(fields.question.normalize("NFC"))) {
    checks.pricing=["whether a discount is available","khả năng áp dụng ưu đãi"];
    checks.timingPrice=["the delivery schedule and whether a discount is available","thời hạn bàn giao và khả năng áp dụng ưu đãi"];
  }
  const check=pick(checks,answer.pending,vi);
  const allowed=salesSchema(fields);
  if (!question || !check || !allowed.deliverable.enum.includes(answer.deliverable) ||
      !allowed.pending.enum.includes(answer.pending)) warnings.push("unverified_reference");
  const hello=vi?"Chào "+fields.customer+",":"Hi "+fields.customer+",";
  const lines=[hello,fields.product];
  const options=allowed.pending.enum;
  const ordered=warnings.length?options:[answer.pending,...options.filter(key=>key!==answer.pending)];
  if (!warnings.length) {
    answer.topic=answer.deliverable;
    if (ordered.length>1) answer.otherChecks=ordered.slice(1);
    const items=ordered.map(key=>pick(checks,key,vi));
    const list=new Intl.ListFormat(vi?"vi":"en").format(items);
    lines.push((vi?"Mình cần kiểm tra thêm về ":"I need to check ")+list+".",question);
  } else delete answer.pending;
  answer.deliverable=lines.join("\n");
  answer.basis=fields.question;
  const task=vi?"Trước khi trả lời, đối chiếu với tài liệu đã duyệt.":"Before replying, check the approved terms.";
  answer.next=[task,...ordered.map(key=>"• "+pick(checks,key,vi))].join("\n");
}

const trialMetrics={
  passed:["Test cases that produced the expected result","Số trường hợp thử cho kết quả đúng dự kiến"],
  rework:["Test cases that needed manual correction","Số trường hợp thử phải sửa thủ công"],
  missing:["Sample records with missing information","Số bản ghi mẫu thiếu thông tin"],
  conflicts:["Conflicts detected in the sample data","Số xung đột phát hiện trong dữ liệu mẫu"],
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
  const vi=fields.locale==="vi";
  const {sample,expected}=answer;
  delete answer.sample;
  delete answer.expected;
  const action=answer.deliverable.trim();
  const metric=pick(trialMetrics,answer.metric,vi);
  const sampleInstructions=sample?.replace(/(^|[\s:(])(?:"[^"\r\n]+"|'[^'\r\n]+'|“[^”\r\n]+”|‘[^’\r\n]+’)(?=$|[\s.,;:!?)])/gu,"$1 ");
  const cases=text=>separateSample && text?text.split(/^[AB] · /mu):[text];
  if ([...cases(sampleInstructions),action,...cases(expected)].some(text=>text && proposesOutreach(text.trim()))) {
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
  if (separateSample && !warnings.length) answer.proposedTest={action,passCondition:expected,metric:answer.metric};
  const assumption=vi?"Mẫu giả định. Xác nhận tiêu chí với chủ trước khi áp dụng. ":"Illustrative test only. Confirm criteria with the owner before applying them. ";
  const trial=separateSample?assumption+action+(vi?" · Dấu hiệu đạt · ":" · Pass condition · ")+expected:sample && expected?(vi?
    "Mẫu giả · "+sample+" · "+action+" · Dấu hiệu đạt · "+expected:
    "Fictional sample · "+sample+" · "+action+" · Pass condition · "+expected):action;
  answer.deliverable=(vi?[
    "1. Trước khi bắt đầu, chủ doanh nghiệp duyệt phạm vi, nguồn lực và lịch thực hiện.",
    "2. Sau khi duyệt, chủ doanh nghiệp thực hiện bước sau · "+trial,
    "3. Cuối kỳ thử nghiệm, chủ doanh nghiệp ghi kết quả thực tế, kể cả số 0 · "+(metric??"Cần chọn lại chỉ số."),
  ]:[
    "1. Before starting, the owner approves the scope, resources and schedule.",
    "2. After approval, the owner carries out this step · "+trial,
    "3. At the end of the trial, the owner records actual results, including zero · "+(metric??"Choose a valid measure."),
  ]).join("\n");
  answer.basis=fields.goal;
  answer.next=vi?"Kiểm tra danh sách và quyền liên hệ trước mọi trao đổi bên ngoài.":"Verify the contact list and permissions before any external outreach.";
  delete answer.metric;
}
