function numbers(text: string): string {
  return (text.normalize("NFKC").replaceAll("−", "-").match(/[+-]?\d+(?:[.,]\d+)*/g) ?? []).join(" ");
}

function explicitNegation(text: string): boolean {
  const normalized = text.normalize("NFC").toLowerCase().replaceAll("’", "'");
  return /\b(?:no longer|not|never|cannot|can't|won't|don't|doesn't|isn't|aren't|wasn't|weren't|shouldn't|wouldn't|couldn't|mustn't|hasn't|haven't|hadn't|didn't)\b/u.test(normalized)
    || /\bno\s+(?:refunds?|returns?|payments?|deliver(?:y|ies)|discounts?|credits?|guarantees?)\b/u.test(normalized)
    || /(?:^|[^\p{L}\p{N}])(?:không|chẳng)\s+(?!(?:ạ|vậy|nhỉ|nhé|nha|anh|chị|em|bạn)(?:$|[^\p{L}\p{N}]))(?=\p{L})/u.test(normalized)
    || /(?:^|[^\p{L}\p{N}])(?:não|nunca|jamais)(?![\p{L}\p{N}])/u.test(normalized);
}

function asksForReason(text: string): boolean {
  const normalized = text.normalize("NFC").toLowerCase().replaceAll("’", "'");
  return /(?:^|[^\p{L}\p{N}])(?:why|what(?:'s| is) (?:the )?reason|reason (?:for|why)|tại sao|vì sao|lý do|nguyên nhân|tai sao|vi sao|ly do|nguyen nhan|por que|por quê|porque|por qual (?:razão|razao|motivo))(?=$|[^\p{L}\p{N}])/u.test(normalized);
}

export function twinQuestionsCompatible(a: string, b: string): boolean {
  a = a.replace(/\s+/gu, " ");
  b = b.replace(/\s+/gu, " ");
  return numbers(a) === numbers(b) && explicitNegation(a) === explicitNegation(b) && asksForReason(a) === asksForReason(b);
}
