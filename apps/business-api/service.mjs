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
  transfer:o.transfer,printState:o.printState,hold:!!o.hold,paid:o.paid,paymentReview:o.paymentReview,sample:o.sample,items:o.items});
function shopView(s){
  return {slot:s.slot,thread:s.thread,revision:s.revision,authority:s.authority,name:s.name,printer:s.printer,
    automatic:!!s.shop?.automatic,cashier:s.cashier,orders:s.orders.filter(o=>o.transfer || o.printState ||
      ["kitchen","shipping"].includes(o.phase)).map(cleanSale)};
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
    if(b.version!==1)return failure();
    const {action,provider,slot,thread}=b;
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
    // A separate heartbeat avoids rewriting every order just to show that the
    // counter is online. A stale or revoked proof never renews presence.
    const heartbeat="counter/live/"+proof([slot,thread]);
    if(action==="posClaim" || action==="posReceipt"){
      if(!b.proof)invalid();
      const r=await rpc(action,{proof:b.proof,job:b.job,result:b.result});
      if(action==="posClaim" && r.ok && !kv.get("retired") && (kv.get(heartbeat)??0)<Date.now()-30000)kv.put(heartbeat,Date.now());
      return r;
    }
    if(action==="posStop" && b.proof)return rpc("posStop",{consent:true,proof:b.proof});
    const raw=await rpc("sync",{changePage:true});
    if(!raw.ok)return raw;
    const s=await raw.json();
    if(s.phase!=="active" || s.thread!==thread || s.canManage===false)return failure();
    if(action==="details"){
      if(s.printer?.enabled)s.printer.online=(kv.get(heartbeat)??0)>=Math.max(s.printer.at,Date.now()-75000);
      return reply(200,shopView(s));
    }
    const guard={consent:b.consent,revision:b.revision,authority:b.authority};
    if(b.revision!==s.revision || b.authority!==s.authority)return failure("refresh");
    if(["posStart","posStop","posMode","posPrint","checkHandoff","cashierInvite","cashierPair","cashierForget"].includes(action)){
      if(b.consent!==true)invalid();
      const result=await rpc(action,{...guard,proof:b.proof,remember:b.remember,copy:b.copy,order:b.order,kind:b.kind,automatic:b.automatic,candidate:b.candidate});
      if(!result.ok)return result;
      const next=await result.json();
      return reply(200,{...shopView(next),code:next.code});
    }
    if(!valid || !["preview","transfer","prices","applyPrices"].includes(action))invalid();
    const link=read(provider);
    if(!link||link.id!==b.link)return failure("refresh");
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
    const order=s.orders.find(o=>o.id===b.order);
    if(!order)invalid();
    const plan=salePlan(provider,catalog,b.branch,order);
    const token=proof([thread,s.revision,order.id,link.id,plan]);
    if(action==="preview")return reply(200,{token,lines:plan.lines,branch:plan.branch,total:plan.total});
    if(b.consent!==true || b.token!==token)return failure("refresh");
    const ref={provider,order:order.id};
    const claim=await rpc("saleClaim",{...ref,...guard,total:order.total,orderRevision:order.revision,orderAt:order.at,
      destination:{store:link.store,branch:b.branch,name:plan.branch}});
    if(!claim.ok)return claim;
    const saved=await claim.json();
    if(!saved.id || saved.total!==plan.total || saved.order!==order.id || read(provider)?.id!==link.id)return failure("check_destination");
    const result=await submit(plan);
    const receipt=await rpc("saleReceipt",{...ref,id:saved.id,...result});
    if(!receipt.ok)return failure("check_destination");
    return reply(200,result);
  }catch(e){
    return failure(["check_item","check_order"].includes(e.message)?e.message:"check_connection");
  }
}
