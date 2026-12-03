function numbers(text: string): string {
  const normalized = text.normalize("NFKC").replaceAll("−", "-").replaceAll("\u0000", " ");
  let ambiguous = false;
  const separatedSigns = normalized.replace(/([+-])\s+(?=\d)/gu, (match, sign: string, offset: number) => {
    const prefix = normalized.slice(0, offset).trimEnd();
    if (/\d(?:\s*(?:%|₫|đ|kg|g|lb|oz|usd|vnd|eur))?$/iu.test(prefix)) return match;
    if (sign === "-" && /\d/u.test(prefix) && !/(?:^|[^\p{L}\p{N}])(?:to|đến|tới)$/iu.test(prefix)) ambiguous = true;
    return sign;
  });
  const signature = (separatedSigns.match(/[+-]?\d+(?:[.,]\d+)*/g) ?? []).join(" ");
  return ambiguous ? `${signature}\u0000${normalized.trim().toLowerCase()}` : signature;
}

function explicitNegation(text: string): string {
  const normalized = text.normalize("NFC").toLowerCase().replaceAll("’", "'");
  const englishNo = normalized.replace(/\bno\.?(?=\s*\d)/gu, "number").replace(/\b(?:at|for) no (?:charge|cost|fee)\b/gu, "").replace(/\bno-(?:charge|cost|fee)\b/gu, "free").replace(/\bno longer\b/gu, "");
  const english = normalized.match(/\b(?:no longer|not|never|cannot|can't|won't|don't|doesn't|isn't|aren't|wasn't|weren't|shouldn't|wouldn't|couldn't|mustn't|hasn't|haven't|hadn't|didn't)\b/gu)?.length ?? 0;
  const noNouns = (/\b(?:is|are|was|were|do|does|did|can|could|would|should|there|have|has|had|will)\b/u.test(englishNo)
    ? (englishNo.match(/\bno\s+\p{L}+/gu) ?? [])
    : (englishNo.match(/\bno\s+(?:refunds?|returns?|payments?|deliver(?:y|ies)|discounts?|credits?|guarantees?)\b/gu) ?? []))
    .map(value => value.replace(/\b(refund|return|payment|discount|credit|guarantee)s$/u, "$1").replace(/\bdeliveries$/u, "delivery")).join("|");
  const vietnamese = normalized.match(/(?:^|[^\p{L}\p{N}])(?:không|chẳng)\s+(?!(?:(?:ạ|vậy|nhỉ|nhé|nha|anh|chị|em|bạn|shop|ad|admin|mình|ơi)\s*)+[?.!？。！]*\s*$)(?=\p{L})/gu)?.length ?? 0;
  const portuguese = normalized.match(/(?:^|[^\p{L}\p{N}])(?:não|nunca|jamais)(?![\p{L}\p{N}])/gu)?.length ?? 0;
  return `${english}:${noNouns}:${vietnamese}:${portuguese}`;
}

function asksForReason(text: string): boolean {
  const normalized = text.normalize("NFC").toLowerCase().replaceAll("’", "'");
  return /(?:^|[^\p{L}\p{N}])(?:why|what(?:'s| is) (?:the )?reason|reason (?:for|why)|tại sao|vì sao|lý do|nguyên nhân|tai sao|vi sao|ly do|nguyen nhan|por que|por quê|porque|por qual (?:razão|razao|motivo))(?=$|[^\p{L}\p{N}])/u.test(normalized);
}

export function twinQuestionsCompatible(a: string, b: string): boolean {
  a = a.replace(/\s+/gu, " ");
  b = b.replace(/\s+/gu, " ");
  const ambiguousCharge = (text: string) => /\bno(?:\s+\p{L}+){0,3}\s+(?:charges?|costs?|fees?)\b/iu.test(text.replace(/\b(?:at|for)\s+no\s+(?:charge|cost|fee)\b/giu, ""));
  if (ambiguousCharge(a) !== ambiguousCharge(b)) return false;
  return numbers(a) === numbers(b) && explicitNegation(a) === explicitNegation(b) && asksForReason(a) === asksForReason(b);
}
