import {createHash,randomUUID} from "node:crypto";
import {shopCode} from "../ai-pilot/ledger-digest.mjs";

// An unacknowledged claim must be reconciled at the counter, never sent twice.
const hash=value=>createHash("sha256").update(value).digest("hex");
const valid=value=>typeof value==="string" && /^[a-f0-9]{64}$/.test(value);
const ready=o=>["kitchen","shipping","done"].includes(o.phase) && !o.sample && !o.hold && !o.paymentReview;
const snapshot=o=>hash(JSON.stringify([sale(o),o.phase==="cancelled",...(o.instruction?[o.instruction]:[])]));
const paperVersion=o=>hash(JSON.stringify([snapshot(o),o.paid??0,o.settled??0]));
function status(o,job){
  if(!job)return;
  if(job.state==="queued" && o.phase==="cancelled")return job.copy?"changed":"skipped";
  if(o.pos===job && job.state==="checked" && job.reviewed!==paperVersion(o))return "changed";
  if(job.state==="submitted" && (o.hold || o.paymentReview))return "changed";
  if(["submitted","checked"].includes(job.state) && snapshot(o)!==job.snapshot)return "changed";
  return job.state;
}
const expired=(o,p,now)=>o.pos?.state==="queued" && o.phase!=="cancelled" &&
  (o.pos.station!==p?.id || p.until<=now);
