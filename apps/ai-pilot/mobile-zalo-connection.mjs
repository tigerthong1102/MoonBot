import { Fault } from "./fault.mjs";
import { terms, english, termsVersion } from "./zalo-authorization.js";

const valid = (value, pattern) => typeof value === "string" && pattern.test(value);
const bad = () => { throw new Fault(400,"invalid_request"); };

export async function mobileZaloConnection(input, call) {
  const {action, binding, slot} = input;
  if (action === "list") {
    const identity = await call({action:"identity"});
    if (!valid(identity.binding,/^[a-f0-9]{64}$/) || !identity.account) throw new Fault(503,"unavailable");
    const result = await call({action:"overview",binding:identity.binding});
    if (result.phase !== "overview" || !Array.isArray(result.accounts)) throw new Fault(503,"unavailable");
    return {phase:"overview",binding:identity.binding,account:identity.account,slot:result.addSlot,
      accounts:result.accounts.map(({slot,name,phase,messages})=>({slot,name,phase,messages}))};
  }
  if (!valid(binding,/^[a-f0-9]{64}$/) || !valid(slot,/^[a-z][a-z0-9_-]{0,39}$/)) bad();
  if (action === "begin") {
    if (!valid(input.token,/^\d{1,32}:[A-Za-z0-9_-]{1,256}$/)) bad();
    const c = await call({action,binding,slot,token:input.token});
    if (c.state !== "candidate" || c.slot !== slot || !c.canPrepareSales || c.termsVersion !== termsVersion ||
        !c.id || !c.accountId || !Number.isSafeInteger(c.limit) || c.limit < 1) throw new Fault(409,"shop_changed");
    return {phase:"candidate",slot,id:c.id,accountId:c.accountId,name:c.accountName,termsVersion,
      terms:input.language === "vi" ? terms : english,providerPlan:!!(c.allowPlan || c.providerPlan),limit:c.limit};
  }
  if (action !== "activate" || !valid(input.id,/^[\w-]{1,128}$/) || !valid(input.accountId,/^[0-9]{1,32}$/) ||
      input.consent !== true || input.termsVersion !== termsVersion || typeof input.providerPlan !== "boolean") bad();
  const result = await call({action,binding,slot,id:input.id,accountId:input.accountId,termsVersion,consent:true,
    automation:true,whenPriced:true,...(input.providerPlan ? {providerPlan:true,acceptLimit:true} : {})});
  if (result.slot !== slot || !["active","repair","managed"].includes(result.phase)) throw new Fault(409,"shop_changed");
  return {slot,phase:result.phase,name:result.name};
}
