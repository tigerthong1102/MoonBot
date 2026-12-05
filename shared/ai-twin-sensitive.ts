import { holdsCredential, redactSecretsInText } from "./redact.ts";

function luhn(value: string): boolean {
  if (value.length < 13 || value.length > 19 || /^(\d)\1+$/u.test(value)) return false;
  let sum = 0;
  for (let i = value.length - 1, position = 0; i >= 0; i--, position++) {
    let digit = Number(value[i]);
    if (position % 2) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
  }
  return sum % 10 === 0;
}

function securityWords(text: string): string {
  return text.normalize("NFKD").replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, "")
    .toLowerCase().replace(/đ/gu, "d").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const localizedCodeLabels = [
  "Bestätigungscode", "Verifizierungscode", "Sicherheitscode", "kod weryfikacyjny", "doğrulama kodu",
  "код подтверждения", "код підтвердження", "認証コード", "確認コード", "验证码", "驗證碼",
  "인증 코드", "인증코드", "सत्यापन कोड",
].map(securityWords);

// Withhold authentication labels even without an adjacent value. A question, alias,
// or earlier turn may supply the label while the answer contains only the secret.
function authenticationMaterial(words: string): boolean {
  if (/\b(?:[th]?otp|2fa|mfa|two factor|multi factor|one time (?:password|passcode|code|pin|token)|authenticator)\b/u.test(words)) return true;
  if (/\b(?:verif(?:y|ication)|auth(?:entication|orization)?|security|confirmation|access|backup|recovery|reset|unlock|login|log in|sign in|sms|email|activation|validation|challenge|device pairing) ?(?:codes?|tokens?|keys?|pins?|secrets?|numbers?)\b/u.test(words)) return true;
  if (/\b(?:client secret|secret key|api secret|session (?:cookie|token)|bearer token|personal access token|recovery words|mnemonic phrase|security answer|card verification value)\b/u.test(words)) return true;
  if (/\bma (?:xac (?:thuc|nhan|minh)|bao mat|dang nhap|khoi phuc|du phong|dung mot lan|mo khoa|kich hoat|kiem tra bao mat)\b/u.test(words)) return true;
  if (/\b(?:codigo de (?:verificacao|verificacion|seguranca|seguridad)|code de (?:verification|securite)|codice di (?:verifica|sicurezza))\b/u.test(words)) return true;
  return localizedCodeLabels.some(label => words.includes(label));
}

export function containsTwinCredential(text: string): boolean {
  if (authenticationMaterial(securityWords(text))) return true;
  for (const candidate of [text, text.normalize("NFKC"), text.normalize("NFD")]) {
    if (holdsCredential(candidate) || redactSecretsInText(candidate) !== candidate) return true;
  }
  for (const match of text.normalize("NFKC").matchAll(/\bbasic\s+([A-Za-z0-9+/]{4,2048}={0,2})(?![A-Za-z0-9+/=])/giu)) {
    try { const decoded = atob(match[1]!); if (decoded.length > 1 && decoded.includes(":")) return true; } catch {}
  }
  const normalized = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  if (/\b(?:otp|ma\s*xac\s*thuc|cvv|cvc|pin)\s*[:=]?\s*\d{3,8}\b/u.test(normalized)) return true;
  // An explicit password assignment can contain a single word or character.
  // Keep the standalone English case-sensitivity notice usable as policy copy.
  const policyNotice = /^(?:your|the) (?:password|passcode) is case[- ](?:in)?sensitive[.!]?$/iu.test(text.trim());
  if (!policyNotice && /\b(?:password|passcode|passwd|mat\s*khau)\b["']?\s*(?:cua\s+toi\s*)?(?::|=|\bla\b|\bis\b)\s*\S/u.test(normalized)) return true;
  const assignment = /\b(?:password|passcode|passwd|mat\s*khau|ma\s*(?:otp|pin|cvv|cvc)|otp|pin|cvv|cvc|api[ _-]*key|access[ _-]*token|auth[ _-]*token)\b["']?\s*(?:cua\s+toi\s*)?(:|=|\bla\b|\bis\b)\s*(["']?)([^\s,;"']{3,})/gu;
  for (const match of normalized.matchAll(assignment)) {
    const value = match[3]!.replace(/[.!?]+$/u, "");
    if (/[\d_@#$%+/*]/u.test(value) || ((match[1] === ":" || match[1] === "=") && (match[2] || match.index! + match[0].length === normalized.trimEnd().length))) return true;
  }
  for (const match of normalized.matchAll(/(?<![\p{L}\p{N}_-])\d(?:[ -]?\d){12,18}(?![\p{L}\p{N}_-])/gu)) {
    if (luhn(match[0].replace(/\D/gu, ""))) return true;
  }
  return false;
}

// A bare answer may be a secret only in the context of its question or alias.
// Conservatively withhold credential-related lessons, including ambiguous policy FAQs.
export function sensitiveTwinLesson(lesson: { question: string; answer: string; aliases?: readonly string[] }) {
  const questions = [lesson.question, ...(lesson.aliases ?? [])];
  const fields = [...questions, lesson.answer];
  if (fields.some(containsTwinCredential)) return true;
  const label = /\b(?:pass\s*(?:word|code|phrase)|passwd|mat\s*khau|ma\s*(?:xac\s*thuc|bao\s*mat|dang\s*nhap)|otp|pin|cvv|cvc|api[ _-]*key|(?:access|auth|refresh)[ _-]*token|private[ _-]*key|recovery[ _-]*(?:code|phrase)|seed[ _-]*phrase|card[ _-]*number|so\s*the(?:\s+(?:tin\s*dung|ngan\s*hang|ghi\s*no)|(?=\s*(?:$|[?:=]))))\b/u;
  for (const field of fields) {
    const normalized = field.normalize("NFKD").replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, "").toLowerCase().replace(/đ/gu, "d");
    if (/số\s*thẻ/iu.test(field.normalize("NFC")) || label.test(normalized.replace(/^pin (?:this|that|the) (?:document|message|note)\b/u, ""))) return true;
  }
  return questions.some(question => containsTwinCredential(question + " " + lesson.answer));
}
