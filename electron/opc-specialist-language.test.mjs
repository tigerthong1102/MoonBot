import {it,expect} from "vitest";
import {campaignReview,operationsReview,salesReview,salesActionsFor} from "./opc-choices.mjs";
import {financeReview} from "./opc-results.mjs";

it.each([
  ["pt-BR","Olá","e-mail","Antes de começar","Fluxo de caixa líquido","Confirme"],
  ["vi","Chào","email","Trước khi bắt đầu","Dòng tiền ròng","Xác nhận"],
  ["en","Hi","email","Before starting","Net cash flow","Confirm"],
  ["unknown","Hi","email","Before starting","Net cash flow","Confirm"],
])("renders approved choices and private figures using the requested locale %s", (locale,hello,channel,step,cash,next)=>{
  const fields={locale,customer:"Mai {scope} $&",product:"Studio",question:"Help?",goal:"Review",net:"USD 8.00",
    direction:"in",entries:[{category:"sale",amount:"USD 8.00"}]};
  const sale={deliverable:"needs",pending:"scope"};
  const campaign={deliverable:"Studio",cta:"needs",channel:"email",next:"nextDay"};
  const operations={deliverable:"Review a sample",metric:"Products needing manual corrections"};
  const finance={basis:"sale",deliverable:"payment"};
  const warnings=[];
  salesReview(fields,sale,warnings);
  campaignReview(fields,campaign,warnings);
  operationsReview(fields,operations,warnings);
  financeReview(fields,finance,warnings);
  expect(warnings).toEqual([]);
  expect(sale.deliverable).toContain(hello+" Mai {scope} $&,");
  expect(campaign.next).toContain(channel);
  expect(operations.deliverable).toContain(step);
  expect(finance.deliverable).toContain(cash+" · USD 8.00");
  const actions=salesActionsFor(["sales","operations"],false);
  const summary=actions.resolve({decision:"__proto__",risks:"missing",next:"operations"},locale);
  expect(summary.replaced).toEqual(["decision"]);
  expect(summary.next).toContain(next);
  expect(JSON.stringify([sale,campaign,operations,finance,summary])).not.toContain("kenGoal.");
});
