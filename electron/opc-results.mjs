// Calendar dates are not an input to the local planning contract. Use approval-relative steps.
export const calendarDate=value=>/\b(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/]\d{1,2}(?:[-/]\d{2,4})?)\b|ngày\s+\d{1,2}\s+tháng\s+\d/iu.test(value);

export function financeReview(fields,answer,warnings) {
  const vi=fields.locale==="vi";
  const truth=(vi?"Dòng tiền ròng · ":"Net cash flow · ")+fields.net+
    (vi?". Chưa thể kết luận về lợi nhuận.":". Profit cannot be determined from these entries.");
  const entry=fields.entries.find(item=>item.category===answer.basis);
  const question=answer.deliverable.trim();
  if (/[\p{N}$€₫%]/u.test(question)) warnings.push("amount");
  if (!entry || !singleQuestion(question) ||
      /lợi nhuận|hòa vốn|hoà vốn|có lãi|lỗ ròng|profit|break[ -]?even|broke even/iu.test(question)) warnings.push("unverified_reference");
  answer.deliverable=truth+(warnings.length?"":"\n"+question);
  answer.basis=entry?entry.category+" · "+entry.amount:(vi?"Sổ đã đối chiếu":"Reconciled ledger");
  answer.next=vi?"Đối chiếu chứng từ với dòng đã nhập và kiểm tra phân loại.":"Match the entry against its receipt and check the category.";
}

function singleQuestion(value) {
  return /^[^.!?。？！\n]+[?？]$/u.test(value) && !/https?:|@|www\./iu.test(value);
}

// The model drafts a clarification. Only owner-provided text states what the offer includes.
export function salesReview(fields,answer,warnings) {
  const vi=fields.locale==="vi";
  const question=answer.deliverable.trim();
  if (!singleQuestion(question) || /\b(?:we (?:can|will)|guarantee|included|only supports?)\b|cam kết|bao gồm|chỉ hỗ trợ|đảm bảo|chúng tôi sẽ/iu.test(question))
    warnings.push("unverified_reference");
  const hello=vi?"Chào "+fields.customer+",":"Hi "+fields.customer+",";
  const scope=vi?"Các yêu cầu ngoài mô tả này cần được xác nhận thêm.":"Any requirements outside this description still need confirmation.";
  answer.deliverable=[hello,fields.product,scope,...(warnings.length?[]:[question])].join("\n");
  answer.basis=fields.question;
  answer.next=vi?"Đối chiếu từng yêu cầu của khách với phạm vi và điều khoản đã duyệt.":"Check each customer request against the approved scope and terms.";
}

export function reviewSummary(summary,vi,offer,goal,{product,customer}) {
  const replaced=[];
  const fallback=vi?{
    decision:"Rà lại các bản nháp trước khi quyết định.",
    risks:"Cần xác minh thông tin còn thiếu với người phụ trách.",
    next:"Đối chiếu điều kiện và phạm vi công việc với hồ sơ gốc.",
  }:{
    decision:"Review the drafts before deciding.",
    risks:"The owner needs to verify missing information.",
    next:"Check terms and scope against the original record.",
  };
  for (const [key,value] of Object.entries(summary)) {
    const mentionsCustomer=customer && value.normalize("NFC").toLowerCase().includes(customer.normalize("NFC").toLowerCase());
    if (mentionsCustomer || /verifiedQuote|needsRevision/i.test(value) || offer(value) || calendarDate(value) || (/n8n/i.test(value) && !/n8n/i.test(goal+" "+product)) ||
        /[$€₫%]|\b(?:USD|EUR|VND)\b|\d\s*(?:triệu|đồng)/iu.test(value)) {
      replaced.push(key);
      summary[key]=fallback[key];
    }
  }
  return replaced.length?{...summary,replaced}:summary;
}

// A customer question and an audit question are requests, not evidence for other work.
export function reviewInput({key,exact,deliverable,basis,warnings}) {
  const notice=warnings?.length?{needsRevision:warnings}:{};
  if (key==="sales") return {key,...notice,...(exact?{verifiedQuote:exact}:{})};
  if (key==="finance") return {key,...notice,ledger:exact?.split("\n").filter(row=>
    /^(Dòng tiền ròng|Net cash flow|Cash in|Cash out|Thu|Chi) · /.test(row))};
  return warnings?.length?{key,...notice}:{key,deliverable,basis};
}
