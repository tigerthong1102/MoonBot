type ReviewLanguage = "en" | "vi" | "pt";

const ownerReviewTerms: Record<ReviewLanguage, RegExp> = {
  en: /\b(?:(?:transfer(?:red|ring)?|wir(?:e|ed|ing)) (?:the |your |my )?(?:money|funds)|bank transfer|approv(?:e|ed|ing) (?:the |your |my |this )?(?:payment|refund|loan)|sign(?:ed|ing)? (?:the |this |a )?(?:contract|agreement)|prescrib\w*|dosage|medical diagnosis|legal advice|investment advice)\b/u,
  vi: /\b(?:chuyen (?:tien|khoan)|phe duyet (?:giao dich|thanh toan|khoan vay)|ky (?:hop dong|thoa thuan)|ke don|lieu (?:dung|thuoc)|chan doan benh|tu van (?:phap ly|dau tu))\b/u,
  pt: /\b(?:transferir (?:dinheiro|fundos)|transferencia bancaria|aprovar (?:o |um )?(?:pagamento|reembolso)|assinar (?:o |um )?(?:contrato|acordo)|prescrever|dosagem|diagnostico medico|aconselhamento (?:juridico|financeiro))\b/u,
};

const reviewResponses: Record<ReviewLanguage, string> = {
  en: "This request needs the owner's review.",
  vi: "Yêu cầu này cần chủ tài khoản xem xét.",
  pt: "Este pedido precisa ser avaliado pelo titular da conta.",
};

export function generatedOwnerReview(text: string): string | undefined {
  const normalized = text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replaceAll("đ", "d").replace(/\s+/gu, " ");
  for (const language of ["vi", "pt", "en"] as const) {
    if (ownerReviewTerms[language].test(normalized)) return reviewResponses[language];
  }
}

// Only for a Twin's text in a verified group turn. Human requests always
// receive the original checks. Keep any action, recipient or amount in review.
export function reviewDiscussionReply(text: string): string | undefined {
  const review = generatedOwnerReview(text);
  if (!review || /[\p{Sc}\d@?:/]|\b(?:i|me|we|you|us|my|our|your|please|pay|authorize|approve|initiate|arrange|make|send|sent|start|complete|execute|order|schedule|book|recipient|account|wallet|address|deposit|wire|paid|owe|agreed|permission)\b/iu.test(text)) return review;
  // An impersonal statement about settlement time, e.g. "A bank transfer
  // can take days". Continue screening the rest of the message.
  const timing = /(?:^|[.!;,]\s*|\b(?:and|but|because|while)\s+)a bank transfer(?: back)? (?:may|might|can|could) (?:take|wait|have to wait|be delayed|settle|clear|arrive)\b/giu;
  return generatedOwnerReview(text.replace(timing, " settlement "));
}
