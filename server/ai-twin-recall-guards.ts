const normalizeUnits = (text: string) => text
  .replace(/(\d)\s*(?:percent|por cento|phần trăm)(?![\p{L}\p{N}]|\s+points?\b)/giu, "$1%")
  .replace(/(\d)\s*(?:kilograms?|kilos?)(?![\p{L}\p{N}])/giu, "$1 kg");
function numbers(text: string): string {
  let normalized = normalizeUnits(text.normalize("NFKC").replaceAll("−", "-").replaceAll("\u0000", " "));
  if (/(?:^|[^\p{L}])(?:range|between|khoảng)(?!\p{L})/iu.test(normalized)) {
    normalized = normalized.replace(/(\d+(?:[.,]\d+)*\s*(°[cf]))\s+-\s+(\d+(?:[.,]\d+)*\s*\2)(?![\p{L}\p{N}])/giu, "$1 to $3");
  }
  let ambiguous = false;
  const compact = (normalized.match(/\d+(?:[.,]\d+)*(?:-\d+(?:[.,]\d+)*)+/gu) ?? []).join(" ");
  const units = [...normalized.matchAll(/(?<![\p{L}\p{N}])(\d+(?:[.,]\d+)*)(?:\s*|-\s*)(kg|g|lb|oz|cm|mm|km|usd|vnd|eur|days?|weeks?|months?|years?|hours?|minutes?|seconds?|%|₫|đ|[$€£])(?![\p{L}\p{N}])/giu)].map(match => `${match[1]}:${match[2]!.toLowerCase().replace(/^(days|weeks|months|years|hours|minutes|seconds)$/u, value => value.slice(0, -1))}`).join(" ");
  if (/\d\s*-\s*[$€£₫]/u.test(normalized)) ambiguous = true;
  const currencyPrefixes = [...normalized.matchAll(/([+-]?)\s*([$€£₫])\s*([+-]?)\s*(\d+(?:[.,]\d+)*)/gu)].map(match => `${match[1]}:${match[2]}:${match[3]}:${match[4]}`).join(" ");
  const currencyCodes = [...normalized.matchAll(/([+-]?)\s*\b(usd|eur|vnd)\s*([+-]?)\s*(\d+(?:[.,]\d+)*)/giu)].map(match => `${match[1]}:${match[2]!.toLowerCase()}:${match[3]}:${match[4]}`).join(" ");
  const identifierText = normalized.replace(/\b(account|invoice|document|order|receipt|ticket|room|policy|contract|reservation|flight|booking)\s+no(?=\d)/giu, "$1 number ").replace(/\b(usd|eur|vnd)(?=\d)/giu, "$1 ");
  const prefixedIdentifiers = [...identifierText.matchAll(/\b([a-z]{1,12}-?\d+[a-z0-9-]*)\b/giu)].map(match => match[1]!.toLowerCase()).join(" ");
  const identifiers = [...identifierText.matchAll(/\b(\d+-?([a-z]+))\b/giu)]
    .filter(match => !/^(?:days?|weeks?|months?|years?|hours?|minutes?|seconds?|kg|g|lb|oz|cm|mm|km|usd|vnd|eur)$/iu.test(match[2]!))
    .map(match => match[1]!.toLowerCase()).join(" ");
  const separatedSigns = normalized.replace(/([+-])\s+(?=\d)/gu, (match, sign: string, offset: number) => {
    const prefix = normalized.slice(0, offset).trimEnd();
    if (/\d(?:\s*(?:%|₫|đ|kg|g|lb|oz|usd|vnd|eur))?$/iu.test(prefix)) return match;
    if (sign === "-" && /\d/u.test(prefix) && !/(?:^|[^\p{L}\p{N}])(?:to|đến|tới)$/iu.test(prefix)) ambiguous = true;
    return sign;
  });
  const signature = (separatedSigns.match(/[+-]?\d+(?:[.,]\d+)*/g) ?? []).join(" ");
  const qualified = `${signature}${compact ? `\u0000${compact}` : ""}${identifiers ? `\u0000id:${identifiers}` : ""}${prefixedIdentifiers ? `\u0000prefix:${prefixedIdentifiers}` : ""}${currencyPrefixes ? `\u0000currency:${currencyPrefixes}` : ""}${currencyCodes ? `\u0000code:${currencyCodes}` : ""}${units ? `\u0000unit:${units}` : ""}`;
  return ambiguous ? `${qualified}\u0000${normalized.trim().toLowerCase()}` : qualified;
}

