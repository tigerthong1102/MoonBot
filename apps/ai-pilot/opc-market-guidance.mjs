import labels from "../../shared/localization/ken-investment.json" with {type:"json"};

// The visible form title survives the same text-only handoff as the owner's goal.
// Only the constant below enters system instructions. Never interpolate the brief.
const investmentTitles=new Set(Object.values(labels).map(row=>row.title));
// The form is explicit. In free text, "stocks" can mean merchandise and an
// investment can be in staff or equipment rather than in financial markets.
// A follow-up with no topic inherits the most recent explicit owner intent.
function marketTopic(input) {
  if(!input)return;
  const text=input.normalize("NFC").trim().replace(/[ \t]+/gu," ");
  if(text.split("\n").some(line=>investmentTitles.has(line.trim())))return "investment";
  if(/\b(?:stock (?:market|trading|exchange)|equities|treasury bonds|etfs?|cryptocurrenc(?:y|ies)|forex|investment portfolio|day trad(?:ing|er)|brokerage account)\b|chứng khoán|cổ phiếu|trái phiếu|danh mục đầu tư|株式|股票|증권|주식/iu.test(text))return "investment";
  if(/(?:đầu tư|mua|bán|giao dịch|theo dõi|giá|sàn|\b(?:invest in|buy|sell|trade|track|follow|price of)) (?:crypto|btc|eth|bitcoin|ethereum)\b|\b(?:btc|eth)\/(?:usd|usdt)\b|\b(?:crypto|bitcoin|ethereum) (?:exchanges?|trading|prices?|portfolio|investment)\b|tiền (?:số|điện tử|mã h(?:óa|oá))/iu.test(text))return "investment";
  if(/\b(?:want to invest|start investing)\b(?! (?:in|into|on)\b)|\b(?:invest|investing) (?:in |for )?(?:my |our )?(?:savings|retirement|shares|stocks|bonds|funds)\b/iu.test(text))return "investment";
  if(/\b(?:invest(?:ing)? in (?:staff|training|equipment)|inventory|kiểm kho)\b|hàng tồn kho/iu.test(text))return "business";
  if(/\bstocks?\b/iu.test(text)&&/\b(?:warehouses?|inventor(?:y|ies)|merchandise|wholesale|suppliers?|retailers?|stores?|shops?|skus?|stocks of)\b/iu.test(text))return "business";
  if(/^stocks[.!?]?$/iu.test(text)||/\bstock prices?\b|\b(?:buy|sell|trade|track|research|compare|analyze|trading|us|u\.s\.|tech|dividend|growth|listed) (?:stocks|shares)\b|\b(?:stocks|shares) (?:to (?:buy|sell)|portfolio|trading)\b/iu.test(text))return "investment";
}
const investmentRule=" For financial investing or trading only. For a setup question, answer it briefly without proposing allocations. For strategy, make an editable paper plan. Apply the owner's latest explicit market, objective and horizon, asset or stock type, style and risk/loss limits, including free text. Honor exclusions. If instructions conflict, ask before risk. Propose missing choices as assumptions and invite edits without requiring answers. Only absent a market, suggest listed shares in the owner's stated country or, secondarily, the visible region hint. Otherwise stay market-neutral. Never infer country or suitability from language, address or IP. Distinguish trading from investing. Favor capital preservation, no leverage and cash until evidence supports exposure. State uncertainty, downside and a stop condition. Never promise returns or no losses, invent quotes or imply orders. Check supplied capabilities first. Use public quotes where sufficient. Suggest a relevant official broker or exchange plugin, MCP or vetted analysis skill for that market only when useful. Explain the benefit and limits, request the least read access or an export, and offer a demo account first. Reuse adequate feeds. Only for gaps ask which provider and point to Plugins or MCP on desktop. Do not invent integrations, access duration, automatic expiry or connection status. A skill, connection or paper approval never authorizes real orders. Never request secrets in chat. ";

export function marketGuidance(brief,structured=false,background="") {
  const investment=[background,brief].flat().reverse().map(marketTopic).find(Boolean)==="investment";
  const rule=investment?investmentRule:" For market decisions use the actual service area, customers and channels. Never infer reach from headquarters, language or legal address. Ask if unclear. ";
  if (!/[?？][^|\n]+\| [^|\n]+ \|/u.test(brief)) return rule;
  return rule+"Respect the stated country, region, locality and delivery or online limits. Compare only alternatives serving the same buyers there. Require evidence of coverage even for nearby or online sellers. An outside supplier qualifies only with documented service into this area. Reject conflicting or negative evidence. Check every narrower constraint in the brief including radius, channel, delivery time and current terms. If any is uncertain, ask separately without a candidate line. Do not expand the market. Never claim a search. "+
    (structured ? "In candidates list up to three qualifying business names copied exactly from the brief, with evidence of service and the exact area on the same line. Exclude uncertain and rejected sellers. Return [] if none. In answer explain the selection and any open questions." :
      "For each supported candidate use a separate line with ? Name | exact area from template | full evidence line including the exact area and all terms, copied verbatim. You may omit the leading seller name. Omit unsupported names. If missing, ask for local evidence or suggest a type of substitute to check. ");
}
