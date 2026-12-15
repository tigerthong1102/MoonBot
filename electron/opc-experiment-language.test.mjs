import {expect,it} from "vitest";
import {readFileSync} from "node:fs";
import languages from "../shared/app-language-names.json" with {type:"json"};
import {audienceTest,buyerQuestion,buyerQuestionsFor,campaignForTest,filmInvitation,pitchTest} from "./opc-usage.mjs";
import {adjust,intervention} from "./opc-departments.mjs";
import {localBrief} from "./opc-jurisdiction.mjs";
import {buyerStep} from "./opc-room.mjs";

it.each(Object.keys(languages))("keeps %s experiment copy in the owner's catalog and preserves approved material",async locale=>{
  const pack=JSON.parse(readFileSync(new URL("../src/locales/"+locale+".json",import.meta.url),"utf8"));
  const text=key=>{
    const value=pack["kenGoal.experiment."+key];
    expect(value,locale+" "+key).toBeTruthy();
    return value;
  };
  const before={deliverable:"Approved copy\nOriginal",next:"After approval"};
  for (const split of ["role","market","history"]) {
    const answer=await audienceTest(async()=>({split}),before,"Studios",locale,[]);
    expect(answer).toMatchObject({...before,basis:text("splits."+split),split,warnings:[]});
    const previous=campaignForTest(answer);
    for (const business of ["commission","licensing","sponsorship"]) {
      for (const key of buyerQuestionsFor(business).enum) expect(buyerQuestion(key,locale)).toBe(text("buyerQuestions."+key));
      const change=async baseline=>pitchTest(async()=>({invitation:"0"}),baseline,"Studios",locale,[],undefined,business);
      expect(filmInvitation(business,locale)).toBe(text("offers."+business+"0"));
      const draft=await change(previous);
      expect(draft).toMatchObject({deliverable:"Approved copy\n"+text("offers."+business+"0"),split,
        next:before.next,basis:answer.basis+" "+text("invitation"),warnings:[]});
      const other=await change(campaignForTest(draft));
      expect(other.deliverable).toBe("Approved copy\n"+text("offers."+business+"1"));
      expect(other.deliverable).not.toBe(draft.deliverable);
      const last=await pitchTest(async()=>({invitation:"1"}),campaignForTest(draft),"Studios",locale,[],undefined,business);
      expect(last.deliverable).toBe("Approved copy\n"+text("offers."+business+"2"));
      expect(new Set([draft.deliverable,other.deliverable,last.deliverable]).size).toBe(3);
    }
  }
  for (const metric of ["views","leads","orders","tests"]) {
    for (const variable of intervention(metric).enum) {
      const plan={variable};
      expect(adjust(plan,{metric},undefined,locale)).toBe(variable);
      expect(plan.strategy).toBe([text("change."+variable),metric==="tests"?"":text("caution"),text("stop")].filter(Boolean).join(" "));
    }
  }
  for (const [country,key] of [["Vietnam","formVN"],["United States","formUS"],["Japan","formOther"]])
    expect(localBrief({country,evidence:[]},locale).check).toBe(text(key));
  const room=[{target:"ken",question:"Cheapest test?"}];
  const job={room,answers:[{key:"film",film:{}}],summary:{decision:"A",next:"B"}};
  for (const roles of [["film"],["film","marketing"]])
    expect(buyerStep({...job,roles},locale)).toBe(text(roles.includes("marketing")?"marketingLead":"ownerLead")+" A B");
});
