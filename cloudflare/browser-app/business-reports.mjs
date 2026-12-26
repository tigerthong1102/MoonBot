import {eligibleBusinessAccount, reportFields, reportSources, reportSchedule} from "../../shared/business-offer.ts";
import {normalizeCronSchedule} from "../../shared/routine-schedule.ts";
import {json} from "./auth.mjs";
import {digest} from "./notes.mjs";

const invalid=()=>json({code:"business_offer_invalid"},400);
const accessFor=app=>app==="googlecalendar"?"read-calendar":"read-"+app;

// A browser draft never dispatches a tool or arms a background job. Only
// connectorRoute can supply a fresh inventory bound to the signed-in account.
export function reportStore({owner,get,sql,commit}) {
  return async ({botId,services,input})=>{
    if(typeof botId!=="string" || !botId || botId.length>128 || !get(botId))return invalid();
    const possible=[];
    for(const [app,source,templates] of reportSources){
      const account=eligibleBusinessAccount(services[app],app);
      if(!account)continue;
      for(const template of templates){
        const key="business-offer:"+await digest(JSON.stringify([owner,botId,app,account,template]));
        possible.push({app,account,offer:{key,source,template}});
      }
    }
    // Re-read bot, grants and drafts after the final await. No yield between
    // authorization, duplicate check and insert in this owner's Durable Object.
    const bot=get(botId);
    if(!bot||bot.archivedAt||bot.composio===false||bot.connectorTools)return invalid();
    const eligible=possible.filter(({app,account})=>eligibleBusinessAccount(services[app],app,bot.connectorScopes)===account);
    const saved=sql("SELECT data FROM routines WHERE json_extract(data,'$.botId')=?",botId).map(row=>JSON.parse(row.data));
    if(input===undefined){
      const offers=eligible.filter(({app,offer})=>!saved.some(r=>r.access===accessFor(app)&&r.businessReport?.template===offer.template));
      return json({offers:offers.map(item=>item.offer)});
    }
    const report=input.businessReport;
    if(input.enabled!==false||input.fromBusinessOffer!==true||input.botId!==botId||
       Object.keys(input).some(k=>!reportFields.has(k))||!report||Object.keys(report).length!==2||
       ![1,7,30].includes(report.days)||typeof input.name!=="string"||typeof input.prompt!=="string"||
       !reportSchedule(input.schedule?.expression))return invalid();
    const match=eligible.find(({offer})=>offer.key===input.businessOfferKey&&offer.template===report.template);
    if(!match||input.access!==accessFor(match.app))return invalid();
    const name=input.name.trim(),prompt=input.prompt.trim(),thread=input.resultsThreadId;
    if(!name||name.length>150||!prompt||prompt.length>20000||
       (thread!==null&&(!thread||!bot.tasks.some(t=>t.threadId===thread&&!t.routineRunId&&!t.closedBy&&t.closedAt==null&&t.archivedAt==null))))return invalid();
    let schedule;
    try{schedule=normalizeCronSchedule(input.schedule);}catch{return invalid();}
    if(saved.some(r=>r.access===input.access&&r.businessReport?.template===report.template&&r.businessReport.days===report.days&&
       (r.resultsThreadId??null)===thread&&r.schedule?.expression===schedule.expression&&r.schedule.timeZone===schedule.timeZone))
      return json({code:"business_offer_exists"},409);
    const routine={id:crypto.randomUUID(),name,prompt,botId,access:input.access,schedule,enabled:false,
      businessReport:{template:report.template,days:report.days,...(thread===null?{newThread:true}:{})},
      ...(thread!==null?{resultsThreadId:thread}:{}),createdAt:Date.now()};
    commit(()=>sql("INSERT INTO routines VALUES(?,?)",routine.id,JSON.stringify(routine)));
    return json({routine},201);
  };
}
