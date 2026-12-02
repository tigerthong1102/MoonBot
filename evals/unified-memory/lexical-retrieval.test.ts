import { expect, it } from "vitest";
import { lexicalCandidates } from "./lexical-retrieval.ts";
import { padCases, shortlistCases } from "./lexical-cases.ts";

it("ranks permitted candidates locally without reading or returning answers", () => {
  const items = [
    { id: "hidden", question: "Hóa đơn mẫu A tháng 3?", allowProvider: false },
    { id: "best", question: "Hóa đơn mẫu A tháng 3 như thế nào?", allowProvider: true },
    { id: "other", question: "Hóa đơn mẫu B tháng 4?", allowProvider: true },
  ];
  expect(lexicalCandidates("Hóa đơn mẫu A tháng 3?", items, 1)).toEqual(["best"]);
  expect(lexicalCandidates("🔒", items, 10)).toEqual([]);
});

it("abstains on duplicates, including unapproved duplicates, and rejects invalid limits", () => {
  const items = [
    { id: "a", question: "Hóa đơn?", allowProvider: true },
    { id: "b", question: " HÓA ĐƠN！ ", allowProvider: false },
  ];
  expect(lexicalCandidates("hóa đơn", items, 10)).toEqual([]);
  expect(() => lexicalCandidates("hóa đơn", items, 0)).toThrow("invalid candidate limit");
});

it("shows that word overlap cannot retrieve a cross-language paraphrase", () => {
  const items = [{ id: "vietnamese", question: "Tôi muốn hoàn tiền", allowProvider: true }];
  expect(lexicalCandidates("How do I request a refund?", items, 10)).toEqual([]);
});

it("retains ambiguous cases intact for the real recall guard", () => {
  const candidates = [
    { id: "a", question: "Hóa đơn?", answer: "a", allowProvider: true },
    { id: "b", question: "HÓA ĐƠN！", answer: "b", allowProvider: false },
  ];
  const cases = [{ id: "fixture", query: "hóa đơn", candidates, expected: null }];
  expect(shortlistCases(cases, 5)[0]!.candidates).toEqual(candidates);
});

it("never promotes a private fixture question into an approved distractor", () => {
  const cases = [
    { id: "first", query: "one", expected: null, candidates: [{ id: "hidden", question: "Private fixture?", answer: "x", allowProvider: false }] },
    { id: "second", query: "two", expected: null, candidates: [{ id: "public", question: "Public fixture?", answer: "y", allowProvider: true }] },
  ];
  const padded = padCases(cases);
  expect(padded[0]!.candidates).toContainEqual(cases[0]!.candidates[0]);
  expect(padded[1]!.candidates.some(candidate => candidate.question === "Private fixture?")).toBe(false);
});

it("does not add a distractor identical to a query with no expected match", () => {
  const cases = [
    { id: "negative", query: "Số dư ngân hàng mẫu có lệch không?", expected: null, candidates: [] },
    { id: "other", query: "Khác", expected: null, candidates: [{ id: "public", question: "SỐ DƯ NGÂN HÀNG MẪU CÓ LỆCH KHÔNG!", answer: "x", allowProvider: true }] },
  ];
  expect(padCases(cases)[0]!.candidates).toEqual([]);
});
