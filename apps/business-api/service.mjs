import {createHash,randomUUID} from "node:crypto";
import {seal,open} from "../ai-pilot/ledger-seal.mjs";
import {retailApi,salePlan,destination} from "./retail.mjs";

const providers=["kiotviet","sapo"];
const proof=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const normalize=s=>s.normalize("NFC").trim().toLowerCase();
const invalid=()=>{throw Error("invalid_request");};
const reply=(status,data)=>Response.json(data,{status,headers:{"cache-control":"no-store"}});
const failure=(code="check_connection")=>reply(409,{error:{code}});
const cleanSale=o=>({id:o.id,at:o.at,revision:o.revision,phase:o.phase,pickup:o.pickup,total:o.total,fee:o.fee,
  ...(o.items?.some(i=>!Number.isSafeInteger(i.count)||i.count<1||i.count>5000)?{unsupportedQuantity:true}:{}),
  hasInstruction:!!o.instruction,transfer:o.transfer,printState:o.printState,hold:!!o.hold,paid:o.paid,paymentReview:o.paymentReview,sample:o.sample});
function shopView(s){
  return {slot:s.slot,thread:s.thread,revision:s.revision,authority:s.authority,name:s.name,printer:s.printer,
    automatic:!!s.shop?.automatic,cashier:s.cashier,orders:s.orders.filter(o=>o.transfer || o.printState ||
      ["kitchen","shipping","done"].includes(o.phase)).map(cleanSale)};
}
export function matchedPrices(shop,products){
  const changes=[];
  const next=shop.products.map(({name,unit,limit,onHand,price})=>{
    const matches=products.filter(p=>normalize(p.name)===normalize(name));
    const p=matches[0];
    if(matches.length===1 && p.price>0 && p.price<=1e9 && normalize(unit||"")===normalize(p.unit) && price!==p.price &&
      products.filter(v=>normalize(v.code)===normalize(p.code)).length===1){
      changes.push({name,price,value:p.price});
      price=p.price;
    }
    return {name,unit,limit:onHand??limit,price};
  });
  return {next,changes};
}