export function needsReview(data,o,now){
  return expired(o,data.printer,now)||[o.pos,o.sale].some(job=>["unknown","claimed","changed"].includes(status(o,job)));
}
export function printerStatus(data,now){
  const p=data.printer;
  if(!p)return;
  const {at,last,until}=p;
  const queue=data.book.orders.filter(o=>o.pos?.station===p.id);
  return {enabled:until>now,remembered:p.remembered===true,automatic:p.automatic!==false,showInZalo:p.showInZalo!==false,at,last,until,waiting:until>now?queue.filter(o=>o.pos.state==="queued" && ready(o)).length:0,
    uncertain:data.book.orders.filter(o=>expired(o,p,now)||["claimed","unknown","changed"].includes(status(o,o.pos))).map(o=>o.id)};
}
export function prepareReceipt(data,o,now,timestamp,receivedAt){
  const p=data.printer;
  if(!p || p.automatic===false || p.until<=now || !ready(o) || o.pos ||
    ![timestamp,receivedAt].every(t=>Number.isSafeInteger(t)&&t>=(p.autoSince??p.at)+1&&t<p.until))return;
  o.pos={id:randomUUID(),station:p.id,queued:now,state:"queued",automatic:true};
}
export function manualPrint(data,id,now,copy=false){
  const p=data.printer,o=data.book.orders.find(o=>o.id===id);
  if(!p || p.until<=now || !o || !ready(o))return false;
  const previous=o.pos;
  if(copy){
    // Only an owner who has just reconciled the same version can replace a slip.
    if(status(o,previous)!=="checked" || previous.reviewed!==paperVersion(o))return false;
  }else if(previous && (previous.copy || !["missed","skipped"].includes(previous.state)))return false;
  o.pos={id:randomUUID(),station:p.id,queued:now,state:"queued",reviewed:paperVersion(o),...(copy?{copy:true}:{})};
  return true;
}
const legacySlip=job=>job.automatic===undefined && !job.reviewed && !job.copy;
export function station(data,cmd,now,thread){
  const p=data.printer;
  if(cmd.action==="posPrint")return {changed:cmd.consent===true && manualPrint(data,cmd.order,now,cmd.copy===true)};
  if(cmd.action==="posMode"){
    if(!p || p.until<=now || cmd.consent!==true || typeof cmd.automatic!=="boolean")return;
    if(cmd.showInZalo!==undefined && (typeof cmd.showInZalo!=="boolean" || (!cmd.showInZalo && cmd.automatic)))return;
    if(cmd.showInZalo!==undefined)p.showInZalo=cmd.showInZalo;
    if(cmd.automatic)p.showInZalo=true;
    const skipped=[];
    if(!cmd.automatic){
      for(const o of data.book.orders){
        if(o.pos?.station===p.id && o.pos.state==="queued" && legacySlip(o.pos)){
          o.pos.state="skipped";
          skipped.push(o);
        }
      }
    }
    p.automatic=cmd.automatic;p.autoSince=now;
    return {changed:true,skipped};
  }
  if(cmd.action==="posStop"){
    if(!p || cmd.consent!==true || (cmd.proof!==undefined && (!valid(cmd.proof)||hash(cmd.proof)!==p.proof)))return;
    const skipped=[];
    for(const o of data.book.orders){
      if(o.pos?.state==="queued"){o.pos.state=o.pos.copy?"changed":"skipped";skipped.push(o);}
    }
    p.until=0;delete p.proof;
    return {changed:true,skipped};
  }
  if(!valid(cmd.proof))return;
  if(cmd.action==="posStart"){
    if(cmd.consent!==true || (p && p.until>now))return;
    const remembered=cmd.remember===true;
    const provisional=cmd.verifiedBridge===true;
    data.printer={id:randomUUID(),at:now,remembered,provisional,verifiedBridge:provisional,until:now+(provisional?120000:remembered?30*86400000:12*3600000),automatic:cmd.automatic!==false,proof:hash(cmd.proof)};
    return {changed:true};
  }
  if(!p || p.proof!==hash(cmd.proof) || p.until<=now)return;
  const orders=data.book.orders;
  if(cmd.action==="posVerify"){
    const item=orders.find(o=>o.pos?.station===p.id && o.pos.id===cmd.job && o.pos.state==="claimed");
    if(!item || !ready(item) || item.pos.verified || item.pos.paper!==paperVersion(item) ||
      now-item.pos.at>=120000 || now-item.pos.queued>900000)return {changed:false,verified:false};
    item.pos.verified=true;
    return {changed:true,verified:item.pos.id};
  }
  if(cmd.action==="posReceipt"){
    const job=orders.find(o=>o.pos?.station===p.id && o.pos.id===cmd.job && o.pos.state==="claimed");
    if(!job || !["submitted","unknown"].includes(cmd.result))return;
    if(cmd.result==="submitted" && job.pos.requiresVerification && !job.pos.verified)return;
    // A verified slip can still become stale while the OS is spooling it.
    const stale=cmd.result==="submitted" && (!ready(job) || (job.pos.paper && job.pos.paper!==paperVersion(job)));
    job.pos.state=stale?"changed":cmd.result;
    p.last={state:job.pos.state,order:job.id,at:now};
    return {changed:true};
  }
  if(cmd.action!=="posClaim" || (p.verifiedBridge && !cmd.verifiedBridge))return;
  // Refresh only while the original authenticated station still polls.
  const renewed=p.provisional || (p.remembered && p.until-now<23*86400000);
  if(renewed){
    p.until=p.remembered?now+30*86400000:p.at+12*3600000;
    delete p.provisional;
  }
  const queued=orders.filter(o=>o.pos?.station===p.id && o.pos.state==="queued" && ready(o));
  const skipped=[];
  let o;
  for(const item of queued){
    if(p.automatic===false && legacySlip(item.pos)){
      item.pos.state="skipped";
      skipped.push(item);
    }else if(now-item.pos.queued>900000 || ((item.pos.copy || item.pos.reviewed) && item.pos.reviewed!==paperVersion(item))){
      item.pos.state=item.pos.copy?"changed":"missed";
      p.last={state:item.pos.state,order:item.id,at:now};
      skipped.push(item);
    }else if(!o || item.pos.queued<o.pos.queued)o=item;
  }
  if(!o)return {changed:!!renewed || skipped.length>0,skipped};
  o.pos.state="claimed";o.pos.at=now;o.pos.snapshot=snapshot(o);o.pos.paper=paperVersion(o);
  if(cmd.verifiedBridge)o.pos.requiresVerification=true;
  p.last={state:"claimed",order:o.id,at:now};
  const label=String(data.name??"").replace(/[\p{Cc}\p{Cf}]/gu," ").trim().slice(0,48);
  const shop=thread?[label,hash(thread).slice(0,10).toUpperCase()].filter(Boolean).join(" · "):label;
  return {changed:true,skipped,job:{...sale(o),id:o.pos.id,...(shop?{shop}:{}),...(o.instruction?{instruction:o.instruction}:{}),
    ...(o.pos.copy?{copy:true}:{}),paid:(o.paid??0)+(o.settled??0)}};
}

function sale(o){
  return {order:o.id,pickup:o.pickup,fee:o.fee,total:o.total,
    items:o.items.map(({name,unit,count,price})=>({name,unit,count,price}))};
}


