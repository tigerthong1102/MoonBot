import {memoryActions} from "./opc-memory.mjs";
import {Fault} from "./ledger.mjs";
import {isCompanyDraft,readyFor,workKinds} from "./opc-roles.js";

export function nativeCompany(company,owner,body) {
  const {action}=body;
  if (memoryActions.has(action) || action==="registrationRead" || action==="registrationSave") return company(owner,body);
  if (!["list","read","visit","create","rename","draft","accept","reject","kenOutcome","competitorArea","competitorAdd","competitorNote","competitorRemove","pause","resume"].includes(action))
    throw new Fault(400,"opc_invalid");
  const result=company(owner,body,{freshDraft:true});
  if (action==="list") return result;
  const view=nativeRecord(result);
  if (!view.revoked) {
    if (result.renameAvailable) view.renameAvailable=true;
    if (result.registrationAvailable) view.registrationAvailable=true;
    if (result.marketArea) view.marketArea=result.marketArea;
    view.competitors=result.competitors??[];
    view.competitorIdeas=result.competitorIdeas??[];
  }
  if (!view.revoked && result.pastOutcomes) {
    const {modelCalls,providerCostMicros}=result.pastOutcomes;
    view.earlierUsage={modelCalls,providerCostMicros};
  }
  return view;
}

function nativeRecord(result) {
  const {id,revision,profile,tasks,paused,stale=false}=result;
  const {name,locale,goal,priority,deadline,blocker,source,updatedAt,revoked=false}=profile;
  const available=paused || revoked || stale ? [] :
    workKinds.filter(kind=>readyFor(kind,profile) && !tasks.some(task=>task.kind===kind));
  const business = revoked ? {} : {template:profile.template, businessLabel:profile.businessLabel};
  return {...business,hasRemaining:Boolean(result.remaining?.length),id,revision,name,locale,goal,priority,deadline,blocker,source,updatedAt,paused,stale,revoked,available,
    tasks:tasks.filter(isCompanyDraft).map(({id,kind,output,status,modelCalls,providerCostMicros,ken,model,incomplete,after,question,contextFrom,outcome,outcomeFrom})=>
      ({id,kind,output,status,modelCalls,providerCostMicros,...(ken?{ken,model,incomplete,after,question,contextFrom,outcome,outcomeFrom}:{})}))};
}