export async function businessRequest({command,fetcher,kv,key,authorize},b){
  try{
    const {action,provider,slot,thread}=b;
    const verifiedBridge=b.version===2 && ["posStart","posClaim","posVerify","posReceipt"].includes(action);
    if(!verifiedBridge && (b.version!==1 || action==="posVerify"))return failure();
    const valid=providers.includes(provider);
    const name=id=>"retail/v1/"+id;
    const read=id=>{
      if(!providers.includes(id)||kv.get("retired"))invalid();
      const data=kv.get(name(id));
      return data?JSON.parse(open(key,name(id),data)):null;
    };
    const rpc=(action,fields={})=>command({action,slot,thread,...fields});
    if(action==="list"){
      const r=await command({action:"overview"});
      if(!r.ok)return r;
      const {accounts}=await r.json();
      const sources=accounts.filter(s=>s.phase==="active").map(({slot,thread,name,inboxOnly,printing})=>({slot,thread,name,inboxOnly,printing}));
      const links=providers.flatMap(id=>{
        const link=read(id);
        return link?[{provider:id,store:link.store,id:link.id}]:[];
      });
      return reply(200,{sources,links});
    }
    if(action==="connect" && valid && b.consent===true){
      const saved={provider,store:b.store,key:b.key,secret:b.secret,id:randomUUID()};
      destination(saved);
      if(read(provider))return failure("already_connected");
      const {catalog}=await retailApi(saved,fetcher);
      if(!await authorize() || read(provider))return failure();
      kv.put(name(provider),seal(key,name(provider),JSON.stringify(saved)));
      return reply(200,{id:saved.id,store:saved.store,provider,count:catalog.products.length,branches:catalog.branches});
    }
    if(action==="disconnect" && valid && b.consent===true){
      if(!b.link || read(provider)?.id!==b.link)return failure();
      kv.delete(name(provider));
      return reply(200,{ok:true});
    }
    if(action==="catalog" && valid){
      const link=read(provider);
      if(!link || link.id!==b.link)return failure();
      const {catalog}=await retailApi(link,fetcher);
      if(!await authorize() || read(provider)?.id!==link.id)return failure();
      return reply(200,{...catalog,store:link.store,provider});
    }
    if(!slot || !thread || typeof slot!=="string" || typeof thread!=="string")invalid();
    const heartbeat="counter/live/"+proof([slot,thread]);
    function counterView(shop){
      if(shop.printer?.enabled)shop.printer.online=(kv.get(heartbeat)??0)>=Math.max(shop.printer.at,Date.now()-75000);
      return shopView(shop);
    }
    if(action==="posClaim" || action==="posReceipt" || action==="posVerify"){
      if(!b.proof)invalid();
      const polled=Date.now();
      const r=await rpc(action,{proof:b.proof,job:b.job,result:b.result,verifiedBridge});
      if(action==="posClaim" && r.ok && !kv.get("retired") && (kv.get(heartbeat)??0)<polled-30000)kv.put(heartbeat,polled);
      return r;
    }
    if(action==="posStop" && b.proof)return rpc("posStop",{consent:true,proof:b.proof});
    const raw=await rpc("sync",{changePage:true});
    if(!raw.ok)return raw;
    const s=await raw.json();
    if(s.phase!=="active" || s.thread!==thread || s.canManage===false)return failure();
    if(action==="details")return reply(200,counterView(s));
    const guard={consent:b.consent,revision:b.revision,authority:b.authority};
    if(b.revision!==s.revision || b.authority!==s.authority)return failure("refresh");
    if(["posStart","posStop","posMode","posPrint","checkHandoff","cashierInvite","cashierPair","cashierForget"].includes(action)){
      if(b.consent!==true)invalid();
      const result=await rpc(action,{...guard,proof:b.proof,remember:b.remember,verifiedBridge,copy:b.copy,order:b.order,kind:b.kind,automatic:b.automatic,candidate:b.candidate,...(action==="posMode"?{showInZalo:b.showInZalo}:{})});
      if(!result.ok)return result;
      const next=await result.json();
      if(action==="posStart")kv.delete(heartbeat);
      return reply(200,{...counterView(next),code:next.code});
    }
    if(!valid || !["preview","transfer","prices","applyPrices"].includes(action))invalid();
    const link=read(provider);
    if(!link||link.id!==b.link)return failure("refresh");
    const order=s.orders.find(o=>o.id===b.order);
    if((action==="preview" || action==="transfer") && order?.instruction)return failure("check_notes");
    const {catalog,submit}=await retailApi(link,fetcher);
    if(!await authorize() || read(provider)?.id!==link.id)return failure("refresh");
    if(action==="prices"||action==="applyPrices"){
      const {next,changes}=matchedPrices(s.shop,catalog.products);
      const token=proof([thread,s.revision,link.id,changes]);
      if(action==="prices")return reply(200,{token,changes});
      if(b.token!==token||!changes.length||b.consent!==true)return failure("refresh");
      const saved=await rpc("importCatalog",{products:next,pricesOnly:true,...guard});
      return saved.ok?reply(200,{ok:true}):saved;
    }
    if(!order)invalid();
    const plan=salePlan(provider,catalog,b.branch,order,thread);
    const token=proof([thread,s.revision,order.id,link.id,plan]);
    if(action==="preview")return reply(200,{token,lines:plan.lines,branch:plan.branch,total:plan.total});
    if(b.consent!==true || b.token!==token)return failure("refresh");
    const ref={provider,order:order.id};
    const claim=await rpc("saleClaim",{...ref,...guard,total:order.total,orderRevision:order.revision,orderAt:order.at,
      destination:{store:link.store,branch:b.branch,name:plan.branch}});
    if(!claim.ok){
      // A stale claim was refused before submission. Once accepted, an
      // uncertain outcome must still be checked at the destination.
      if(claim.status===409 && (await claim.clone().json().catch(()=>null))?.error?.code==="shop_changed")
        return failure("refresh");
      return claim;
    }
    const saved=await claim.json();
    if(!saved.id)return failure("check_destination");
    let current=false;
    try{
      // The customer can edit or cancel while the counter is connecting.
      if(saved.total===plan.total && saved.order===order.id && await authorize() && read(provider)?.id===link.id){
        const verified=await rpc("saleVerify",{...ref,id:saved.id,authority:s.authority,total:order.total,orderRevision:order.revision,orderAt:order.at});
        const check=verified.ok && await verified.json();
        if(check.verified===true && Number.isSafeInteger(check.revision)){
          // A cancellation can arrive while the verification response is in flight.
          const status=await rpc("sync",{revision:check.revision});
          const live=status.ok && await status.json();
          const latest=live.orders?.find(o=>o.id===order.id);
          const sameOrder=live.phase==="active" && live.thread===thread && live.authority===s.authority &&
            live.canManage!==false && latest?.transfer?.state==="claimed" && latest.transfer.provider===provider &&
            latest.revision===order.revision && latest.at===order.at && latest.total===order.total &&
            latest.phase==="kitchen" && !latest.hold && !latest.paymentReview && !latest.paid && !latest.settled;
          current=(live.unchanged===true || sameOrder) && read(provider)?.id===link.id;
        }
      }
    }
    catch{ /* A revoked link must never reach the provider. */ }
    const result=current?await submit(plan):{result:"skipped"};
    const receipt=await rpc("saleReceipt",{...ref,id:saved.id,...result});
    if(!receipt.ok)return failure("check_destination");
    const ack=await receipt.json();
    if(ack.recorded!==true || result.result==="skipped")return failure("check_destination");
    if(ack.result==="unknown")return reply(200,{result:"unknown"});
    if(ack.result==="changed")return reply(200,{result:"changed",remote:result.remote});
    return reply(200,result);
  }catch(e){
    return failure(["check_item","check_order","check_notes"].includes(e.message)?e.message:"check_connection");
  }
}