const retailers=new Set(["kiotviet","sapo"]);
export function orderTransfer(data,cmd,now,hasReceipt){
  const o=data.book.orders.find(order=>order.id===cmd.order);
  if(!o || !retailers.has(cmd.provider))return;
  if(cmd.action==="saleVerify"){
    return {verified:o.sale?.state==="claimed" && o.sale.id===cmd.id && o.sale.provider===cmd.provider &&
      ready(o) && o.phase==="kitchen" && !!o.pickup && !o.fee && !o.paid && !o.settled && !o.instruction &&
      o.revision===cmd.orderRevision && o.at===cmd.orderAt && o.total===cmd.total && snapshot(o)===o.sale.snapshot};
  }
  if(cmd.action==="saleClaim"){
    if(cmd.consent!==true || !ready(o) || o.phase!=="kitchen" || o.sale || !o.pickup || o.fee || o.paid || o.settled || o.instruction ||
      o.revision!==cmd.orderRevision || o.at!==cmd.orderAt || cmd.total!==o.total)return;
    const dst=cmd.destination;
    if(!dst || (cmd.provider==="kiotviet"?(!Number.isSafeInteger(dst.branch) || dst.branch<=0):dst.branch!==undefined) || typeof dst.store!=="string" || !/^[a-z0-9-]{1,63}$/.test(dst.store) ||
      typeof dst.name!=="string" || !dst.name.trim() || dst.name.length>100)return;
    const id=randomUUID();
    o.sale={id,destination:cmd.provider==="sapo"?{store:dst.store}:{store:dst.store,branch:dst.branch,name:dst.name},provider:cmd.provider,state:"claimed",at:now,snapshot:snapshot(o)};
    // Freeze the same reference as salePlan. Earlier claims used just the order ID.
    if(cmd.thread)o.sale.shopCode=shopCode(cmd.thread);
    return {id,...sale(o)};
  }
  if(cmd.action!=="saleReceipt" || o.sale?.state!=="claimed" || o.sale.id!==cmd.id ||
    o.sale.provider!==cmd.provider || !["submitted","unknown","skipped"].includes(cmd.result))return;
  if(cmd.result==="skipped"){
    if(cmd.remote!==undefined)return;
    o.sale.state="skipped";
    return {recorded:true,released:true};
  }
  if(cmd.result==="submitted"){
    if(typeof cmd.remote!=="string" || !/^[1-9]\d{0,18}$/.test(cmd.remote))return;
    if(hasReceipt?.(cmd.provider,o.sale.destination.store,cmd.remote) || data.book.orders.some(other=>other!==o && other.sale?.provider===cmd.provider &&
        other.sale.remote===cmd.remote && other.sale.destination?.store===o.sale.destination.store)){
      o.sale.state="unknown";
      return {recorded:true,result:"unknown"};
    }
    o.sale.remote=cmd.remote;
    if(!ready(o) || o.paid || o.settled || snapshot(o)!==o.sale.snapshot){
      o.sale.state="changed";
      return {recorded:true,result:"changed"};
    }
  }
  o.sale.state=cmd.result;
  return {recorded:true};
}

export function handoffView(order){
  const {pos,sale,sender:_sender,...rest}=order;
  if(pos)rest.printState=status(order,pos);
  if(sale)rest.transfer={destination:sale.destination,provider:sale.provider,state:status(order,sale),remote:sale.remote};
  if(sale?.shopCode && sale.state!=="skipped")rest.transfer.shopCode=sale.shopCode;
  return rest;
}


export function reconcileHandoff(data,cmd,now){
  const order=data.book.orders.find(o=>o.id===cmd.order);
  const pending=cmd.kind==="print"?order?.pos:cmd.kind==="transfer"?order?.sale:null;
  if(!pending || cmd.consent!==true || !((cmd.kind==="print" && expired(order,data.printer,now)) ||
      status(order,pending)==="changed" || (cmd.kind==="print" && pending.state==="submitted") || pending.state==="unknown" ||
      (pending.state==="claimed" && now-pending.at>=120000)))return;
  if(cmd.kind==="print")pending.reviewed=paperVersion(order);
  pending.state="checked";
  pending.at=now;pending.snapshot=snapshot(order);
  return true;
}
