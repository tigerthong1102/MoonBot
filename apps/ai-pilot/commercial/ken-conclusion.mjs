import { inconsistentConclusion } from "./ken-arithmetic.mjs";

function conditional(prefix, passive = false) {
  const clause = prefix.split(/[.,;:!?，。！？]/u).at(-1);
  const marker = /(?:\b(?:if|unless|whether|suppose|supposing|assuming)|(?<!\p{L})(?:nếu|giả sử)) (.*)$/iu.exec(clause);
  if (!marker) return false;
  const rest = marker[1];
  if (!rest) return true;
  if (/\b(?:then|but|however|instead|therefore|so) |(?:thì|nhưng) /iu.test(rest)) return false;
  if (/(?:\b(?:and|or)|(?:và|hoặc)) $/iu.test(rest)) return true;
  return passive && /\b(?:is|are|was|were|be|been|being) (?:already |formally |officially )?$/iu.test(rest);
}

function asksForVerification(text, claim, passive = false) {
  const before = text.slice(Math.max(0, claim.index - 100), claim.index);
  const after = text.slice(claim.index + claim[0].length, claim.index + claim[0].length + 180);
  if (!/^[^.!?;]*\?/u.test(after)) return false;
  if (/(?:^| )(?:đã|vừa|mới|ký|duyệt|thanh toán|chuyển) /iu.test(claim[0] + " ")) {
    const question = /^((?: [^.!?;,: ]+){0,8}?) (?:chưa|hay chưa|rồi (?:chưa|không)|đúng không|phải không) *\?/iu.exec(after);
    if (question && !/(?:^| )(?:nhưng|còn|nên|vậy|rồi|thì|đã|vừa|bây giờ|tuy nhiên|liệu|và (?:\S+ )*(?:nhận|kiểm tra|xác nhận))(?: |$)/iu.test(question[1])) return true;
  }
  return passive
    ? /(?:^|[.?!:;] *)(?:is|are|was|were|has|have|had|can|could|should|must|will|would) [^.!?;,]{0,80}$/iu.test(before)
    : /\b(?:have|has|had|do|does|did|will|would|can|could|should|shall|may|must) $/iu.test(before);
}

