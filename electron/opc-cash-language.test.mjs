import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import languages from "../shared/app-language-names.json" with {type:"json"};
import {objectiveFields} from "../apps/ai-pilot/opc-objective.js";
import {specialistText} from "./opc-choices.mjs";
import {financeReview} from "./opc-results.mjs";

it.each(Object.keys(languages))("renders recorded categories and their supporting evidence in %s",locale=>{
  const catalog=JSON.parse(readFileSync(new URL("../src/locales/"+locale+".json",import.meta.url),"utf8"));
  const t=specialistText(locale);
  const expense="2026-12,USD,5.00,4.00\n2026-12-02,a,out,0.10\n2026-12-03,b,ai,0.20\n2026-12-04,c,cloud,0.30\n2026-12-05,d,subscription,0.40";
  const income="2026-12,USD,5.00,5.30\n2026-12-01,a,in,0.30";
  for (const cash of [expense,income]) {
    const fields=objectiveFields("finance",{locale,cashSource:"Local",cash},t);
    expect(fields.entries.map(e=>e.category)).toEqual(cash===income?["in"]:["out","ai","cloud","subscription"]);
    expect(fields.report).toContain(catalog["kenGoal.cash.caution"]);
    expect(fields.report).toContain(catalog["kenGoal.cash.net"]+" · "+fields.net);
    expect(fields.report).not.toMatch(/kenGoal\.|\{count\}/);
    for (const {category,amount} of fields.entries) {
      const answer={basis:category,deliverable:cash===income?"payment":"receipt"};
      const warnings=[];
      financeReview(fields,answer,warnings);
      expect(warnings).toEqual([]);
      expect(answer.basis).toBe(catalog["kenGoal.cash."+category]+" · "+amount);
      expect(answer.deliverable).toContain(catalog[cash===income?"kenGoal.financePayment":"kenGoal.financeReceipt"]);
      expect(answer.next).toBe(catalog[cash===income?"kenGoal.financeDeposit":"kenGoal.financeCategory"]);
      expect(JSON.stringify(answer)).not.toMatch(/undefined|kenGoal\./);
    }
    const warnings=[],answer={basis:cash===income?"cloud":"in",deliverable:"receipt"};
    financeReview(fields,answer,warnings);
    expect(warnings).toContain("unverified_reference");
    expect(answer.basis).toBe(catalog["kenGoal.financeLedger"]);
  }
});
