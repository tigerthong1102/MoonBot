import { unitLabel } from "./zalo-language.js";
import { shiftBalances } from "./zalo-balances.js";
import { stockRows } from "./zalo-inventory.mjs";
import { Fault } from "./fault.mjs";
import { terms, english, termsVersion } from "./zalo-authorization.js";

const valid = (value, pattern) => typeof value === "string" && pattern.test(value);
const bad = () => { throw new Fault(400,"invalid_request"); };

export async function mobileZaloConnection(input, call, counter) {
  const {action, binding, slot} = input;
  if (action === "attention") {
    const current=binding===undefined?(await call({action:"identity"})).binding:binding;
    if(!valid(current,/^[a-f0-9]{64}$/))bad();
    const {connected,count,kind,id,thread,topic}=await call({action,binding:current});
    const base={phase:"attention",binding:current,connected:!!connected};
    if(!connected || !natural(count) || !count)return base;
    if(!valid(id,/^(DH[0-9]{3,12}|YC-[a-z0-9-]{1,64})$/i)||!valid(thread,/^[a-zA-Z0-9_-]{1,128}$/)||
      !["question","order","payment","refund"].includes(kind))bad();
    return {...base,attention:{count,kind,id,thread,topic:["parking","booking","price","support","payment","sendLimit","answerReview"].includes(topic)?topic:undefined}};
  }
  if (action === "list") {
    const identity = await call({action:"identity"});
    if (!valid(identity.binding,/^[a-f0-9]{64}$/) || !identity.account) throw new Fault(503,"unavailable");
    const result = await call({action:"overview",binding:identity.binding});
    // A missing link is used to reconcile a lost disconnect response. An incomplete row is not proof of removal.
    if (result.phase !== "overview" || !Array.isArray(result.accounts) ||
        result.accounts.some(a=>!valid(a?.slot,/^[a-z][a-z0-9_-]{0,39}$/) ||
          (a.phase!=="off" && !valid(a.thread,/^[a-zA-Z0-9_-]{1,128}$/)))) throw new Fault(503,"unavailable");
    return {phase:"overview",binding:identity.binding,account:identity.account,slot:result.addSlot,
      totals:summary(result.totals),
      accounts:result.accounts.map(({slot,name,phase,messages,thread,open,review,summary:book})=>({
        slot,name,phase,messages,thread,open,review,totals:summary(book)
      }))};
  }
  if (!valid(binding,/^[a-f0-9]{64}$/)) bad();
  if(["oaList","oaConnect","oaRefresh","oaDisconnect"].includes(action)){
    const {oaId,accessToken,version,consent}=input;
    const result=await call({action,binding,oaId,version,consent,...(action==="oaConnect"?{accessToken}:{})});
    if(result.phase!=="oa"||!Array.isArray(result.profiles))throw new Fault(503,"unavailable");
    return {phase:"oa",profiles:result.profiles.map(({oaId,name,checked,version})=>({oaId,name,checked,version}))};
  }
  if (!valid(slot,/^[a-z][a-z0-9_-]{0,39}$/)) bad();
  if (["desk","step","recordReceipt","refund","ticketReply","addProduct","printSlip","printMode","answers","pause","reconnect","disconnect"].includes(action)) return desk(input,call,counter);
  if (action === "begin") {
    if (!valid(input.token,/^\d{1,32}:[A-Za-z0-9_-]{1,256}$/)) bad();
    const c = await call({action,binding,slot,token:input.token});
    if(c.phase==="active" && c.thread && c.bot===input.token.split(":",1)[0])return {phase:"active",slot:c.slot,thread:c.thread,name:c.name};
    if(c.state==="webhook-managed")return {phase:"managed",slot};
    if (c.state !== "candidate" || c.slot !== slot || !c.canPrepareSales || c.termsVersion !== termsVersion ||
        !c.id || !c.accountId || !Number.isSafeInteger(c.limit) || c.limit < 1) throw new Fault(409,"shop_changed");
    const adjustable=!c.providerPlan && Number.isSafeInteger(c.maxLimit) && c.maxLimit>=c.limit;
    return {phase:"candidate",slot,id:c.id,accountId:c.accountId,name:c.accountName,termsVersion,
      ...(adjustable?{maxLimit:c.maxLimit,allowPlan:c.allowPlan===true}:{}),
      terms:input.language === "vi" ? terms : english,providerPlan:!!(c.allowPlan || c.providerPlan),limit:c.limit};
  }
  if (action !== "activate" || !valid(input.id,/^[\w-]{1,128}$/) || !valid(input.accountId,/^[0-9]{1,32}$/) ||
      input.consent !== true || input.termsVersion !== termsVersion || typeof input.providerPlan !== "boolean") bad();
  const {dailyLimit}=input;
  if(dailyLimit!==undefined && (input.providerPlan || !natural(dailyLimit) || !dailyLimit || input.acceptLimit!==true))bad();
  const budget=input.providerPlan?{providerPlan:true,acceptLimit:true}:
    dailyLimit===undefined?{}:{dailyLimit,acceptLimit:true};
  const result = await call({action,binding,slot,id:input.id,accountId:input.accountId,termsVersion,consent:true,
    automation:true,whenPriced:true,...budget});
  if (result.slot !== slot || !["active","repair","managed"].includes(result.phase)) throw new Fault(409,"shop_changed");
  return {slot,phase:result.phase,name:result.name,thread:result.thread};
}

