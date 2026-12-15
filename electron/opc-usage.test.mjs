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
  const review=buyerReview({film:{business},next:"Test privately."},"en");
  const result=review.resolve({risks:"fit"});
  expect(result.next).toContain("after verifying payment");
  expect(result.risks).toContain("does not establish buyer demand");
  expect(()=>review.resolve({risks:"guaranteed profit"})).toThrow();
});

it("keeps an unsupported baseline suggestion out of both the draft and Ken decision",async()=>{
  const {produceShort}=await import("./opc-film.mjs");
  const film={hero:"firefly",palette:"jade",ending:"lighthouse",business:"commission",captions:["Home","Start","Storm","Arrive"]};
  const review="Offer a discount on 2027-01-01 for $100.";
  const draft=await produceShort(async()=>({review}),{locale:"en"},undefined,film,"pitch");
  expect(draft.warnings).toContain("unverified_reference");
  expect(draft.next).not.toContain(review);
  expect(buyerReview({...draft,next:review},"en").resolve({risks:"fit"}).decision).not.toContain(review);
});

it("keeps a separate operations call only when the film brief needs it",async()=>{
  const {assemble}=await import("./opc-departments.mjs");
  const ask=async(_,__,data,keys)=>Object.fromEntries(keys.map(k=>[k,k==="lead"?"operations":k==="film"?"use":"skip"]));
  const profile={product:"Animation"};
  const basic=await assemble(ask,"Produce a film",profile);
  expect(basic.roles).toEqual(["film"]);
  expect(basic.lead).toBe("film");
  expect((await assemble(ask,"Produce a film and a quality workflow",profile)).roles).toEqual(["film","operations"]);
});

it("holds copy, channel and timing fixed for an audience test",async()=>{
  const {audienceTest}=await import("./opc-usage.mjs");
  const previous={deliverable:"Approved copy",next:"Email after approval"};
  const answer=await audienceTest(async()=>({split:"role",deliverable:"New copy"}),previous,"Studios","en",[]);
  expect(answer).toMatchObject({...previous,warnings:[]});
  expect(answer.basis).toContain("budget owners");
});

it("keeps each follow-up question short and relevant to the chosen source of income",async()=>{
  const {buyerQuestionsFor,buyerQuestion}=await import("./opc-usage.mjs");
  for (const business of ["commission","sponsorship","licensing"]) {
    const keys=buyerQuestionsFor(business).enum;
    expect(keys).toEqual(["budget","exposure",business]);
    for (const key of keys) for (const locale of ["vi","en"]) {
      const text=buyerQuestion(key,locale);
      expect(text.split(" ").length).toBeLessThanOrEqual(28);
      expect(text.match(/\?/g)).toHaveLength(1);
    }
  }
});

it("recognizes only approved audience descriptions from older drafts in either language",async()=>{
  const {campaignForTest,audienceTest,pitchTest}=await import("./opc-usage.mjs");
  for(const locale of ["vi","en"]) {
    const before={deliverable:"Title\nOriginal",next:"After approval"};
    const {basis}=await audienceTest(async()=>({split:"history"}),before,"Studios",locale,[]);
    const previous=campaignForTest({...before,basis});
    expect(previous.split).toBe("history");
    const pitch=await pitchTest(async()=>({invitation:"0"}),previous,"Studios",locale,[],undefined,"commission");
    expect(pitch.basis).toContain(basis);
    expect(campaignForTest({...before,basis:basis+" extra",split:"unknown"}).split).toBeUndefined();
  }
});

it.each(["commission","licensing","sponsorship"])("asks for a specific %s quote from the first draft",async business=>{
  const {filmInvitation,pitchTest}=await import("./opc-usage.mjs");
  for (const locale of ["vi","en"]) {
    const invitation=filmInvitation(business,locale);
    expect(invitation).toMatch(locale==="vi"?/báo giá|đề xuất tài trợ/:/quote|sponsorship proposal/);
    const previous={deliverable:"Story\n"+invitation,next:"Hold"};
    const result=await pitchTest(async(_role,_prompt,data)=>{
      expect(data.choices).toHaveLength(2);
      expect(data.choices).not.toContain(invitation);
      return {invitation:"0"};
    },previous,"Studio",locale,[],undefined,business);
    expect(result.warnings).toEqual([]);
    expect(result.deliverable).not.toBe(previous.deliverable);
  }
});

it.each([
  ["Light","Light follows a firefly that cannot cross the dark ocean until a lighthouse guides it home."],
  ["Sorry","In Sorry a lost sailor apologizes to his family."],
  ["Xin lỗi","Xin lỗi kể về một đom đóm không thể giúp bạn vượt biển."],
])("allows story language about apologies and obstacles in %s",async (title,text)=>{
  const {usableFilmCopy}=await import("./opc-choices.mjs");
  expect(usableFilmCopy(text,title)).toBe(true);
  expect(usableFilmCopy("I cannot write an introduction for "+title,title)).toBe(false);
  expect(usableFilmCopy("Tôi không thể viết lời giới thiệu cho "+title,title)).toBe(false);
});

it("excludes the prior audience split and flags a repeated answer even if the model ignores its choices",async()=>{
  const {audienceTest,campaignForTest}=await import("./opc-usage.mjs");
  const before={deliverable:"Approved copy",next:"Email after approval"};
  for (const split of ["role","market","history"]) {
    const previous=campaignForTest(await audienceTest(async()=>({split}),before,"Studios","vi",[]));
    const choices=["role","market","history"].filter(key=>key!==split);
    const repeat=await audienceTest(async(_role,_brief,data,_keys,_deps,schema)=>{
      expect(data.previousSplit).toBe(split);
      expect(schema.split.enum).toEqual(choices);
      return {split};
    },previous,"Studios","vi",[]);
    expect(repeat).toMatchObject({...before,basis:"",warnings:["unverified_reference"]});
    expect(repeat.split).toBeUndefined();
    const changed=await audienceTest(async()=>({split:choices[0]}),previous,"Studios","vi",[]);
    expect(changed).toMatchObject({...before,split:choices[0],warnings:[]});
  }
});
