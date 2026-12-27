import { layouts } from "./zalo-layouts.mjs";
import { createChannel } from "./zalo-shop.mjs";
import { Fault } from "./fault.mjs";
import { businessBooks, emptyTotals, financeText } from "./zalo-finance.mjs";
import { businessPeriod } from "../../shared/zalo-command.mjs";

const deny=()=>{throw new Fault(404,"not_found");};
export function createShop(options) {
  const {settings,ledger}=options;
  if (!settings.zaloShop || !settings.mobileAccountChat || (settings.commercialOnly && !settings.zaloLive)) return;
  const {shops,selfServiceLimit}=settings.zaloShop;
  const {db}=ledger;
  const channels=new Map(),bots=new Set(),books=businessBooks(options);
  for (const config of shops) {
    const slot=config.slot ?? "main";
    if (typeof slot!=="string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(slot) || (config.botId && bots.has(config.botId)))
      throw Error("Invalid shop binding");
    if (config.botId) bots.add(config.botId);
    if (!channels.has(slot)) channels.set(slot,createChannel({...options,slot,books,http:options.httpForSlot?.(slot)??options.http}));
  }
  if (selfServiceLimit!==undefined) {
    if (channels.has("self") || !Number.isSafeInteger(selfServiceLimit) || selfServiceLimit<1 || selfServiceLimit>10000)
      throw Error("Invalid Zalo self-service configuration");
    channels.set("self",createChannel({...options,slot:"self",books,selfServiceLimit}));
  }
  const layout=layouts(options,channels);
  const available=owner=>[...channels.entries()].filter(([,channel])=>channel.enabled(owner));
  const enabled=owner=>available(owner).length>0;
  const picker=settings.zaloShop.accountPicker;
  const linked=owner=>db.prepare("SELECT slot,thread FROM zalo_shops WHERE owner=?").all(owner);
  const vacant=(owner,rows)=>available(owner).find(([slot])=>!rows.some(a=>a.slot===slot))?.[0];
  async function attention(owner,session,b,authorize,rows){
    const items=[];
    for(const row of rows){
      const channel=channels.get(row.slot);
      if(channel?.enabled(owner))items.push(await channel.execute(owner,session,b,authorize));
    }
    const count=items.reduce((n,item)=>n+(item.count??0),0);
    const first=["payment","refund","order","question"].map(kind=>items.find(item=>item.kind===kind)).find(Boolean);
    return items.length?{...(first??items[0]),count}:{connected:false};
  }
  function overview(owner) {
    const {totals,accounts:history}=books.report(owner,"all","summary");
    const rows=picker?linked(owner):[];
    const accounts=available(owner).filter(([slot])=>!picker||rows.some(a=>a.slot===slot)).map(([slot,channel])=>{
      const row=channel.current(owner);
      const config=shops.find(c=>c.owner===owner && (c.slot ?? "main")===slot);
      const base={channel:"Zalo",slot,label:config ? (config.label || slot) : "Của tôi"};
      if (!row) return {...base,phase:"off",assistant:"ken"};
      const {book,assistant,name}=row.data,summary=history.find(a=>a.book===row.data.ledgerId)?.summary ?? emptyTotals();
      const q=db.prepare("SELECT status,count(*) n FROM zalo_shop_outbox WHERE endpoint=? GROUP BY status").all(row.endpoint);
      const queue=Object.fromEntries(q.map(x=>[x.status,x.n]));
      const last=db.prepare("SELECT id,created,answer FROM mobile_turns WHERE owner=? AND thread=? AND state='zalo_shop' ORDER BY created DESC LIMIT 1").get(owner,row.thread);
      const messages=picker?channel.unanswered(row):0;
      return {...base,...(picker?{messages}:{}),phase:row.phase,inboxOnly:!book.shop.automatic,thread:row.thread,bot:row.bot,name,assistant,revision:row.revision,summary,queue,last,
        open:book.orders.filter(o=>!["done","cancelled"].includes(o.phase)).length,review:book.orders.filter(o=>o.hold).length};
    });
    return {phase:"overview",totals,accounts,...(picker?{addSlot:vacant(owner,rows)}:{})};
  }
  function report(owner,b) {
    const r=books.report(owner,b.period,"full",b.book);
    if (r.current) for(const a of r.accounts) {
      const row=channels.get(a.slot)?.current(owner);
      if(!row || row.data.ledgerId!==a.book) continue;
      const known=new Set(a.orders.map(o=>o.id));
      const start=businessPeriod(r.period,options.clock?.()).start;
      const pending=row.data.book.orders.filter(o=>!known.has(o.id) && o.at>=start);
      a.orders.unshift(...pending.map(o=>({id:o.id,time:new Date(o.at).toLocaleString("vi-VN",{timeZone:"Asia/Ho_Chi_Minh"}),items:o.items,phase:o.phase,hold:!!o.hold,total:o.total,fee:o.fee,paid:o.paid})));
    }
    return r;
  }
  function statement(owner,period,book,known) {
    const watermark=books.watermark(owner);
    if (known===watermark) return {unchanged:true};
    const result=books.report(owner,period,"debts",book);
    for (const a of result.accounts) {
      const pending=a.orders.filter(o=>!o.due);
      if(pending.length && channels.get(a.slot)?.current(owner)?.data.ledgerId!==a.book) a.offline=pending;
      a.orders=a.orders.filter(o=>o.due);
    }
    return {...result,watermark};
  }
  function audit(owner,row,b) {
    if (!row || b.thread!==row.thread) deny();
    const before=b.before ?? Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(before)) throw new Fault(400,"invalid_cursor");
    const turns=db.prepare("SELECT id,created,prompt,answer FROM mobile_turns WHERE owner=? AND thread=? AND state='zalo_shop' AND created<? ORDER BY created DESC LIMIT 51")
      .all(owner,row.thread,before);
    const receipts=db.prepare("SELECT orderId,role,status,receipt,created,attempted FROM zalo_shop_outbox WHERE endpoint=? AND created<? ORDER BY created DESC,rowid DESC LIMIT 100")
      .all(row.endpoint,before);
    return {phase:"audit",inboxOnly:!row.data.book.shop.automatic,thread:row.thread,name:row.data.name,slot:row.slot,turns:turns.slice(0,50),receipts,
      ...(turns.length>50?{before:turns[49].created}:{})};
  }
  return {
    enabled,
    answer(owner,period,english=false) {
      if(!enabled(owner)) deny();
      ledger.requireOpen(owner);
      if(period==="invalid") return english?"Choose a valid day, month or year that has already started.":"Ngày chưa hợp lệ. Hãy chọn một ngày, tháng hoặc năm đã bắt đầu.";
      return financeText(books.report(owner,period,"summary"),english);
    },
    capability(owner) {
      const permitted=available(owner);
      if (!permitted.length) return {};
      const ids=permitted.map(([,c])=>c.capability(owner).zaloThread).filter(Boolean);
      return {zaloShop:true,...(ids.length?{zaloThread:ids[0],zaloThreads:ids}:{})};
    },
    async execute(owner,session,b,authorize) {
      authorize();
      ledger.requireOpen(owner);
      const permitted=available(owner);
      if (!permitted.length) deny();
      if(settings.zaloLive && !["report","statement","audit","readLayout","overview","sync","pause","cancelLogin","disconnect"].includes(b.action) &&
          !settings.shopActive(owner)) throw new Fault(403,"shop_inactive");
      if (["readLayout","saveLayout"].includes(b.action)) return layout(owner,b);
      if (b.action==="report") return report(owner,b);
      if (b.action==="statement") return statement(owner,b.period,b.book,b.watermark);
      if (b.action==="collect" || b.action==="reconcileOffline") {
        const next=ledger.tx(()=>{
          authorize();
          if (b.action==="reconcileOffline") books.reconcileOffline(owner,b,slot=>{
            const channel=channels.get(slot);
            if(!channel?.enabled(owner)) deny();
            return channel.current(owner);
          });
          else books.collect(owner,b,(slot,row,o)=>{
            const channel=channels.get(slot);
            if(!channel?.enabled(owner)) deny();
            if(!row) return channel.current(owner);
            channel.paid(row,o,b.amount);
          });
          return statement(owner,b.period,b.filter);
        });
        options.changed(owner);
        return next;
      }
      if (b.action==="overview") return overview(owner);
      const rows=picker?linked(owner):[];
      if (picker && !b.slot && b.action==="attention")return attention(owner,session,b,authorize,rows);
      let slot=b.slot;
      if(!slot && picker){
        if(b.thread){
          slot=rows.find(row=>row.thread===b.thread)?.slot;
          if(!slot)throw new Fault(409,"shop_changed");
        }else if(rows.length<2)slot=rows[0]?.slot??"main";
      }
      if(!slot && permitted.length>1 && b.action==="sync")return overview(owner);
      slot??=permitted.length===1?permitted[0][0]:undefined;
      const channel=channels.get(slot);
      if (!channel?.enabled(owner)) deny();
      if (b.action==="audit") return audit(owner,channel.current(owner),b);
      const result=await channel.execute(owner,session,b,authorize);
      if(picker && result.phase==="active" && !result.unchanged)result.addSlot=vacant(owner,linked(owner));
      return result;
    },
    webhook(req,path,json) {
      const endpoint=/^\/hooks\/zalo-shop\/([\w-]{32})$/.exec(path)?.[1];
      const mapping=endpoint && db.prepare("SELECT slot FROM zalo_shops WHERE endpoint=?").get(endpoint);
      const channel=channels.get(mapping?.slot);
      if (!channel) throw new Fault(403,"forbidden");
      return channel.webhook(req,path,json);
    },
    tick() {for(const c of channels.values()) c.tick();},
    shutdown() {for(const c of channels.values()) c.shutdown();},
  };
}
