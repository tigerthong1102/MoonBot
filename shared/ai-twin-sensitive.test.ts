import { expect, it } from "vitest";
import { containsTwinCredential, sensitiveTwinLesson } from "./ai-twin-sensitive.ts";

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
