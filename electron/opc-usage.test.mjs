import {expect,it} from "vitest";
import {compactInput,outputBudget,reusableTeam} from "./opc-usage.mjs";
import {buyerReview} from "./opc-film.mjs";

it("keeps the task and source while dropping duplicate goal text and fetch metadata",()=>{
  const brief={goal:"Sell a short film",fields:{goal:"Sell a short film",locale:"vi",source:"Owner",
    sales:0,consent:false},found:[{text:"Premiere",score:77,key:"priority"}],
    evidence:{url:"https://example.com",excerpt:"Originals",hash:"unused",readAt:10}};
  const text=compactInput(brief);
  expect(text.match(/Sell a short film/g)).toHaveLength(1);
  expect(JSON.parse(text)).toEqual({fields:{goal:brief.goal,sales:0,consent:false},found:[{text:"Premiere",key:"priority"}],
    evidence:{url:"https://example.com",excerpt:"Originals"}});
  expect(brief.evidence.hash).toBe("unused");
});

it("bounds structured answers and keeps capacity for narrative fields",()=>{
  expect(outputBudget(["risks"],{risks:{enum:["cost","fit"]}})).toBe(84);
  expect(outputBudget(["question","strategy"])).toBeGreaterThan(200);
  expect(outputBudget(Array(8).fill("long"))).toBe(768);
});

it("never reuses an incomplete assignment",()=>{
  expect(reusableTeam({autoTeam:true,missing:["sales"],team:{}})).toBeUndefined();
  expect(reusableTeam({roles:[],team:{}})).toBeUndefined();
});

it.each(["licensing","sponsorship","commission"])("requires evidence before more %s production",business=>{
  const review=buyerReview({film:{business},next:"Test privately."},false);
  const result=review.resolve({risks:"fit"});
  expect(result.next).toContain("after verifying payment");
  expect(result.risks).toContain("does not establish buyer demand");
  expect(()=>review.resolve({risks:"guaranteed profit"})).toThrow();
});