function summary(book) {
  if (!book) return;
  const {finished,gross,net,verified,unsettled}=book;
  return {finished,gross,received:verified,net,unsettled};
}

const natural=n=>Number.isSafeInteger(n) && n>=0;

const printable=o=>o && !o.sample && !o.hold && !o.paymentReview &&
  ["kitchen","shipping","done"].includes(o.phase) && (!o.printState || ["skipped","missed"].includes(o.printState));

async function printChange(input,call,counter,target) {
  const {action,id,orderAt,orderRevision,authority,revision,mode}=input;
  if(!counter || (action==="printSlip" ? !valid(id,/^DH[0-9]{3,12}$/)||!natural(orderAt)||!natural(orderRevision)
    : !["off","manual","auto"].includes(mode)))bad();
  const current=await call({action:"sync",...target,changePage:true});
  const stale=()=>{throw new Fault(409,"shop_changed");};
  if(current.thread!==target.thread || current.slot!==target.slot || current.phase!=="active" ||
     current.canManage===false || !current.shop?.automatic || !current.printer?.enabled ||
     current.authority!==authority || current.revision!==revision)stale();
  if(action==="printSlip"){
    const order=current.orders?.find(o=>o.id===id);
    if(current.printer.showInZalo===false || !printable(order) || order.at!==orderAt || order.revision!==orderRevision)stale();
  }
  const identity=await call({action:"identity"});
  if(!identity.account || identity.binding!==target.binding)stale();
  const business=await counter({version:1,action:"identity"});
  if(!valid(business.binding,/^[a-f0-9]{64}$/) || identity.account!==business.account)stale();
  const change=action==="printSlip"?{action:"posPrint",order:id}:{action:"posMode",automatic:mode==="auto",showInZalo:mode!=="off"};
  await counter({version:1,binding:business.binding,slot:target.slot,thread:target.thread,authority,revision,consent:true,...change});
}

