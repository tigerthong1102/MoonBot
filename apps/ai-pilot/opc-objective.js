import {allowedInputs,readyFor,roleFor} from "./opc-roles.js";
import {reconcileCash} from "./opc-cash.js";

const specialists={
  sales:["sales","Analyze the inquiry and draft a personal reply from the seller. No invented terms, prices, discounts or promises."],
  marketing:["marketing","Write actual campaign copy from the seller to the audience, a channel and a schedule. No invented benefits or endorsements."],
  operations:["week","Write a short executable SOP including ordered steps, owner, dependencies and a measurable check."],
  finance:["cash","Explain the reconciled cash flow and a recorded category to investigate. Do not compute new amounts or infer profit."],
  research:["marketing","Compare the approved offer with the cited competitor pricing excerpt. Identify a positioning experiment without assuming superiority."],
};
export const specialistIds=Object.freeze(Object.keys(specialists));
export function objectiveContract(id,profile) {
  if (!specialistIds.includes(id)) throw Error("Unknown specialist");
  const [kind,assignment]=specialists[id],base=roleFor(kind);
  return {...base,assignment,ready:readyFor(kind,profile),role:id==="research"?"research":base.role,
    model:"explicit-local",calls:1,tools:id==="finance"?["reconcileCash"]:id==="research"?["n8n-pricing"]:[]};
}
export function objectiveFields(id,profile) {
  const contract=objectiveContract(id,profile);
  if (!contract.ready) throw Error("Missing input");
  const data={...allowedInputs(contract.kind,profile)};
  if (id==="finance") {
    const report=reconcileCash(data.cash,profile.locale);
    if (!report.text) throw Error("Reconciliation required");
    delete data.cash;
    data.report=report.text;
    data.net=report.net;
    data.direction=report.costs.length?"out":"in";
    data.entries=report.costs.length?report.costs:[{category:profile.locale==="vi"?"Thu":"Cash in",amount:report.income}];
  }
  return data;
}
