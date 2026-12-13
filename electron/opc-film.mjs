import {Fault} from "../apps/ai-pilot/ledger.mjs";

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

export async function produceShort(ask,brief,reference) {
  const response=await ask("film",
    "Direct a silent original animated fable. A tiny firefly or paper plane carries light across a dark ocean, nearly loses it in a storm, then lights a lighthouse or a constellation. Choose the hero, ending, color palette and one business hypothesis. Invent a distinctive emotional reason for this journey. Write a poetic title (at most four words) and three short connected story captions in opening, turn and endingLine (at most eight words each). Avoid headings, scene descriptions, brands, famous characters and real people. For licensing choose a story that a distributor might license. For sponsorship consider brand fit. For commissions consider client briefs. In Vietnamese use đom đóm for firefly, máy bay giấy for paper plane. No claims of actual income, distribution or rights.",
    {...brief,reference:reference?.evidence},keyList,reference?.task,
    Object.fromEntries(Object.entries(options).map(([key,values])=>[key,{enum:values}])));
  for (const [key,values] of Object.entries(options)) {
    if (!values.includes(response[key])) throw new Fault(409,"opc_local_failed");
  }
  const {title,opening,turn,endingLine,palette,hero,ending,business}=response;
  const captions=[title,opening,turn,endingLine].map(x=>x.trim().normalize("NFC"));
  const warnings=[];
  if (new Set(captions).size!==4 || captions.some((x,i)=>x.length>(i?78:40) || /đom bọ|\n|https?:|@/i.test(x)) ||
      /[$€₫%]|https?:|guaranteed|đảm bảo|đã (?:thu|kiếm)/iu.test(captions.join(" "))) warnings.push("unverified_reference");
  const vi=brief.locale==="vi";
  return {warnings,film:{palette,hero,ending,captions,business},deliverable:captions.join("\n"),
    basis:(vi?"Giả thuyết doanh thu · ":"Revenue hypothesis · ")+businesses[business][Number(vi)],
    next:tests[business][Number(vi)],evidence:reference?.evidence};
}
