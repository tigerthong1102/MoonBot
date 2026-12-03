function numbers(text: string): string {
  return (text.normalize("NFKC").replaceAll("−", "-").match(/[+-]?\d+(?:[.,]\d+)*/g) ?? []).sort().join(" ");
}

function explicitNegation(text: string): boolean {
  const normalized = text.normalize("NFC").toLowerCase();
  return /\b(?:no longer|cannot|can’t|can't|won't|will not|do not|don't|does not|doesn't|is not|isn't|are not|aren't|never)\b/u.test(normalized)
    || /(?:^|[^\p{L}\p{N}])(?:không|chẳng)\s+(?:cho|được|thể|muốn|cung cấp|chấp nhận|hỗ trợ|hoàn tiền|gia hạn)(?![\p{L}\p{N}])/u.test(normalized);
}

function asksForReason(text: string): boolean {
  const normalized = text.normalize("NFC").toLowerCase();
  return /(?:^|[^\p{L}\p{N}])(?:why|what(?:'s| is) (?:the )?reason|reason (?:for|why)|tại sao|vì sao|lý do|nguyên nhân|tai sao|vi sao|ly do|nguyen nhan)(?=$|[^\p{L}\p{N}])/u.test(normalized);
}

export function twinQuestionsCompatible(a: string, b: string): boolean {
  a = a.replace(/\s+/gu, " ");
  b = b.replace(/\s+/gu, " ");
  return numbers(a) === numbers(b) && explicitNegation(a) === explicitNegation(b) && asksForReason(a) === asksForReason(b);
}
