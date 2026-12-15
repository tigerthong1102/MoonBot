import {expect,it} from "vitest";
import languages from "../shared/app-language-names.json" with {type:"json"};
import {readFileSync} from "node:fs";
import {buyerReview,produceShort} from "./opc-film.mjs";

it.each(Object.keys(languages))("uses the %s catalog for film reviews without altering the creator's captions",async locale=>{
  const pack=JSON.parse(readFileSync(new URL("../src/locales/"+locale+".json",import.meta.url),"utf8"));
  const text=key=>{
    const value=pack["kenGoal.filmReview."+key];
    expect(value,locale+" "+key).toBeTruthy();
    return value;
  };
  const story={palette:"plum",hero:"firefly",ending:"lighthouse",title:"A",opening:"B",turn:"C",endingLine:"D"};
  for (const business of ["commission","licensing","sponsorship"]) {
    const draft=await produceShort(async()=>({...story,business}),{locale});
    expect(draft.deliverable).toBe("A\nB\nC\nD");
    expect(draft.basis).toBe(text("businesses."+business));
    expect(draft.next).toBe(text("tests."+business));
    const buyer=buyerReview(locale);
    for(const risk of ["rights","fit","cost"]) {
      const review=buyer.resolve({risks:risk,decision:"Check audience fit.",next:"Review the evidence."});
      expect(review.decision).toBe("Check audience fit.");
      expect(review.risks).toBe(text("risks."+risk));
      expect(review.next).toBe(["Review the evidence.",text("cash")].join(" "));
    }
    for (const review of ["rights","audience","brief"]) {
      const edited=await produceShort(async()=>({review}),{locale},undefined,draft.film,"pitch");
      expect(edited.next).toBe(text("checks."+review));
    }
  }
});
