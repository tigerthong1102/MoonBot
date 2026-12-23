import { it, expect } from "vitest";
import { memoryReview } from "./browser-memory";
it("suggests only repeated entries in the same section",()=>{
  expect(memoryReview("Alpha\nAlpha\n# Notes\nAlpha\n alpha\nalpha").map(r=>r.index)).toEqual([1]);
});
it("leaves code, checklists, quoted text and nested notes alone",()=>{
  expect(memoryReview("~~~\nA\nA\n~~~\n- [ ] A\n- [ ] A\n> A\n> A\nA\nA\n  B")).toEqual([]);
});
it("respects local dates, keeps invalid dates and the final day",()=>{
  const text=["2026-02-28","2026-02-30","2026-03-02","2026-03-03"].map(d=>"- 2026-01-01 · fact · until "+d).join("\n");
  expect(memoryReview(text,new Date(2026,2,2)).map(r=>r.index)).toEqual([0]);
});
