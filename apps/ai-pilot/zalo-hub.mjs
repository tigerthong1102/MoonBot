import { digest,shopCode as paperCode } from "./ledger-digest.mjs";
import { layouts } from "./zalo-layouts.mjs";
import { createChannel } from "./zalo-shop.mjs";
import { Fault } from "./fault.mjs";
import { businessBooks, emptyTotals, financeText } from "./zalo-finance.mjs";
import { businessPeriod } from "../../shared/zalo-command.mjs";
import { printerStatus } from "../business-api/print-jobs.mjs";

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
  const picker=settings.zaloShop.accountPicker===true;
  const base=shops[0];
  if(picker && (shops.length!==1 || base.slot!=="main" || base.token || base.botId || base.qrAllowed || selfServiceLimit!==undefined))
    throw Error("Invalid Zalo owner configuration");
  const linked=owner=>db.prepare("SELECT slot,thread,revision,phase FROM zalo_shops WHERE owner=? ORDER BY rowid").all(owner);
  function vacant(rows){
    const used=new Set(rows.map(r=>r.slot));
    if(!used.has("main"))return "main";
    let i=2;
    while(used.has("shop"+i))i++;
    return "shop"+i;
  }
  // Only an owner-scoped binding, retained ledger or the next vacancy can allocate a channel.
  function allocate(slot){
    if(!channels.has(slot)){
      const scoped={...settings,zaloShop:{...settings.zaloShop,shops:[{...base,slot}]}};
      channels.set(slot,createChannel({...options,settings:scoped,slot,books,http:options.httpForSlot(slot)}));
    }
    return channels.get(slot);
  }
  function existing(slot){
    if(!picker||channels.has(slot))return channels.get(slot);
    if(typeof slot==="string"&&db.prepare("SELECT 1 FROM zalo_shops WHERE owner=? AND slot=?").get(base.owner,slot))
      return allocate(slot);
  }
  const layout=layouts(options,channels);
  const available=owner=>[...channels.entries()].filter(([,channel])=>channel.enabled(owner));
  const enabled=owner=>picker?channels.get("main").enabled(owner):available(owner).length>0;
  async function attention(owner,session,b,authorize,rows){
    const items=[];
    for(const row of rows){
      const channel=existing(row.slot);
      if(channel?.enabled(owner))items.push(await channel.execute(owner,session,b,authorize));
    }
    const count=items.reduce((n,item)=>n+(item.count??0),0);
    // A paused bot must not hide a conversation the owner can answer now.
    const active=new Set(rows.filter(row=>row.phase==="active").map(row=>row.thread));
    const first=items.find(item=>item.kind==="payment") ?? items.find(item=>item.kind==="refund") ??
      items.find(item=>item.kind==="order") ?? items.find(item=>item.kind==="question" && active.has(item.thread)) ??
      items.find(item=>item.kind==="question");
    return items.length?{...(first??items[0]),count}:{connected:false};
  }
  // A background refresh needs only the owner's revisions and ledger cursor.
  // The cached key never contains messages or money. Expiry must force a fresh view.
  const now=options.clock??Date.now;
  const nameKey=name=>(name??"").normalize("NFC").replace(/[\p{Z}\p{Cc}\p{Cf}]+/gu," ").trim().toLowerCase();
  function identify(owner,view){
    if(!view?.thread || typeof view.name!=="string")return view;
    const key=nameKey(view.name);
    if(/^\d*$/.test(key) || db.prepare(
      "SELECT t.title FROM zalo_shops s JOIN mobile_threads t ON t.owner=s.owner AND t.id=s.thread WHERE s.owner=? AND s.thread<>?"
    ).all(owner,view.thread).some(row=>nameKey(row.title.replace(/^Zalo · /,""))===key))
      return {...view,shopCode:paperCode(view.thread)};
    return view;
  }
  let lastOverview;
  function overview(owner,known) {
    const rows=picker?linked(owner):[];
    let snapshot,expires=now()+60000;
    if(picker){
      const stamp=db.prepare("SELECT max((SELECT max(seq) FROM zalo_entries e WHERE e.book=l.book)) AS n FROM zalo_ledgers l WHERE owner=?").get(owner);
      snapshot=digest(JSON.stringify([owner,rows,stamp]));
      if(known===snapshot&&lastOverview?.snapshot===snapshot&&now()<lastOverview.expires)return {unchanged:true};
    }
    const {totals,accounts:history}=books.report(owner,"all","summary");
    const summaries=new Map(history.map(a=>[a.book,a.summary]));
    const sources=picker?rows.map(row=>[row.slot,allocate(row.slot)]):available(owner);
    const accounts=sources.map(([slot,channel])=>{
      const row=channel.current(owner);
      const config=!picker&&shops.find(c=>c.owner===owner && (c.slot ?? "main")===slot);
      const base={channel:"Zalo",slot,label:picker?slot:config ? (config.label || slot) : "Của tôi"};
      if (!row) return {...base,phase:"off",assistant:"ken"};
      if(picker)for(const grant of Object.values(row.data.grants??{}))expires=Math.min(expires,grant.expires);
      const {book,assistant,name}=row.data,summary=summaries.get(row.data.ledgerId) ?? emptyTotals();
      const q=db.prepare("SELECT status,count(*) n FROM zalo_shop_outbox WHERE endpoint=? GROUP BY status").all(row.endpoint);
      const queue=Object.fromEntries(q.map(x=>[x.status,x.n]));
      const last=db.prepare("SELECT id,created,answer FROM mobile_turns WHERE owner=? AND thread=? AND state='zalo_shop' ORDER BY created DESC LIMIT 1").get(owner,row.thread);
      const messages=picker?channel.unanswered(row):0;
      return {...base,...(picker?{messages}:{}),phase:row.phase,inboxOnly:!book.shop.automatic,...(row.data.printer?.until>now()?{printing:true}:{}),thread:row.thread,bot:row.bot,name,assistant,revision:row.revision,summary,queue,last,
        open:book.orders.filter(o=>!["done","cancelled"].includes(o.phase)).length,review:book.orders.filter(o=>o.hold).length};
    });
    const names=new Set(),duplicates=new Set();
    for(const account of accounts){
      const name=nameKey(account.name);
      if(names.has(name))duplicates.add(name);
      names.add(name);
    }
    for(const account of accounts)if(account.thread && (/^\d*$/.test(nameKey(account.name)) || duplicates.has(nameKey(account.name))))
      account.shopCode=paperCode(account.thread);
    if(picker)lastOverview={snapshot,expires};
    return {phase:"overview",totals,accounts,...(picker?{addSlot:vacant(rows),snapshot}:{})};
  }
  function currentPrintStatus(account,row){
    const pending=account.handoffs?.filter(h=>!h.historical && !h.closed && h.printState==="queued");
    if(!pending?.length || row?.data.ledgerId!==account.book)return;
    const printer=printerStatus(row.data,now());
    const uncertain=new Set(printer?.uncertain);
    for(const h of pending){
      if(!printer?.enabled || uncertain.has(h.id)){
        h.recordedPrintState=h.printState;
        h.printState="unknown";
      }
    }
    if(pending.some(h=>h.printState==="queued"))return printer.until;
  }
  function report(owner,b) {
    const r=books.report(owner,b.period,"full",b.book);
    if (r.current) for(const a of r.accounts) {
      const row=existing(a.slot)?.current(owner);
      if(!row || row.data.ledgerId!==a.book) continue;
      currentPrintStatus(a,row);
      const known=new Set(a.orders.map(o=>o.id));
      const start=businessPeriod(r.period,options.clock?.()).start;
      const pending=row.data.book.orders.filter(o=>!known.has(o.id) && o.at>=start);
      a.orders.unshift(...pending.map(o=>({id:o.id,time:new Date(o.at).toLocaleString("vi-VN",{timeZone:"Asia/Ho_Chi_Minh"}),items:o.items,phase:o.phase,hold:!!o.hold,total:o.total,fee:o.fee,paid:o.paid})));
    }
    return r;
  }
  function statement(owner,period,book,known,before,handoffBefore) {
    const watermark=books.watermark(owner);
    if (known===watermark || (typeof known==="string" && known.startsWith(watermark+"/") &&
        Number(known.slice(watermark.length+1))>now())) return {unchanged:true};
    const result=books.report(owner,period,"debts",book,handoffBefore);
    let expires=Infinity;
    for (const a of result.accounts) {
      const pending=a.orders.filter(o=>!o.due);
      const row=(pending.length || a.handoffs?.length)?existing(a.slot)?.current(owner):undefined;
      if(result.current && row)expires=Math.min(expires,currentPrintStatus(a,row)??Infinity);
      if((pending.length || a.handoffs?.length) && row?.data.ledgerId!==a.book){
        if(pending.length)a.offline=pending;
        if(a.handoffs?.length)a.offlineHandoffs=true;
      }
      a.orders=a.orders.filter(o=>o.due);
    }
    if(result.accounts.length===1){
      const a=result.accounts[0];
      const history=books.inventory.history({owner,slot:a.slot,book:a.book},before);
      if(history.entries.length)result.stockHistory=history;
    }
    return {...result,watermark:Number.isFinite(expires)?watermark+"/"+expires:watermark,...(handoffBefore?{handoffBefore}:{})};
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
      const ids=picker?linked(owner).map(r=>r.thread):permitted.map(([,c])=>c.capability(owner).zaloThread).filter(Boolean);
      return {zaloShop:true,...(ids.length?{zaloThread:ids[0],zaloThreads:ids}:{})};
    },
    async execute(owner,session,b,authorize) {
      authorize();
      ledger.requireOpen(owner);
      const permitted=picker?null:available(owner);
      if (picker?!enabled(owner):!permitted.length) deny();
      const clearing=b.action==="answers" && b.text==="" && b.automatic===false;
      if(settings.zaloLive && !clearing && !["report","statement","audit","readLayout","overview","sync","pause","cancelLogin","disconnect"].includes(b.action) &&
          !settings.shopActive(owner)) throw new Fault(403,"shop_inactive");
      if (["readLayout","saveLayout"].includes(b.action)) {
        if(picker)existing(b.slot);
        return layout(owner,b);
      }
      if (b.action==="report") return report(owner,b);
      if (b.action==="statement") return statement(owner,b.period,b.book,b.watermark,b.inventoryBefore,b.handoffBefore);
      if (b.action==="collect" || b.action==="reconcileOffline") {
        if(picker && typeof b.book==="string"){
          const entry=db.prepare("SELECT slot FROM zalo_ledgers WHERE book=? AND owner=?").get(b.book,owner);
          if(entry)allocate(entry.slot);
        }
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
      if (b.action==="overview") return overview(owner,b.proof?undefined:b.snapshot);
      if(picker && b.slot!==undefined && typeof b.slot!=="string")deny();
      const bound=picker&&b.slot&&db.prepare("SELECT slot,thread FROM zalo_shops WHERE owner=? AND slot=?").get(owner,b.slot);
      const rows=picker&&!bound?linked(owner):[];
      if (picker && !b.slot && b.action==="attention")return attention(owner,session,b,authorize,rows);
      let slot=b.slot;
      if(!slot && picker){
        if(b.thread){
          slot=rows.find(row=>row.thread===b.thread)?.slot;
          if(!slot)throw new Fault(409,"shop_changed");
        }else if(rows.length<2)slot=rows[0]?.slot??"main";
      }
      if(!slot && (picker||permitted.length>1) && b.action==="sync")return overview(owner);
      if(!picker)slot??=permitted.length===1?permitted[0][0]:undefined;
      if(picker){
        const match=bound||rows.find(r=>r.slot===slot);
        if(b.thread && match?.thread!==b.thread)throw new Fault(409,"shop_changed");
        if(!match && (slot!==vacant(rows)||!["sync","begin","check","cancelLogin","activate"].includes(b.action)))deny();
        allocate(slot);
      }
      const channel=channels.get(slot);
      if (!channel?.enabled(owner)) deny();
      if (b.action==="audit") return identify(owner,audit(owner,channel.current(owner),b));
      const result=await channel.execute(owner,session,b,authorize);
      if(picker && b.action==="begin" && result.state==="webhook-managed" && typeof b.token==="string"){
        const id=b.token.split(":",1)[0];
        const mine=db.prepare("SELECT thread,slot FROM zalo_shops WHERE owner=? AND bot=? AND phase='active'").get(owner,id);
        const linkedShop=mine && existing(mine.slot);
        if(linkedShop?.enabled(owner) && linkedShop.matchesLinkedToken(owner,b.token)){
          authorize();
          const prior=await linkedShop.execute(owner,session,{action:"sync",slot:mine.slot,thread:mine.thread},authorize);
          return identify(owner,{...prior,addSlot:vacant(linked(owner))});
        }
      }
      if(picker && result.phase==="active" && !result.unchanged)result.addSlot=vacant(linked(owner));
      return identify(owner,result);
    },
    webhook(req,path,json) {
      const endpoint=/^\/hooks\/zalo-shop\/([\w-]{32})$/.exec(path)?.[1];
      const mapping=endpoint && db.prepare("SELECT slot FROM zalo_shops WHERE endpoint=?").get(endpoint);
      const channel=existing(mapping?.slot);
      if (!channel) throw new Fault(403,"forbidden");
      return channel.webhook(req,path,json);
    },
    tick() {
      if(picker)for(const row of linked(base.owner))allocate(row.slot);
      for(const c of channels.values())c.tick();
    },
    shutdown() {for(const c of channels.values()) c.shutdown();},
  };
}