function explicitNegation(text: string): string {
  const numbered = normalizeUnits(text.normalize("NFC")).replaceAll("’", "'").replace(/([\p{L}]+)\s+no\.(?=\s*\d+(?:-\d+)*(?![\p{L}\p{N}-]))/giu, (match, previous: string) =>
    /^(?:a|an|and|are|do|does|had|has|have|is|not|or|the|there|was|were)$/iu.test(previous) ? match : `${previous} number`);
  const normalized = numbered.toLowerCase().replace(/(\d)\s+%/gu, "$1%").replace(/(\d)\s*(kg|g|lb|oz|cm|mm|km)(?![\p{L}\p{N}])/gu, "$1 $2");
  const portugueseQuestion = /^(?:qual|quais|quanto|quando|onde|como|em quanto|por que|posso|você|vocês)(?!\p{L})/u.test(normalized.trimStart());
  const englishNo = (portugueseQuestion ? normalized.replace(/\bno(?=\s+\p{L})/gu, "em o") : normalized).replace(/\b(account|invoice|document|order|receipt|ticket|room|policy|contract|reservation|flight|booking)\s+no\.?(?=\s*\d+(?:-?(?!(?:days?|weeks?|months?|years?)\b)[a-z]+|(?:-\d+)*)?(?![\p{L}\p{N}-]))/gu, "$1 number").replace(/\b(is|was)\s+no\.(?=\s*\d+(?:\s+(?:paid|active|available)\b))/gu, "$1 number").replace(/\bno\.(?=\s*\d)/gu, "no ").replace(/\b(?:at|for) no (?:charge|cost|fee)\b/gu, "").replace(/\bno-(?:charge|cost|fee)\b/gu, "free").replace(/\bno longer\b/gu, "");
  const english = normalized.match(/\b(?:no longer|not|never|cannot|can't|won't|don't|doesn't|isn't|aren't|wasn't|weren't|shouldn't|wouldn't|couldn't|mustn't|hasn't|haven't|hadn't|didn't)\b/gu)?.length ?? 0;
  const noNouns = (/\b(?:is|are|was|were|do|does|did|can|could|would|should|there|have|has|had|will)\b/u.test(englishNo)
    ? (englishNo.match(/\bno\s+(?:\d+(?:[.,]\d+)*(?:-\d+(?:[.,]\d+)*)?(?:%|[- ]\p{L}+)?(?:\s+\p{L}+)?|\p{L}+)/gu) ?? [])
    : (englishNo.match(/\bno\s+(?:\d+(?:[.,]\d+)*(?:-\d+(?:[.,]\d+)*)?(?:%|[- ]\p{L}+)?(?:\s+\p{L}+)?|(?:refunds?|returns?|payments?|deliver(?:y|ies)|discounts?|credits?|guarantees?)\b)/gu) ?? []))
    .map(value => value.replace(/(\d)-(?=\p{L})/gu, "$1 ").replace(/\s+/gu, " ").replace(/\b(refunds?|returns?|payments?|discounts?|credits?|guarantees?|deliver(?:y|ies))\s+(?:available|offered|allowed|for|to|from|in|on|this|last|next|left|remaining|today|yesterday|tomorrow|yet|currently)$/u, "$1").replace(/\b(refund|return|payment|discount|credit|guarantee)s$/u, "$1").replace(/\bdeliveries$/u, "delivery")).join("|");
  const vietnamese = normalized.match(/(?:^|[^\p{L}\p{N}])(?:không|chẳng)\s+(?!(?:(?:ạ|vậy|nhỉ|nhé|nha|anh|chị|em|bạn|shop|ad|admin|mình|ơi)\s*)+[?.!？。！؟]*\s*$)(?=\p{L})/gu)?.length ?? 0;
  const portuguese = normalized.match(/(?:^|[^\p{L}\p{N}])(?:não|nunca|jamais)(?![\p{L}\p{N}])/gu)?.length ?? 0;
  const without = normalized.match(/\bwithout\b/gu)?.length ?? 0;
  return `${english + vietnamese + portuguese}:${noNouns}:${without}`;
}

