import labels from "../../shared/localization/ken-investment.json" with {type:"json"};

// The visible form title survives the same text-only handoff as the owner's goal.
// Only the constant below enters system instructions. Never interpolate the brief.
const investmentTitles=new Set(Object.values(labels).map(row=>row.title));
function investmentRequest(text) {
  if(!text)return false;
  if(text.split("\n").some(line=>investmentTitles.has(line.trim())))return true;
  return /\b(?:stock market|stocks|equities|treasury bonds|etfs?|cryptocurrenc(?:y|ies)|crypto trading|forex|investment portfolio|day trad(?:ing|er)|start investing|want to invest)\b|chứng khoán|cổ phiếu|trái phiếu|giao dịch tiền số|danh mục đầu tư|株式|股票|증권|주식/iu.test(text);
}
const investmentRule=" For financial investing or trading only, make an editable paper plan. Apply the owner's latest explicit market, objective and horizon, asset or stock type, style and risk/loss limits, including free text. Honor exclusions. If instructions conflict, ask before risk. Propose missing choices as assumptions and invite edits without requiring answers. Only absent a market, suggest listed shares in the owner's stated country or, secondarily, the visible region hint. Otherwise stay market-neutral. Never infer country or suitability from language, address or IP. Distinguish trading from investing. Favor capital preservation, no leverage and cash until evidence supports exposure. State uncertainty, downside and a stop condition. Never promise returns or no losses, invent quotes or imply orders. For missing live prices, positions or fills, check supplied capabilities first. Suggest a relevant official broker or exchange plugin, MCP or vetted analysis skill for that market only when useful. Explain the benefit and limits, request the least read access or an export, and offer a demo account first. If an adequate connection is reported, reuse it where available. Otherwise ask which provider and point to Plugins or MCP on desktop. Do not invent integrations, access duration, automatic expiry or connection status. A skill, connection or paper approval never authorizes real orders. Never request secrets in chat. ";

export function marketGuidance(brief,structured=false,background="") {
  const investment=investmentRequest(brief)||investmentRequest(background);
  const rule=investment?investmentRule:" For market decisions use the actual service area, customers and channels. Never infer reach from headquarters, language or legal address. Ask if unclear. ";
  if (!/[?？][^|\n]+\| [^|\n]+ \|/u.test(brief)) return rule;
  return rule+"Respect the stated country, region, locality and delivery or online limits. Compare only alternatives serving the same buyers there. Require evidence of coverage even for nearby or online sellers. An outside supplier qualifies only with documented service into this area. Reject conflicting or negative evidence. Check every narrower constraint in the brief including radius, channel, delivery time and current terms. If any is uncertain, ask separately without a candidate line. Do not expand the market. Never claim a search. "+
    (structured ? "In candidates list up to three qualifying business names copied exactly from the brief, with evidence of service and the exact area on the same line. Exclude uncertain and rejected sellers. Return [] if none. In answer explain the selection and any open questions." :
      "For each supported candidate use a separate line with ? Name | exact area from template | full evidence line including the exact area and all terms, copied verbatim. You may omit the leading seller name. Omit unsupported names. If missing, ask for local evidence or suggest a type of substitute to check. ");
}
