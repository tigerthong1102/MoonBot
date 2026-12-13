import {Fault} from "../apps/ai-pilot/ledger.mjs";
import {duration} from "./opc-animation.js";

export const previewSeconds=duration;

export function exceedsPreview(text) {
  const normalized=text.normalize("NFKC");
  const intervals=normalized.matchAll(/(\d+(?:[.,]\d+)?)\s*[-‐‑]?\s*(giây|phút|seconds?|secs?|s|minutes?|mins?)(?!\p{L})/giu);
  for (const interval of intervals) {
    const [,value,unit]=interval;
    const seconds=Number(value.replace(",","."))*(/^(?:phút|m)/iu.test(unit)?60:1);
    if (seconds<=duration) continue;
    const before=normalized.slice(Math.max(0,interval.index-70),interval.index).trimEnd();
    const after=normalized.slice(interval.index+interval[0].length,interval.index+interval[0].length+60).trimStart();
    if (/(?:phim|hoạt hình|kịch bản|quay|cảnh|đoạn|bản (?:dựng|xem(?: trước)?)|thời lượng)(?: (?:kéo dài|dài|có thời lượng|là|khoảng|tới)){0,3}[\s(:–-]*$/iu.test(before)) return true;
    if (/\b(?:films?|animations?|shorts?|videos?|clips?|runtime|footage|preview|cut|shots?|scene|trailer|movie|script)(?: (?:is|of|lasts?(?: for)?|runs?(?: for)?|running|for a duration of|has a runtime of|should be|about|up to|long)){0,3}[\s(:–-]*$/iu.test(before)) return true;
    if (/^(?:phim|hoạt hình|cảnh quay|đoạn phim|bản dựng)(?![\p{L}\p{M}])/iu.test(after)) return true;
    if (/^(?:of |long |animated |original |silent |short ){0,3}(?:films?|animation|shorts?|videos?|clips?|runtime|footage|preview|cut|shots?|scene|trailer|movie|script)\b(?!\s+(?:review|check|meeting|discussion|session|edit)\b)/iu.test(after)) return true;
  }
  return false;
}

const options={
  palette:["indigo","jade","plum"],
  hero:["firefly","paperPlane"],
  ending:["lighthouse","constellation"],
  business:["commission","licensing","sponsorship"],
};
const keyList=[...Object.keys(options),"title","opening","turn","endingLine"];
const tests={
  commission:["Show the animatic privately to a prospective client with consent. Count requests for a paid custom brief.","Sau khi được phép, cho khách tiềm năng xem thử riêng. Đếm yêu cầu báo giá làm phim theo đơn."],
  licensing:["With approval, show a preview to a distributor. Count requests for licensing terms and check rights before any agreement.","Sau khi được phép, cho bên phân phối xem thử. Đếm yêu cầu nhận điều khoản cấp phép. Kiểm tra quyền trước khi thỏa thuận."],
  sponsorship:["With approval, ask a relevant brand about sponsoring a new episode. Record written requests for a proposal.","Sau khi được phép, hỏi nhãn hàng phù hợp về tài trợ tập mới. Đếm yêu cầu nhận đề xuất bằng văn bản."],
};
const businesses={
  commission:["Custom shorts for clients","Nhận làm phim theo đơn đặt hàng"],
  licensing:["License original work","Cấp phép sử dụng phim gốc"],
  sponsorship:["Sponsored episodes","Tìm nhà tài trợ cho từng tập"],
};

const checks={
  rights:["Which rights are cleared for a private preview?","Đã xác nhận quyền nào để chiếu thử riêng?"],
  audience:["Who can authorize a purchase in the test group?","Ai trong nhóm thử có quyền quyết định mua?"],
  brief:["What would the buyer need in a written quote?","Người mua cần thấy những gì trong báo giá?"],
};

export async function produceShort(ask,brief,reference,baseline,variable) {
  const warnings=[];
  let response;
  if (baseline) {
    const edit=variable==="opening" || variable==="title";
    const [title,opening,turn,endingLine]=baseline.captions;
    response={...baseline,title,opening,turn,endingLine};
    const key=edit?variable:"review";
    const revision=brief.hold?{review:variable==="pitch"?"brief":"audience"}:await ask("film",edit?
      "Rewrite only the selected caption for the approved test. Keep the same story, use at most six words and make it different from the baseline.":
      "Keep the film unchanged. Choose the most useful check for this experiment: rights, audience or brief.",
      {...brief,baseline,variable},[key],reference?.task,edit?undefined:{review:{enum:Object.keys(checks)}});
    if (edit) {
      if (response[key]===revision[key].trim().normalize("NFC")) warnings.push("unverified_reference");
      response[key]=revision[key];
    } else if (Object.hasOwn(checks,revision.review)) response.review=checks[revision.review][Number(brief.locale==="vi")];
    else warnings.push("unverified_reference");
  } else response=await ask("film",
    "Direct a silent original animated fable. A tiny firefly or paper plane carries light across a dark ocean, nearly loses it in a storm, then lights a lighthouse or a constellation. Choose the hero, ending, color palette and one business hypothesis. Invent a distinctive emotional reason for this journey. Write a poetic title (at most four words) and three short connected story captions in opening, turn and endingLine (at most eight words each). Avoid headings, scene descriptions, brands, famous characters and real people. For licensing choose a story that a distributor might license. For sponsorship consider brand fit. For commissions consider client briefs. In Vietnamese use đom đóm for firefly, máy bay giấy for paper plane. No claims of actual income, distribution or rights.",
    {...brief,reference:reference?.evidence},keyList,reference?.task,
    Object.fromEntries(Object.entries(options).map(([key,values])=>[key,{enum:values}])));
  for (const [key,values] of Object.entries(options)) {
    if (!values.includes(response[key])) throw new Fault(409,"opc_local_failed");
  }
  const {title,opening,turn,endingLine,palette,hero,ending,business}=response;
  const captions=[title,opening,turn,endingLine].map(x=>x.trim().normalize("NFC"));
  if (new Set(captions).size!==4 || captions.some((x,i)=>x.length>(i?78:40) || /đom bọ|\n|https?:|@/i.test(x)) ||
      /[$€₫%]|https?:|guaranteed|đảm bảo|đã (?:thu|kiếm)/iu.test(captions.join(" "))) warnings.push("unverified_reference");
  const vi=brief.locale==="vi";
  return {warnings,film:{palette,hero,ending,captions,business},deliverable:captions.join("\n"),
    basis:(vi?"Giả thuyết doanh thu · ":"Revenue hypothesis · ")+businesses[business][Number(vi)],
    next:response.review??tests[business][Number(vi)],evidence:reference?.evidence};
}

export function buyerReview(vi) {
  const risks={
    rights:["Clear the rights to the visuals and music before sharing.","Cần kiểm tra quyền sử dụng hình ảnh và nhạc trước khi chia sẻ."],
    fit:["A positive internal review does not establish buyer demand.","Phản hồi nội bộ chưa chứng minh có khách muốn mua."],
    cost:["Include production time, AI, revisions and distribution when checking the margin.","Khi tính phần còn lại, hãy trừ chi phí thời gian sản xuất, AI, chỉnh sửa và phân phối."],
  };
  const index=Number(vi);
  return {
    schema:{risks:{enum:Object.keys(risks)}},
    resolve({risks:key,...judgment}) {
      if (!Object.hasOwn(risks,key)) throw new Fault(409,"opc_local_failed");
      return {...judgment,risks:risks[key][index],next:judgment.next+
        (vi?" Chỉ ghi nhận tiền thu sau khi đối chiếu thanh toán.":
          " Record cash received only after verifying payment.")};
    },
  };
}
