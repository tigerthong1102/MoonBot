import {afterEach,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import {admitCustomer} from "../../apps/ai-pilot/zalo-shop-consent.mjs";
import {cashier,cashierView,operatorEvent} from "../../apps/business-api/operator.mjs";
import {station,prepareReceipt,needsReview,handoffView,manualPrint,reconcileHandoff,orderTransfer,printerStatus} from "../../apps/business-api/print-jobs.mjs";
import {businessRequest} from "../../apps/business-api/service.mjs";
import {retailApi} from "../../apps/business-api/retail.mjs";

const proof="a".repeat(64);
const claim={action:"posClaim",proof};
const order={id:"DH001",items:[{name:"Cháo",price:20000,count:1}],total:20000,fee:0,pickup:true,phase:"kitchen"};
function start(){
  const data={name:"Quầy\nMột",book:{orders:[],notes:[]}};
  station(data,{action:"posStart",consent:true,proof},1);
  return data;
}
function enqueue(data,t,fields={}){
  const item={...order,...fields};
  prepareReceipt(data,item,t,t,t);
  data.book.orders.push(item);
  return item;
}

afterEach(()=>vi.useRealTimers());
it("keeps already queued automatic and manual slips when changing future orders to manual",()=>{
  const data=start(),first=enqueue(data,2),second=enqueue(data,3,{id:"DH002"});
  const manual={...order,id:"DH003"};
  data.book.orders.push(manual);
  expect(manualPrint(data,manual.id,4)).toBe(true);
  const {job}=station(data,claim,5);
  const mode={action:"posMode",consent:true,automatic:false,showInZalo:false};
  expect(station(data,mode,6).skipped).toEqual([]);
  expect(handoffView(second).printState).toBe("queued");
  const later=enqueue(data,7,{id:"DH004"});
  expect(later.pos).toBeUndefined();
  expect(handoffView(first).printState).toBe("claimed");
  expect(station(data,{action:"posReceipt",job:job.id,result:"submitted",proof},7).changed).toBe(true);
  expect(station(data,claim,8).job.order).toBe(second.id);
  expect(station(data,claim,9).job.order).toBe(manual.id);
  station(data,{...mode,automatic:true,showInZalo:true},9);
  expect(station(data,claim,10).job).toBeUndefined();
  expect(manualPrint(data,second.id,11)).toBe(false);
  expect(manualPrint(data,later.id,11)).toBe(true);
});
it.each([false,true])("does not print an unmarked legacy slip after opt-out, already disabled: %s",disabled=>{
  const data=start(),item=enqueue(data,2);
  delete item.pos.automatic;
  if(disabled)data.printer.automatic=false;
  else expect(station(data,{action:"posMode",consent:true,automatic:false},3).skipped).toEqual([item]);
  expect(station(data,claim,4).job).toBeUndefined();
  expect(handoffView(item).printState).toBe("skipped");
  expect(manualPrint(data,item.id,5)).toBe(true);
  expect(station(data,claim,6).job.order).toBe(item.id);
});
it("skips 1,000 expired slips in one poll, returns only the oldest live order and records every expiry",()=>{
  const data=start();
  for(let i=0;i<1000;i++)enqueue(data,20+i,{id:"DH"+(1000+i)});
  enqueue(data,999999,{id:"DH003"});
  enqueue(data,999998,{id:"DH002"});
  const result=station(data,claim,1000000,"one");
  expect(result.skipped).toHaveLength(1000);
  expect(result.skipped.every(o=>handoffView(o).printState==="missed")).toBe(true);
  expect(result.job.order).toBe("DH002");
  expect(station(data,claim,1000001,"one").job.order).toBe("DH003");
  expect(station(data,claim,1000002,"one").job).toBeUndefined();
});
it("sends approved instructions and a stable distinct counter label, excluding customer and private routing ids",()=>{
  const print=(thread)=>{
    const data=start();
    const item=enqueue(data,5,{instruction:"Không đậu phộng",sender:"sensitive",address:"private"});
    const {job}=station(data,claim,7,thread);
    expect(job.instruction).toBe(item.instruction);
    expect(job.shop).toMatch(/^Quầy Một · [A-F0-9]{10}$/);
    expect(JSON.stringify(job)).not.toMatch(/sensitive|private|thread-id/);
    station(data,{action:"posReceipt",job:job.id,result:"submitted",proof},8);
    expect(needsReview(data,item,9)).toBe(false);
    item.instruction="Không cay";
    expect(handoffView(item).printState).toBe("changed");
    return job.shop;
  };
  expect(print("thread-id-1")).toBe(print("thread-id-1"));
  expect(print("thread-id-1")).not.toBe(print("thread-id-2"));
});
it("does not lose the original when a queued replacement is cancelled",()=>{
  const data=start(),item=enqueue(data,10);
  const {job}=station(data,claim,11);
  station(data,{action:"posReceipt",job:job.id,result:"submitted",proof},12);
  expect(reconcileHandoff(data,{kind:"print",consent:true,order:item.id},13)).toBe(true);
  expect(manualPrint(data,item.id,14,true)).toBe(true);
  item.phase="cancelled";
  expect(needsReview(data,item,15)).toBe(true);
  expect(handoffView(item).printState).toBe("changed");
  expect(station(data,claim,16).job).toBeUndefined();
});
it.each(["grants","overflowStops","overflowStopBefore"])("honors a newer withdrawal in %s before issuing any PIN",source=>{
  const data=start(),endpoint="endpoint";
  const key=createHash("sha256").update(JSON.stringify([endpoint,JSON.stringify(["buyer","chat"])])).digest("hex");
  const {code}=cashier(data,{action:"cashierInvite",consent:true},100);
  const initial=cashierView(data,101);
  expect(initial).toMatchObject({invitation:expect.any(String),until:300100});
  expect(JSON.stringify(initial)).not.toContain(code);
  data[source]=source==="grants"?{[key]:{state:"stopped",eventTime:110}}:source==="overflowStops"?{[key]:110}:110;
  const answer=vi.fn();
  const invite=timestamp=>operatorEvent(data,{senderId:"buyer",conversationId:"chat",text:code,timestamp},120,121,answer,vi.fn(),endpoint);
  expect(invite(105)).toBe(false);
  expect(invite(110)).toBe(false);
  expect(answer).not.toHaveBeenCalled();
  expect(invite(111)).toBe(true);
  expect(cashierView(data,122)).toMatchObject({...initial,challenge:true});
  expect(cashierView(data,300100).invitation).toBeUndefined();
  cashier(data,{action:"cashierInvite",consent:true},300101);
  expect(cashierView(data,300102).invitation).not.toBe(initial.invitation);
});
it("shows a completed order that has never been printed without sending contact details",async()=>{
  const s={slot:"main",thread:"first",phase:"active",orders:[{...order,phase:"done",sender:"private"},{...order,id:"DH002",phase:"cancelled"}]};
  const r=await businessRequest({command:async()=>Response.json(s)},{version:1,slot:s.slot,thread:s.thread,action:"details"});
  const view=await r.json();
  expect(view.orders.map(x=>x.id)).toEqual(["DH001"]);
  expect(JSON.stringify(view)).not.toContain("private");
});
it("bounds paginated retail requests by the shared deadline rather than extending it every page",async()=>{
  vi.useFakeTimers();
  let calls=0;
  const rows=Array.from({length:100},()=>({variants:[]}));
  await expect(retailApi({provider:"sapo",key:"demo",secret:"fixture",store:"test"},async()=>{
    calls++;
    vi.setSystemTime(Date.now()+10000);
    return Response.json({products:rows});
  })).rejects.toThrow("provider_unavailable");
  expect(calls).toBe(5);
});
it("rejects a delayed pairing command even after the buyer opts back in to orders",()=>{
  const data=start(),endpoint="ep";
  const {code}=cashier(data,{action:"cashierInvite",consent:true},100);
  const customer=JSON.stringify(["buyer","chat"]);
  const store={favorites:{forget:vi.fn()},inbox:{forget:vi.fn()},scrubSuggestions:vi.fn(),cancelCustomer:vi.fn(),save:vi.fn(),cancelPending:vi.fn()};
  const e=(text,timestamp)=>({text,timestamp,senderId:"buyer",conversationId:"chat"});
  const stop=e("Stop bot",110);
  const resume=e("Đồng ý cho bot xử lý đơn: 1 cháo",120);
  expect(admitCustomer(store,{data,endpoint},stop,customer,"stop bot",111,false,111)).toBe(false);
  expect(admitCustomer(store,{data,endpoint},resume,customer,"dong y cho bot xu ly don: 1 chao",121,true,121)).toBe("1 cháo");
  const answer=vi.fn();
  expect(operatorEvent(data,e(code,105),130,130,answer,vi.fn(),endpoint)).toBe(false);
  expect(answer).not.toHaveBeenCalled();
  expect(operatorEvent(data,e(code,132),133,134,answer,vi.fn(),endpoint)).toBe(true);
  expect(answer).toHaveBeenCalledOnce();
});

it("prevents downgrading a verified station or acknowledging a paper that was never verified",()=>{
  const data={book:{orders:[]}};
  station(data,{action:"posStart",proof,verifiedBridge:true,consent:true,remember:true},100);
  const o=enqueue(data,200);
  expect(station(data,claim,300)).toBeUndefined();
  expect(data.printer.until).toBe(120100);
  const {job}=station(data,{...claim,verifiedBridge:true},400);
  expect(data.printer.until).toBe(400+30*86400000);
  const ack={action:"posReceipt",job:job.id,proof,result:"submitted"};
  expect(station(data,ack,500)).toBeUndefined();
  expect(o.pos.state).toBe("claimed");
  expect(station(data,{action:"posVerify",job:job.id,proof},600).verified).toBe(job.id);
  expect(station(data,ack,700).changed).toBe(true);
  expect(o.pos.state).toBe("submitted");
});

it.each([{hold:"review"},{paymentReview:true},{paid:10000},{settled:20000}])(
  "retains a counter review for a change during spooling: %j",change=>{
    const data=start(),o=enqueue(data,2);
    const {job}=station(data,{...claim,verifiedBridge:true},3);
    expect(station(data,{action:"posVerify",proof,job:job.id},4).verified).toBe(job.id);
    Object.assign(o,change);
    station(data,{action:"posReceipt",proof,job:job.id,result:"submitted"},5);
    expect(printerStatus(data,6)).toMatchObject({last:{state:"changed"},uncertain:[o.id]});
    delete o.hold;delete o.paymentReview;
    expect(handoffView(o).printState).toBe("changed");
    expect(needsReview(data,o,7)).toBe(true);
    expect(manualPrint(data,o.id,8)).toBe(false);
    expect(reconcileHandoff(data,{order:o.id,kind:"print",consent:true},9)).toBe(true);
    expect(needsReview(data,o,10)).toBe(false);
  });
it("distinguishes a normal later payment from an outstanding request to stop a printed order",()=>{
  const data=start(),o=enqueue(data,2);
  const {job}=station(data,claim,3);
  station(data,{action:"posReceipt",proof,job:job.id,result:"submitted"},4);
  o.phase="done";o.settled=o.total;
  expect(needsReview(data,o,5)).toBe(false);
  o.hold="check";
  expect(handoffView(o).printState).toBe("changed");
});
it.each([{hold:"review"},{paymentReview:true},{phase:"cancelled"},{instruction:"Không hành"}])(
  "keeps the remote receipt and reports changes during a retail POST: %j",async change=>{
    const o={...order,at:10,revision:1};
    const shop={slot:"main",thread:"one",authority:3,revision:5,phase:"active",orders:[o]};
    const data={book:{orders:[o]}},kv=new Map();
    kv.put=kv.set;
    let posts=0;
    const ctx={kv,key:Buffer.alloc(32,1),authorize:()=>true,command:async b=>{
      if(b.action==="sync")return Response.json(b.revision===shop.revision?{unchanged:true}:{...shop,orders:[handoffView(o)]});
      const result=orderTransfer(data,b,11)??{};
      return Response.json(b.action==="saleVerify"?{...result,revision:shop.revision}:result);
    },fetcher:async(_url,init)=>{
      if(init.method==="GET")return Response.json({products:[{title:"Cháo",variants:[{id:1,sku:"C",price:20000}]}]});
      posts++;
      Object.assign(o,change);
      const {note}=JSON.parse(init.body).order;
      expect(note).toBe(o.id+" "+createHash("sha256").update(shop.thread).digest("hex").slice(0,10).toUpperCase());
      return Response.json({order:{id:22,note,total_price:o.total,financial_status:"pending"}});
    }};
    const ask=(action,fields)=>businessRequest(ctx,{action,version:1,provider:"sapo",consent:true,...fields});
    const {id:link}=await (await ask("connect",{store:"shop",key:"demo",secret:"fixture"})).json();
    const ref={slot:shop.slot,thread:shop.thread,revision:shop.revision,authority:shop.authority,order:o.id,link};
    const {token}=await (await ask("preview",ref)).json();
    expect(await (await ask("transfer",{...ref,token})).json()).toEqual({result:"changed",remote:"22"});
    delete o.hold;delete o.paymentReview;
    expect(handoffView(o).transfer).toMatchObject({state:"changed",remote:"22"});
    expect(needsReview(data,o,12)).toBe(true);
    expect((await ask("transfer",{...ref,token})).ok).toBe(false);
    expect(posts).toBe(1);
    expect(reconcileHandoff(data,{order:o.id,kind:"transfer",consent:true},13)).toBe(true);
    expect(handoffView(o).transfer).toMatchObject({state:"checked",remote:"22"});
  });