async function desk(input,call,counter) {
  const {binding,slot,thread,revision,authority,action,id,ticketPage=0}=input;
  if(!valid(thread,/^[a-zA-Z0-9_-]{1,128}$/) || !natural(ticketPage) || ticketPage>100000 ||
    (revision!==undefined && !natural(revision)))bad();
  const target={binding,slot,thread,ticketPage};
  if(action==="desk" && input.focusTicket!==undefined){
    if(!valid(input.focusTicket,/^YC-[a-z0-9-]{1,64}$/i))bad();
    if(!input.focusTicket.startsWith("YC-held-"))target.focusTicket=input.focusTicket;
  }
  if(input.draftIds!==undefined){
    if(!Array.isArray(input.draftIds) || input.draftIds.length>128 ||
        input.draftIds.some(id=>!valid(id,/^YC-[a-z0-9-]{1,64}$/i)))bad();
    target.draftIds=input.draftIds;
  }
  let command;
  if(action==="desk")command={...target,action:"sync",revision,changePage:input.changePage===true};
  else {
    if(!natural(revision)||!natural(authority)||input.consent!==true)bad();
    if(["pause","reconnect","disconnect"].includes(action)){
      if(input.localOnly!==undefined)bad();
      const current=await call({...target,action:"sync",changePage:true});
      const allowed=action==="pause"?["active"]:action==="reconnect"?["paused","repair"]:["active","paused","repair","disconnecting"];
      if(current.canManage!==true || current.slot!==slot || current.thread!==thread ||
         current.revision!==revision || current.authority!==authority || !allowed.includes(current.phase))
        throw new Fault(409,"shop_changed");
      command={action,binding,slot,thread,authority,revision,consent:true};
    }else if(action==="printSlip" || action==="printMode"){
      await printChange(input,call,counter,target);
      command={...target,action:"sync",changePage:true};
    }else if(action==="answers"){
      if(typeof input.text!=="string"||input.text.length>6000||typeof input.automatic!=="boolean")bad();
      command={...target,action,authority,revision,consent:true,text:input.text,automatic:input.automatic};
    }else if(action==="addProduct"){
      const {name,price,limit,unit}=input.product??{};
      if(typeof name!=="string"||!name.trim()||!natural(price)||!price||!Number.isFinite(limit)||limit<=0||
         (unit!==undefined&&typeof unit!=="string")||typeof input.firstCatalog!=="boolean")bad();
      command={...target,action,authority,revision,consent:true,firstCatalog:input.firstCatalog,
        product:{name:name.trim(),price,limit,...(unit?{unit:unit.trim()}:{})}};
    }else if(action==="recordReceipt" || action==="refund"){
      const {amount,orderAt,orderRevision}=input;
      if(!valid(id,/^DH[0-9]{3,12}$/)||!natural(orderAt)||!natural(orderRevision)||!natural(amount)||!amount)bad();
      command={...target,id,orderAt,orderRevision,authority,revision,amount,consent:true,
        ...(action==="refund"?{action}:{action:"payment",completedOnly:true})};
    }else if(action==="step"){
      const {step,orderAt,orderRevision}=input;
      if(!valid(id,/^DH[0-9]{3,12}$/)||!["ready","dispatch","delivered","cancel","resume"].includes(step)||
        (step==="resume" && input.retryDelivery!==true)||
        (input.writeOff===true && (step!=="cancel" || input.restocked===true))||
        (step==="cancel" && input.stopped!==true)||
        !natural(orderAt)||!natural(orderRevision))bad();
      command={...target,action,id,step,orderAt,orderRevision,authority,revision,
        ...(step==="resume"?{consent:true,retryDelivery:true}:{}),...(input.writeOff===true?{writeOff:true}:{}),
        ...(step==="cancel"?{stopped:true,consent:true,restocked:input.restocked===true}:{}),...(step==="delivered" && input.skipQr===true ? {skipQr:true} : {})};
    }else{
      const {text,ticketVersion}=input;
      if(!valid(id,/^YC-[a-z0-9-]{1,64}$/i)||!natural(ticketVersion)||typeof text!=="string"||
          !text.trim()||text.length>1500)bad();
      command={...target,action,id,text:text.trim(),authority,revision,ticketVersion,consent:true};
    }
  }
  const r=await call(command);
  if(action==="answers" && r.phase==="invalid_answers")return {phase:"invalid_answers"};
  if(action==="disconnect"){
    if(r.phase!=="off" || r.slot!==slot || r.localOnly)throw new Fault(409,"shop_changed");
    return {phase:"disconnected",slot,thread};
  }
  if(action==="desk" && r.unchanged && revision!==undefined)return {phase:"unchanged"};
  if(r.slot!==slot || r.thread!==thread || !["active","paused","repair","disconnecting"].includes(r.phase) || !natural(r.revision) ||
     !natural(r.authority)||!Array.isArray(r.orders)||!Array.isArray(r.shop?.products))throw new Fault(409,"shop_changed");
  const products=new Map(r.shop.products.map(p=>[p.name,p.price]));
  const rows=r.inventory?.enabled?r.inventory.rows:stockRows({book:r});
  const stock=rows.map(({name,unit,available,held,low})=>({name,unit,available,held,low,price:products.get(name)}));
  const showQr=o=>{
    const due=o.total-(o.paid??0)-(o.settled??0);
    return !!r.payment&&!o.skipQr&&!o.hold&&!o.contactExpired&&due>0&&due<500000000;
  };
  const printBlock=!r.printer?.enabled?undefined:r.canManage===false?"permission":
    r.phase!=="active"?"inactive":!r.shop.automatic?"automation":undefined;
  const printing=r.printer?.enabled && !printBlock
    ? r.printer.showInZalo===false?"off":r.printer.automatic?"auto":"manual" : undefined;
  const driverDelivery=o=>{
    if(!["shipping","cancelled"].includes(o.phase) || o.pickup)return;
    if(r.held?.role==="driver" && r.held.orderId===o.id)return "unknown";
    const status=o.delivery?.driver;
    if(["pending","sending","deferred","unknown","cancelled"].includes(status))return status;
  };
  const orders=r.orders.map(o=>({
    ...(["pending","sending","unknown","cancelled"].includes(o.delivery?.customer)?{customerDelivery:o.delivery.customer}:{}),
    driverDelivery:driverDelivery(o),
    ...(printing && printing!=="off" && printable(o)?{canPrint:true}:{}),
    ...(o.printState?{printState:o.printState}:{}),
    ...(o.contactExpired?{contactExpired:true}:{}),
    ...(o.deliveryFailed?{deliveryFailed:true}:{}),
    ...(o.writtenOff?{writtenOff:true}:{}),
    ...(o.deliveryFailed && r.canManage!==false?{canWriteOff:true}:{}),
    ...(o.canResume===true && o.deliveryFailed && o.deliveryReview && o.driverPaused?{canRetryDelivery:true}:{}),
    offerQr:showQr(o),refunded:!!o.refunded,paymentReview:!!o.paymentReview,
    holdReason:o.hold||undefined,proposedAddress:o.proposedAddress,
    ...(!o.contactExpired && valid(o.customerRef,/^DH[0-9]{3,12}$/)?{customerRef:o.customerRef}:{}),
    id:o.id,phase:o.phase,customer:o.customer,at:o.at,revision:o.revision,hold:!!o.hold,
    pickup:!!o.pickup,dispatched:!!o.dispatched,address:o.address,instruction:o.instruction,fee:o.fee,
    total:o.total,paid:(o.paid??0)+(o.settled??0),
    items:o.items.map(({name,count,unit,price})=>({name,count,unit,price}))
  }));
  const canSend=!r.held && !!(r.providerPlan || r.used<r.limit);
  const tickets=(r.tickets??[]).map(({id,version,state,messages,delivery,suggestions,check})=>{
    const editable=r.phase==="active" && state!=="closed" && !["pending","sending","unknown","deferred"].includes(delivery);
    return {id,version,state,delivery,
    ...(typeof check?.vi==="string" && typeof check.en==="string"?{check:{vi:check.vi,en:check.en}}:{}),
    ...(Array.isArray(suggestions)?{suggestions:suggestions.slice(0,3)}:{}),
    canReply:editable && canSend,
    ...(editable && !canSend?{draftOnly:true}:{}),
    messages:messages.map(({from,text,at})=>({from,text,at}))};
  });
  const messages=(r.messages??[]).map(({order,to,text})=>({order,to,text}));
  const units=new Set(stock.map(row=>row.unit));
  for(const order of orders)for(const item of order.items)units.add(item.unit);
  const en=(_,label)=>label;
  const unitNames=Object.fromEntries([...units].filter(u=>u && typeof u==="string" && unitLabel(u,1,en)!==u)
    .map(u=>[u,[unitLabel(u,1,en),unitLabel(u,2,en)]]));
  const {completed,gross,received,due,cod,advances,refund}=shiftBalances(r.orders);
  return {phase:"desk",slot,name:r.name,desk:{slot,thread,unitNames,printing,printBlock,revision:r.revision,authority:r.authority,
    phase:r.phase,canManage:r.canManage===true,
    ...(!r.providerPlan && r.used>=r.limit?{sendLimitReached:true}:{}),
    ...(r.held?{sendingPaused:true}:{}),
    ...(r.held?.orderId==="answers"?{answerReview:true}:{}),
    ...(r.draftVersions?{draftVersions:r.draftVersions}:{}),
    ...(r.answers?{answers:r.answers}:{}),
    active:r.phase==="active",automatic:!!r.shop.automatic,pricing:!!r.shop.automatic||r.authorization?.mode==="ready",orders,tickets,messages,stock,ticketPage:r.ticketPage??0,ticketPages:r.ticketPages??1,
    totals:{finished:completed,gross,received,unsettled:due,cod,advances,refund}}};
}
