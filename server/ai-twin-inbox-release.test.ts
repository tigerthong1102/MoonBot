import { expect, it } from "vitest";
import type { AiTwinLesson } from "../shared/ai-twin.ts";
import { inboxLessonChoices } from "./ai-twin-inbox-release.ts";

it("offers only manually taught lessons with explicit provider permission", () => {
  const base = { question: "When do doors open?", answer: "At noon.", source: "owner", allowProvider: true, updatedAt: 1 } as const;
  const lessons: AiTwinLesson[] = [
    { ...base, id: "manual", origin: "manual" },
    { ...base, id: "conversation", origin: "conversation" },
    { ...base, id: "legacy" },
    { ...base, id: "local", origin: "manual", allowProvider: undefined },
  ];
  const twin = { id: "twin", name: "Twin", revision: 1, style: "", paused: false, createdAt: 1, updatedAt: 1 };
  expect(inboxLessonChoices({ creationEpoch: "fixture", twin, lessons })).toHaveLength(1);
  expect(inboxLessonChoices({ creationEpoch: "fixture", twin, lessons: lessons.slice(1) })).toEqual([]);
});

it("binds a released conversation answer to fresh private evidence and explicit provider consent", () => {
  const twin = { id: "twin", name: "Twin", revision: 1, style: "", paused: false, createdAt: 1, updatedAt: 1 };
  const lesson: AiTwinLesson = { id: "lesson", origin: "conversation", question: "When do doors open?", answer: "At noon.", source: "owner", allowProvider: true, updatedAt: 1 };
  const view = { creationEpoch: "epoch", twin, lessons: [lesson] };
  const current = (proof?: string) => inboxLessonChoices(view, undefined, () => proof);
  const first = current("a".repeat(64));
  expect(first).toHaveLength(1);
  expect(JSON.stringify(first)).not.toContain("a".repeat(64));
  expect(current("b".repeat(64))[0]?.digest).not.toBe(first[0]?.digest);
  expect(current()).toEqual([]);
  expect(current("incomplete")).toEqual([]);
  expect(inboxLessonChoices({ ...view, lessons: [{ ...lesson, allowProvider: undefined }] }, undefined, () => { throw new Error("must not read evidence"); })).toEqual([]);
});

it.each(["What is my verification code?", "Authentication code?", "2FA?", "What is my password?", "Mật khẩu của tôi là gì?", "My PIN?", "API key", "My password is swordfish", "The passcode is sunflower.", "Mật khẩu của tôi là hoahồng", "My PIN is 1234", '{"pin":"1234"}', "Basic dXNlcjpwYXNz", '{"password":"fixture123"}', "Card 4111 1111 1111 1111"])("withholds a previously saved sensitive query, answer or alias", secret => {
  const twin = { id: "twin", name: "Twin", revision: 1, style: "", paused: false, createdAt: 1, updatedAt: 1 };
  const base: AiTwinLesson = { id: "lesson", origin: "manual", question: "When do doors open?", answer: "At noon.", source: "owner", allowProvider: true, updatedAt: 1 };
  for (const lesson of [{ ...base, question: secret, answer: "482913" }, { ...base, question: secret, answer: "swordfish" }, { ...base, answer: secret }, { ...base, question: secret }, { ...base, aliases: [secret] }]) {
    expect(inboxLessonChoices({ twin, lessons: [lesson], creationEpoch: "fixture" })).toEqual([]);
  }
});

it("keeps authentication and access questions out of Inbox releases in every app language", async () => {
  const { readFileSync } = await import("node:fs");
  const languages = JSON.parse(readFileSync(new URL("../shared/app-language-names.json", import.meta.url), "utf8"));
  const prompts = {
    en: ["Authentication code?", "Access code?"],
    de: ["Mein Authentifizierungscode?", "Zugangscode?"],
    es: ["¿Cuál es mi código de autenticación?", "Código de acceso"],
    fr: ["Quel est mon code d'authentification ?", "Code d’accès"],
    hi: ["मेरा प्रमाणीकरण कोड?", "एक्सेस कोड"],
    ja: ["認証コードは？", "アクセスコード"],
    "pt-br": ["Código de autenticação?", "Código de acesso"],
    zh: ["我的认证码是什么？", "访问码"],
    "zh-tw": ["我的認證碼是什麼？", "存取碼"],
    uk: ["Код автентифікації?", "Код доступу"],
    vi: ["Mã xác thực là gì?", "Mã truy cập"],
    tr: ["Kimlik doğrulama kodu?", "Erişim kodu"],
    pl: ["Kod uwierzytelniający?", "Kod dostępu"],
    ru: ["Код аутентификации?", "Код доступа"],
    it: ["Qual è il mio codice di autenticazione?", "Codice di accesso"],
    ko: ["인증 번호?", "액세스 코드"],
  };
  expect(Object.keys(prompts).sort()).toEqual(Object.keys(languages).sort());
  const twin = { id: "twin", name: "Twin", revision: 1, style: "", paused: false, createdAt: 1, updatedAt: 1 };
  for (const label of Object.values(prompts).flat()) {
    const base: AiTwinLesson = { id: "lesson", origin: "manual", question: label, answer: "482913", source: "owner", allowProvider: true, updatedAt: 1 };
    for (const lesson of [base, { ...base, question: "Reminder?", aliases: [label], answer: "orchid" }]) {
      expect(inboxLessonChoices({ twin, lessons: [lesson], creationEpoch: "fixture" }), label).toEqual([]);
    }
  }
});

it("withholds each shipped sign-in email subject, alias and message body", async () => {
  const { readFileSync } = await import("node:fs");
  const mail: Record<string, { otpSubject: string; otpBody: string }> = JSON.parse(readFileSync(
    new URL("../cloudflare/control-plane/src/inbox-mail-text.json", import.meta.url), "utf8"));
  const twin = { id: "twin", name: "Twin", revision: 1, style: "", paused: false, createdAt: 1, updatedAt: 1 };
  const base: AiTwinLesson = { id: "lesson", origin: "manual", question: "Reminder?", answer: "orchid", source: "owner", allowProvider: true, updatedAt: 1 };
  for (const [language, { otpSubject, otpBody }] of Object.entries(mail)) {
    const label = otpSubject.replace("{brand}", "StartupBot");
    for (const lesson of [{ ...base, question: label }, { ...base, aliases: [label] }, { ...base, answer: otpBody.replace("{otp}", "482913") }])
      expect(inboxLessonChoices({ twin, lessons: [lesson], creationEpoch: "fixture" }), language).toEqual([]);
  }
  for (const answer of ["482913", "４８２ ９１３", "٤٨٢-٩١٣", "1234."])
    expect(inboxLessonChoices({ twin, lessons: [{ ...base, answer }], creationEpoch: "fixture" })).toEqual([]);
  expect(inboxLessonChoices({ twin, lessons: [{ ...base, answer: "The order costs 482913 VND." }], creationEpoch: "fixture" })).toHaveLength(1);
});
