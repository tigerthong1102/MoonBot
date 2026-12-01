import { expect, it } from "vitest";
import { lexicalCandidates } from "./lexical-retrieval.ts";
import { shortlistCases } from "./lexical-cases.ts";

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
