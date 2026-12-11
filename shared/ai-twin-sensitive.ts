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
  return text.normalize("NFC").replace(/(?<!\p{L})(người\s+)mà(?=\s+xác\s+nhận(?!\p{L}))/giu, "$1").normalize("NFKD").replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, "")
    .toLowerCase().replace(/đ/gu, "d").replace(/ı/gu, "i").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// Keep language coverage in sync with the independent Inbox release fixtures.
// Punctuation and spacing vary within compounds and contractions.
const localizedCodeLabels = [
  "साइन-इन कोड", "サインインコード", "código de entrada", "登录代码", "登入代碼", "код для входу", "код для входа", "oturum açma kodu",
  "Bestätigungscode", "Verifizierungscode", "Sicherheitscode", "Authentifizierungscode", "Zugangscode", "Zugriffscode", "Anmeldecode", "Einmalcode", "Passwort", "Kennwort",
  "código de verificación", "código de seguridad", "código de autenticación", "código de acceso", "código de inicio de sesión", "contraseña",
  "code de vérification", "code de sécurité", "code d’authentification", "code de connexion", "code d’accès", "mot de passe",
  "सत्यापन कोड", "प्रमाणीकरण कोड", "एक्सेस कोड", "प्रवेश कोड", "सुरक्षा कोड", "पासवर्ड",
  "認証コード", "確認コード", "アクセスコード", "ログインコード", "暗証番号", "パスワード",
  "código de verificação", "código de segurança", "código de autenticação", "código de acesso",
  "验证码", "驗證碼", "认证码", "認證碼", "访问码", "存取碼", "存取代碼", "访问代码", "認證代碼", "登入碼", "登录码", "密码", "密碼",
  "код підтвердження", "код автентифікації", "код аутентифікації", "код доступу", "код входу", "код безпеки", "пароль",
  "mã truy cập", "mã đăng nhập", "mã xác thực", "mã xác minh", "mã xác nhận",
  "doğrulama kodu", "erişim kodu", "giriş kodu", "güvenlik kodu",
  "kod weryfikacyjny", "kod uwierzytelniający", "kod uwierzytelniania", "kod dostępu", "kod logowania", "hasło",
  "код подтверждения", "код аутентификации", "код авторизации", "код доступа", "код входа", "код безопасности",
  "codice di verifica", "codice di sicurezza", "codice di autenticazione", "codice di accesso", "codice d’accesso",
  "kode autentikasi", "kode otentikasi", "kode akses", "kode verifikasi", "kode masuk", "kata sandi",
  "รหัสยืนยัน", "รหัสตรวจสอบสิทธิ์", "รหัสการเข้าถึง", "รหัสเข้าถึง", "รหัสเข้าสู่ระบบ", "รหัสผ่าน",
  "کد احراز هویت", "کد دسترسی", "کد تأیید", "کد ورود", "رمز عبور", "گذرواژه",
  "인증 코드", "인증 번호", "액세스 코드", "접근 코드", "접속 코드", "로그인 코드", "비밀번호",
].map(label => securityWords(label).replaceAll(" ", ""));

// Withhold authentication labels even without an adjacent value. A question, alias,
// or earlier turn may supply the label while the answer contains only the secret.
function authenticationMaterial(words: string): boolean {
  if (/\b(?:[th]?otp|2fa|mfa|two factor|multi factor|one time (?:password|passcode|code|pin|token)|authenticator)\b/u.test(words)) return true;
  if (/\b(?:verif(?:y|ication)|auth(?:entication|orization)?|security|confirmation|access|backup|recovery|reset|unlock|login|log in|sign in|sms|email|activation|validation|challenge|device pairing) ?(?:codes?|tokens?|keys?|pins?|secrets?|numbers?)\b/u.test(words)) return true;
  if (/\b(?:client secret|secret key|api secret|session (?:cookie|token)|bearer token|personal access token|recovery words|mnemonic phrase|security answer|card verification value)\b/u.test(words)) return true;
  if (/\bma (?:xac (?:thuc|nhan|minh)|bao mat|dang nhap|khoi phuc|du phong|dung mot lan|mo khoa|kich hoat|kiem tra bao mat)\b/u.test(words)) return true;
  if (/\b(?:senha|sifre)\b/u.test(words)) return true;
  const compact = words.replaceAll(" ", "");
  return localizedCodeLabels.some(label => compact.includes(label));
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
    const safePin = normalized
      .replace(/^pin dien thoai dung duoc bao lau[?？.! ]*$/u, "battery")
      .replace(/^khi nao thay pin[?？.! ]*$/u, "battery")
      .replace(/^how do i pin a message[?？.! ]*$/u, "bookmark");
    if (/số\s*thẻ/iu.test(field.normalize("NFC")) || label.test(safePin.replace(/^pin (?:this|that|the) (?:document|message|note)\b/u, ""))) return true;
  }
  return questions.some(question => containsTwinCredential(question + " " + lesson.answer));
}
