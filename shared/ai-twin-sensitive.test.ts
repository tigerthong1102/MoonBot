import { expect, it } from "vitest";
import { containsTwinCredential, sensitiveTwinLesson } from "./ai-twin-sensitive.ts";

it.each(["Pin điện thoại dùng được bao lâu?", "Khi nào thay pin?", "How do I pin a message?", "Ai là người mà xác nhận đơn hàng?"])("retains an unambiguous ordinary question: %s", question => {
  expect(containsTwinCredential(question)).toBe(false);
  expect(sensitiveTwinLesson({ question, answer: "Fixture answer." })).toBe(false);
});

it.each(["PIN điện thoại của tôi là gì?", "Mã PIN điện thoại là gì?", "Mã xác nhận đơn hàng là gì?"])("still withholds an ambiguous authentication question: %s", question => {
  expect(sensitiveTwinLesson({ question, answer: "1234" })).toBe(true);
});

it.each([
  "Mật khẩu của tôi: sample123",
  "mat khau la sample123",
  "My password is swordfish",
  "The passcode is sunflower.",
  "Mật khẩu của tôi là hoahồng",
  "mat khau la sen",
  "password is X",
  "passwd: orchid for this account",
  "My password is blue-green",
  'passcode is "violet"',
  '{"password":"abc123"}',
  '{"password":"abc","other":"keep"}',
  "OTP: 123456",
  "My PIN is 1234",
  '{"pin":"1234"}',
  "Mã PIN của tôi là 1234",
  "ma xac thuc 123456",
  "Bearer abcdefghijklmnop",
  "Basic dXNlcjpwYXNz",
  "Card 4111 1111 1111 1111",
  "sk-test-abcdefghijklmnopqrstuvwxyz",
])("rejects a recognized credential in a Twin lesson", (text) => {
  expect(containsTwinCredential(text)).toBe(true);
});

it.each(["What is your password policy?", "Your password is case-sensitive.", "The API key is generated in Settings.", "The invoice is 1250000 VND.", "Delivery is every Friday.", "basic rules", "basic mathematics"])("does not reject ordinary business text", (text) => {
  expect(containsTwinCredential(text)).toBe(false);
});

it("does not mistake numeric parts of UUIDs for payment cards", () => {
  expect(containsTwinCredential("Reference 41111111-1111-4111-8111-111111111111")).toBe(false);
});

it("checks credentials across question and answer boundaries without confusing ordinary prose", () => {
  expect(sensitiveTwinLesson({ question: "Basic", answer: "dXNlcjpwYXNz" })).toBe(true);
  expect(sensitiveTwinLesson({ question: "When?", aliases: ["What is my pass\u200bword?"], answer: "orchid" })).toBe(true);
  expect(sensitiveTwinLesson({ question: "Số thẻ của tôi?", answer: "fixture" })).toBe(true);
  expect(sensitiveTwinLesson({ question: "Why wait?", answer: "So the order can arrive." })).toBe(false);
  expect(sensitiveTwinLesson({ question: "What next?", answer: "Pin this document to the notice board." })).toBe(false);
});

it.each([
  "verification code", "authentication code", "2FA", "MFA token", "one-time code", "backup codes",
  "sign-in code", "login code", "security code", "password reset code", "recovery key", "access code",
  "authenticator app code", "two factor code", "TOTP", "email confirmation code", "SMS code",
  "mã xác nhận", "ma xac minh", "mã khôi phục", "mã dùng một lần", "mã đăng nhập",
  "código de verificación", "code de vérification", "Bestätigungscode", "認証コード", "验证码", "驗證碼", "인증 코드", "सत्यापन कोड",
  "код подтверждения", "код підтвердження", "kod weryfikacyjny", "doğrulama kodu", "codice di verifica", "código de verificação",
])("withholds authentication material labelled %s", label => {
  const question = "What is my " + label + "?";
  expect(sensitiveTwinLesson({ question, answer: "482913" })).toBe(true);
  expect(sensitiveTwinLesson({ question: "Reminder?", aliases: [question], answer: "orchid" })).toBe(true);
  expect(containsTwinCredential(label + ": 482913")).toBe(true);
});

it("keeps the Vietnamese relative clause exception narrow when an accent is mistyped", () => {
  expect(containsTwinCredential("Ai là người mà xác nhận đơn hàng?".normalize("NFD"))).toBe(false);
  for (const question of ["Mà xác nhận: 482913", "Mà xác nhận của tôi?", "Người mã xác nhận?", "ma xac nhan?"]) {
    expect(containsTwinCredential(question)).toBe(true);
    expect(sensitiveTwinLesson({ question, answer: "orchid" })).toBe(true);
  }
});