function asksForReason(text: string): boolean {
  const normalized = text.normalize("NFC").toLowerCase().replaceAll("’", "'");
  return /(?:^|[^\p{L}\p{N}])(?:why|what(?:'s| is) (?:the )?reason|reason (?:for|why)|tại sao|vì sao|lý do|nguyên nhân|tai sao|vi sao|ly do|nguyen nhan|por que|por quê|porque|por qual (?:razão|razao|motivo))(?=$|[^\p{L}\p{N}])/u.test(normalized);
}


const currencyCodes = new Set(Intl.supportedValuesOf("currency").map(code => code.toLowerCase()));

function currencies(text: string) {
  const amounts: { index: number; code: string; amount: string }[] = [];
  for (const match of text.matchAll(/(?<![\p{L}\p{N}])([a-z]{3})\s*([+-]?\d+(?:[.,]\d+)*)/gu)) {
    if (currencyCodes.has(match[1]!)) amounts.push({ index: match.index, code: match[1]!, amount: match[2]! });
  }
  for (const match of text.matchAll(/([+-]?\d+(?:[.,]\d+)*)\s*([a-z]{3})(?![\p{L}\p{N}])/gu)) {
    if (currencyCodes.has(match[2]!)) amounts.push({ index: match.index, code: match[2]!, amount: match[1]! });
  }
  return amounts.sort((a, b) => a.index - b.index).map(({ code, amount }) => [code, amount]);
}

function quantityContext(text: string): string {
  const normalized = text.normalize("NFKC").toLowerCase().replaceAll("−", "-");
  const durations = [...normalized.matchAll(/(\d+(?:[.,]\d+)*)\s*((?:business|calendar)\s+days?|ngày(?:\s+(?:làm việc|lịch))?|tuần|tháng|năm|giờ|phút|giây|nghìn|ngàn|triệu|tỷ|tỉ)(?![\p{L}\p{N}])/gu)]
    .map(match => [match[1], match[2]]);
  const math = normalized.replaceAll("×", "*").replaceAll("÷", "/");
  const expression = /[\d)]\s*(?:[%$€£₫]|[a-z]{1,3})?\s*[+*/^]\s*(?:[(+$€£₫-]\s*)*\d/u.test(math)
    || /[()]/u.test(math) && /\d\s*-\s*\d/u.test(math);
  const tokens = expression ? math.match(/\d+(?:[.,]\d+)*|\*\*|[+*/^()-]/gu) : null;
  return JSON.stringify([durations, currencies(normalized), tokens]);
}

function normalizeIndependentMeasures(text: string): string {
  return text.replace(/(?<![\p{L}\p{N}+.,-])(\d+(?:[.,]\d+)*\s*(?:kg|cm|mm|km|lb|oz))\s+and\s+(\d+(?:[.,]\d+)*\s*(?:kg|cm|mm|km|lb|oz))(?![\p{L}\p{N}])/giu,
    (original, first: string, second: string) => {
      const unit = (measure: string) => measure.match(/[a-z]+$/iu)![0].toLowerCase();
      if (unit(first) === unit(second)) return original;
      return [first.toLowerCase(), second.toLowerCase()].sort().join(" and ");
    });
}

const translatedDurations: Record<string, string> = {
  "ngày làm việc": "business days", "ngày lịch": "calendar days", ngày: "days", tuần: "weeks", tháng: "months",
  năm: "years", giờ: "hours", phút: "minutes", giây: "seconds", dia: "days", dias: "days", semana: "weeks",
  semanas: "weeks", mês: "months", meses: "months", ano: "years", anos: "years", hora: "hours", horas: "hours",
  minuto: "minutes", minutos: "minutes", segundo: "seconds", segundos: "seconds",
};
function normalizeRecallMeasures(text: string): string {
  return normalizeIndependentMeasures(text.normalize("NFC").replace(/(?<![\p{L}\p{N}])(\d+(?:[.,]\d+)*)\s+([\p{L}]+(?:\s+làm\s+việc|\s+lịch)?)(?![\p{L}\p{N}])/giu,
    (original, amount: string, unit: string) => {
      const translated = Object.hasOwn(translatedDurations, unit.toLowerCase()) && translatedDurations[unit.toLowerCase()];
      return translated ? amount + " " + translated : original;
    }));
}

export function twinRecallCandidateCompatible(a: string, b: string): boolean {
  return twinQuestionsCompatible(normalizeRecallMeasures(a), normalizeRecallMeasures(b));
}

export function twinQuestionsCompatible(a: string, b: string): boolean {
  a = a.replace(/\s+/gu, " ");
  b = b.replace(/\s+/gu, " ");
  if (quantityContext(a) !== quantityContext(b)) return false;
  const cancellationPolarity = (text: string) => {
    const normalized = text.normalize("NFC").toLowerCase().trim().replace(/[?.!？。！؟]+$/u, "").trim();
    return { negative: /\bno\s+cancellations?\b/u.test(normalized), text: normalized.replace(/\bno\s+(cancellations?)\b/gu, "$1").replace(/\bcancellations\b/gu, "cancellation") };
  };
  const firstCancellationPolarity = cancellationPolarity(a), secondCancellationPolarity = cancellationPolarity(b);
  if (firstCancellationPolarity.negative !== secondCancellationPolarity.negative && firstCancellationPolarity.text === secondCancellationPolarity.text) return false;
  const simpleCancellationPolicy = (text: string) => {
    const question = text.toLowerCase().trim().replace(/[?.!？。！؟]+$/u, "").trim();
    if (/^(?:(?:is|are)\s+)?cancellations?\s+(?:(?:is|are)\s+)?(?:allowed|permitted)$/u.test(question)) return "allowed";
    if (/^(?:(?:is|are)\s+)?cancellations?\s+(?:(?:is|are)\s+)?(?:prohibited|forbidden)$/u.test(question)) return "prohibited";
    if (/^(?:(?:is|are)\s+(?:there\s+)?)?no\s+cancellations?\s+(?:(?:is|are)\s+)?(?:allowed|permitted)$/u.test(question)) return "prohibited";
    return undefined;
  };
  const firstCancellation = simpleCancellationPolicy(a);
  const secondCancellation = simpleCancellationPolicy(b);
  if (firstCancellation && secondCancellation && firstCancellation !== secondCancellation) return false;
  if (firstCancellationPolarity.negative !== secondCancellationPolarity.negative && !(firstCancellation && firstCancellation === secondCancellation)) return false;
  const simpleCurrencyQuestion = (text: string) => {
    const question = text.normalize("NFC").toLowerCase().trim().replace(/[?.!？。！؟]+$/u, "").trim();
    const match = /^(is the (?:price|amount)|giá là|số tiền là)\s+(?:([a-z]{3}|[$€£₫])\s*(\d+(?:[.,]\d+)*)|(\d+(?:[.,]\d+)*)\s*([a-z]{3}|[$€£₫]))$/u.exec(question);
    const code = match?.[2] ?? match?.[5];
    if (!match || !code || !(currencyCodes.has(code) || /^[$€£₫]$/u.test(code))) return undefined;
    return JSON.stringify([match[1], code, match[3] ?? match[4]]);
  };
  const firstCurrency = simpleCurrencyQuestion(a);
  if (firstCurrency && firstCurrency === simpleCurrencyQuestion(b)) return true;
  const simpleUnavailablePolicy = (text: string) => {
    const question = text.toLowerCase().trim().replace(/[?.!？。！؟]+$/u, "").trim();
    const match = /^(?:is|are)\s+(?:there\s+no\s+(refunds?|returns?|payments?|discounts?|credits?|guarantees?)|(refunds?|returns?|payments?|discounts?|credits?|guarantees?)\s+unavailable)$/u.exec(question);
    return (match?.[1] ?? match?.[2])?.replace(/s$/u, "");
  };
  const firstPolicy = simpleUnavailablePolicy(a);
  if (firstPolicy && firstPolicy === simpleUnavailablePolicy(b)) return true;
  const comparisonText = (text: string) => text.normalize("NFC").toLowerCase().trim().replace(/[?.!？。！؟]+$/u, "").trim();
  if ((/\bwithout\b/iu.test(a) || /\bwithout\b/iu.test(b)) && comparisonText(a) !== comparisonText(b)) {
    const condition = (text: string) => /^(?:(?!\b(?:with|without)\b).)*\bwithout\s+(?:(?:a|an|the)\s+)?([\p{L}]+(?:\s+[\p{L}]+)*)[?.!]*$/iu.exec(text.trim())?.[1]?.toLowerCase();
    const first = condition(a);
    if (!first || first !== condition(b)) return false;
  }
  const combinedPolicy = (text: string) => /\bno\s+(?:\d|\p{L})[^?？\n]{0,160}\b(?:and|or)\b/iu.test(text) && /\bno\s+(?:\d|\p{L})/u.test(explicitNegation(text));
  const simpleCombinedPolicy = (text: string) => {
    const match = /^(?:is|are)\s+(?:there\s+)?no\s+(refunds?|returns?|discounts?|credits?)\s+(and|or)\s+(refunds?|returns?|discounts?|credits?)(?:\s+available)?[?.!]*$/iu.exec(text.trim());
    return match ? [match[1]!.toLowerCase().replace(/s$/u, ""), match[2]!.toLowerCase(), match[3]!.toLowerCase().replace(/s$/u, "")].join(":") : undefined;
  };
  if ((combinedPolicy(a) || combinedPolicy(b)) && a.normalize("NFC").toLowerCase() !== b.normalize("NFC").toLowerCase()) {
    const policy = simpleCombinedPolicy(a);
    if (!policy || policy !== simpleCombinedPolicy(b)) return false;
  }
  const ambiguousCharge = (text: string) => /\bno(?:\s+\p{L}+){0,3}\s+(?:charges?|costs?|fees?)\b/iu.test(text.replace(/\b(?:at|for)\s+no\s+(?:charge|cost|fee)\b/giu, ""));
  if (ambiguousCharge(a) !== ambiguousCharge(b)) return false;
  return numbers(a) === numbers(b) && explicitNegation(a) === explicitNegation(b) && asksForReason(a) === asksForReason(b);
}