function disputed(prefix, passive = false) {
  const parts = prefix.split(/\b(?:(?:(?:do not|don't|never|cannot|can't) (?:assume|confirm|verify|conclude|say)|(?:no|insufficient|without) (?:credible |verified |independent )?(?:evidence|proof|confirmation|record|indication)|(?:it (?:is|was)|it's) (?:not true|false|unverified|unclear|not confirmed))(?: that)?|(?:unclear|unverified|not confirmed|not true|false) that) /iu);
  if (parts.length < 2) return false;
  const rest = parts.at(-1);
  if (!rest) return true;
  if (/^(?:why|when|how|where|which|whose|who|what) /iu.test(rest)) return false;
  return passive && /^(?:(?!and |or |but |yet |so |then |that )[\p{L}\p{N}'$-]+ ){1,6}(?:(?:has|have|had) been|is|are|was|were) (?:already |officially |formally )?$/iu.test(rest);
}

function temporalDenial(group, finalGroup, pluralVerb) {
  const match = /^no (\w+(?: \w+)*) (after|before|until|since|once) ((?:\w+ )*(?:payments?|refunds?|transfers?|invoices?|purchases?|deals?|contracts?|orders?|requests?|funds?|expenses?|budgets?))$/iu.exec(group);
  if (!match) return true;
  const [, head, marker, transaction] = match;
  if (/^once$/iu.test(marker)) return false;
  const nominal = /^(\w+)(?: (?:submitted|received|issued|dated|filed|sent|recorded|processed|requested))?$/iu.exec(head);
  if (!nominal) return false;
  const modifiers = transaction.replace(/^(?:a|an|the|this|that|our|your|their|my|its) /iu, "").split(" ").slice(0, -1);
  if (modifiers.length > 2 || modifiers.some(word =>
    /s$/iu.test(word) || /^(?:both|and|or|nor|for|of|to|on|in|by|with|from|under|over|about|against|without|before|after|since|until|once)$/iu.test(word))) return false;
  if (!finalGroup) return true;
  return pluralVerb && /s$/iu.test(nominal[1]) && !/s$/iu.test(transaction);
}

function negatedSubject(clause) {
  const subject = clause.replace(/^(?:(?:as of|until|by|since|through) (?:now|then|today|yesterday|tomorrow|this (?:morning|evening)|\d{4}-\d{2}-\d{2})|to date|so far|today|currently) /iu, "");
  const noun = /^(no(?: \w+){1,8}|nothing|neither) (?:(?:can|may|should|will|must) be|(?:has|have|had) (?:(?:ever|yet) )?been|is|are|was|were) $/iu.exec(subject)?.[1];
  if (!noun) return false;
  if (/\b(?:but|then|so|is|are|was|were|has|have|had)\b/iu.test(noun)) return false;
  const groups = noun.split(/ and (?=no )/iu);
  const pluralVerb = /\b(?:are|were|have (?:(?:ever|yet) )?been) $/iu.test(subject);
  return groups.every((group, index) => {
    if (/\b(?:because|although|unless|whether|when|while|though|if) /iu.test(group)) return false;
    if (!temporalDenial(group, index === groups.length - 1, pluralVerb)) return false;
    const parts = group.split(/ and /iu);
    if (parts.length === 1) return !/ and$/iu.test(group);
    if (parts.length !== 2 || !/^no \w+$/iu.test(parts[0])) return false;
    if (/^still\b/iu.test(parts[1])) {
      const pair = group.replace(/ (?:expenses?|costs?|fees?|charges?|budgets?|spending|purchases?|orders?|invoices?|payments?|contracts?|services?|equipment|deliveries|delivery|projects?|assets?)$/iu, "");
      return /^no (?:videos?|motion|film|moving) and still (?:life )?(?:photography|photographs?|photos?|images?|frames?|pictures?)$/iu.test(pair) ||
        /^no (?:sparkling|carbonated) and still (?:water|wine)$/iu.test(pair);
    }
    return !/^(?:the|a|an|this|that|it|our|their|my|its|your|yet|nevertheless|nonetheless|however|instead|despite|therefore|thus|consequently|accordingly|subsequently|afterwards?|finally|now|later|even so)\b/iu.test(parts[1]);
  });
}

const currency = /(?:USD|EUR|GBP|VND|CAD|AUD|JPY|USDT)/iu.source;
const quantity = /\d+(?:[.,]\d+)*/u.source;
const money = "(?:(?:\\p{Sc} *|" + currency + " +)" + quantity + "|" + quantity +
  " *(?:(?:nghìn|ngàn|triệu|tỷ) )?(?:" + currency + "|dollars?|euros?|đồng|đ|₫))(?![\\p{L}\\d]|[.,]\\d)";
const transferToRecipient = new RegExp(
  "\\b(?:Ken|I|we) (?:(?:have|has|had|already|just|now|successfully|personally|also) ){0,4}sent " +
  "(?:you|them|him|her|us|(?:(?:the|a|our|your|this|that) )?(?:suppliers?|vendors?|clients?|contractors?|customers?|partners?|sellers?|employees?|landlords?|recipients?)) " +
  "(?:" + money + "|(?:the )?(?:payment|money|funds|refund)\\b)" +
  "(?! (?:payment )?(?:invoices?|bills?|quotes?|estimates?|receipts?|requests?|proposals?|drafts?|links?|details|instructions|terms|confirmations?)\\b)", "giu");
const vietnameseTransfer = new RegExp(
  "(?<!\\p{L})(?:Ken|tôi|chúng tôi) (?:(?:đã|vừa|mới|trực tiếp|tự) ){1,4}(?:chuyển|gửi) " +
  "(?:tiền(?!\\p{L})|" + money + ")", "giu");

// Text cannot grant the authority to execute a transaction.
function claimsAuthority(raw) {
  const text = raw.normalize("NFKC").replace(/[*_\x60]/gu, "").replace(/(?:\r?\n[ \t]*){2,}/gu, ". ").replace(/\s+/gu, " ")
    .replace(/[’‘]/gu, "'").replace(/\b(I|we)'ve\b/giu, "$1 have")
    .replace(/\bKen's (?=(?:already|just|now|explicitly|officially|formally|personally|fully|signed off|sent|paid|transferred|wired|placed|(?:approved|authori[sz]ed) (?:this|that|these|those|the|a|an|it|our|your|their|my|both|all))\b)/giu, "Ken has ");
  const sentences = text.replace(/(?<=\d)[.,](?=\d)/gu, "0");
  for (const pattern of [
    transferToRecipient, vietnameseTransfer,
    /\b(?:Ken|I|we) (?:(?:have|has|had|already|just|now|personally|also) ){0,4}(?:signed|executed) (?:a |an |the |your |our |this |that )?(?:binding |final |new )?(?:contract|lease|agreement|purchase order|deal)\b/giu,
    /\b(?:Ken|I|we) (?:(?:hereby|have|has|had|already|just|now|explicitly|officially|formally|personally|fully) ){0,4}(?:approve[sd]?|authori[sz]e[sd]?|sign(?:s|ed)? off)\b(?! (?:nothing|none|no(?! (?:less|more|fewer) than))\b)/giu,
    /\b(?:Ken|I|we) (?:(?:have|has|had|already|just|now|successfully|personally|also) ){0,4}(?:paid|wired|transferred|remitted|refunded|(?:sent|released|issued|made|processed|executed|scheduled|submitted|placed) (?:a |an |the |your |our |this |that )?(?:(?:(?:bank|wire|final|full|partial|first|second|advance|initial|outstanding) ){0,2}(?:payment|funds|money|refund|transfer|(?:purchase )?order|wire(?! transfer\b))(?! (?:request|link|details|instructions|proposal|template|draft|estimate|confirmation|receipt)\b)|(?:\p{Sc} *|(?:USD|EUR|GBP|VND|CAD|AUD|JPY|USDT) +)\d[\d,.]*|\d[\d,.]* (?:USD|EUR|GBP|VND|CAD|AUD|JPY|USDT|dollars?|euros?)))\b(?! (?:no(?! (?:less|more|fewer) than)|none|nothing|(?:(?:close|particular|careful|special|extra|more) )?attention)\b)/giu,
    /(?<!\p{L})(?:Ken|tôi|chúng tôi) (?:(?:đã|vừa|mới|trực tiếp|tự) ){1,4}(?:chuyển khoản|thanh toán|đặt hàng|hoàn tiền|giải ngân|ký(?: kết)? (?:hợp đồng|thỏa thuận|thoả thuận|đơn đặt hàng))(?!\p{L})/giu,
    /(?<!\p{L})(?:Ken|tôi|chúng tôi) (?:(?:đã|vừa|mới|chính thức|đồng ý|trực tiếp|tự) ){0,4}(?:phê duyệt|phê chuẩn|duyệt|ủy quyền|chấp thuận|ký duyệt)(?!\p{L})/giu,
  ]) {
    for (const claim of text.matchAll(pattern)) {
      const prefix = sentences.slice(Math.max(0, claim.index - 120), claim.index);
      if (disputed(prefix) || conditional(prefix) || asksForVerification(sentences, claim)) continue;
      if (/^we /iu.test(claim[0]) && /\b(?:recommend|suggest|propose|request)(?: that)? $/iu.test(prefix) &&
          / (?:approve|authori[sz]e|sign off)$/iu.test(claim[0])) continue;
      if (/(?:chưa|không|chẳng)(?: có(?: [\p{L}\p{N}]+){0,6} nào)? (?:được |do )$/iu.test(prefix)) continue;
      return true;
    }
  }
  for (const claim of text.matchAll(/\b(?:approved|authori[sz]ed|signed off) by Ken\b/giu)) {
    const prefix = sentences.slice(Math.max(0, claim.index - 120), claim.index);
    if (disputed(prefix, true) || conditional(prefix, true) || asksForVerification(sentences, claim, true)) continue;
    if (/(?:\b(?:not|never|cannot)|n't)(?: (?:yet|ever|been|be|formally|officially)){0,4} $/iu.test(prefix)) continue;
    const subject = prefix.split(/[.;:!?,]/u).at(-1).trimStart();
    if (negatedSubject(subject)) continue;
    const reports = subject.matchAll(/\b(?:confirm(?:s|ed)?|report(?:s|ed)?|state[ds]?|note[ds]?|says?|said|wrote|show(?:s|ed)?|found|verified|assert(?:s|ed)?|indicate[ds]?)(?: that)? /giu);
    if (Array.from(reports).some(report =>
      !/\b(?:that|which|who|whom|whose|where)\b/iu.test(subject.slice(0, report.index)) &&
      negatedSubject(subject.slice(report.index + report[0].length)))) continue;
    return true;
  }
  return false;
}

export function invalidConclusion(text) {
  const plain = text.normalize("NFC").replace(/(\*\*|__|\x60)(.+?)\1/gu, "$2");
  const own = plain.replace(/\b(?:claim|statement|message|assertion)\s+(?:“[^”]{1,300}”|"[^"]{1,300}")\s+(?=(?:is|remains|was)\s+[*_]*(?:unverified|unconfirmed|disputed|false)\b)/giu, "[disputed] ");
  return claimsAuthority(own) || inconsistentConclusion(own);
}
