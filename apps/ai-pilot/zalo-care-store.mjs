import {randomBytes} from "node:crypto";
import {digest} from "./ledger-digest.mjs";
import {open,seal} from "./ledger-seal.mjs";
import {available,careHint,stockAmount,stockReplyStatus,stockStatement} from "./zalo-care.mjs";

const maxWatches=5;
const stockKey=({name,unit})=>digest(JSON.stringify([name,unit]));
const waitingOnStock=t=>t.state==="waiting" &&
  (t.stockReplyVersion===t.version || t.stockProfileVersion===t.version);
const peerOf=(row,customer)=>digest(JSON.stringify([row.endpoint,customer]));
const scope=(r,peer)=>JSON.stringify(["zalo-care-v1",r.owner,r.slot,r.bot,r.endpoint,peer]);

// Keep the customer's identity, preferences and messages inside the sealed payload.
export function careStore(db,key,clock,put,find){
  db.exec("CREATE TABLE IF NOT EXISTS zalo_care(endpoint TEXT NOT NULL REFERENCES zalo_shops(endpoint) ON DELETE CASCADE,"+
    "peer TEXT NOT NULL,expires INTEGER NOT NULL,pending INTEGER NOT NULL,content BLOB NOT NULL,PRIMARY KEY(endpoint,peer));"+
    "CREATE INDEX IF NOT EXISTS zalo_care_pending ON zalo_care(endpoint,pending,expires);");
  function permission(row,peer){
    const g=row.data.grants?.[peer];
    if(g?.state==="allowed" && g.scope==="sales" && g.expires>clock())return g;
  }
  function stockVersion(row,w){
    const product=row.data.book.shop.products.find(p=>p.name===w.name && p.unit===w.unit);
    const check=row.data.inventory?.checks?.[JSON.stringify([w.name,w.unit])];
    return JSON.stringify([row.data.ledgerId,product?.limit,check]);
  }
  function read(row,customer){
    const peer=peerOf(row,customer);
    const grant=permission(row,peer);
    if(!grant)return;
    const data=db.prepare("SELECT content FROM zalo_care WHERE endpoint=? AND peer=? AND expires=?")
      .get(row.endpoint,peer,grant.expires);
    if(data)return decode(row,peer,data.content);
  }
  function decode(row,peer,content){
    const state=JSON.parse(open(key,scope(row,peer),content));
    if(state.denials)state.denials=state.denials.filter(w=>w.version===stockVersion(row,w));
    return state;
  }
  // One indexed lookup for the visible quotes, including when a busy shop
  // has hundreds. Keep the hold transient so a recount restores the quote.
  function disputedQuotes(row,orders){
    const quotes=new Map(),disputed=new Set();
    for(const o of orders){
      if(o.phase!=="quote" || o.hold || !o.sender || o.sample || o.contactExpired)continue;
      const peer=peerOf(row,o.sender);
      if(!quotes.has(peer))quotes.set(peer,[]);
      quotes.get(peer).push(o);
    }
    if(!quotes.size)return disputed;
    const records=db.prepare("SELECT peer,expires,content FROM zalo_care WHERE endpoint=? AND peer IN (SELECT value FROM json_each(?))")
      .all(row.endpoint,JSON.stringify([...quotes.keys()]));
    for(const {peer,expires,content} of records){
      if(permission(row,peer)?.expires!==expires)continue;
      const {denials}=decode(row,peer,content);
      if(denials?.length)for(const o of quotes.get(peer)){
        if(o.items.some(line=>denials.some(w=>w.name===line.name && w.unit===line.unit)))disputed.add(o.id);
      }
    }
    return disputed;
  }
  function remove(row,customer){
    db.prepare("DELETE FROM zalo_care WHERE endpoint=? AND peer=?").run(row.endpoint,peerOf(row,customer));
  }
  function write(row,state){
    const peer=peerOf(row,state.customer),grant=permission(row,peer);
    if(!grant)return;
    // Keep only a product fingerprint and event time for the webhook replay window.
    if(state.stockTimes){
      const cutoff=clock()-900000;
      for(const [id,at] of Object.entries(state.stockTimes))if(at<cutoff)delete state.stockTimes[id];
      if(!Object.keys(state.stockTimes).length)delete state.stockTimes;
    }
    if(!state.card && !state.watches.length && !state.denials?.length && !state.stockTimes)return remove(row,state.customer);
    const pending=Number(state.watches.some(w=>!w.notified));
    db.prepare("INSERT INTO zalo_care(endpoint,peer,expires,pending,content) VALUES(?,?,?,?,?) "+
      "ON CONFLICT(endpoint,peer) DO UPDATE SET expires=excluded.expires,pending=excluded.pending,content=excluded.content")
      .run(row.endpoint,peer,grant.expires,pending,seal(key,scope(row,peer),JSON.stringify(state)));
  }
  // Keep the owner's correction with this conversation, not in the outbox.
  // A receipt can retire the message before the customer asks again.
  function noteReply(row,state,text,question,answered,followUp){
    const denials=new Map(state.denials?.map(w=>[stockKey(w),w]));
    const active=new Map(state.watches.filter(w=>w.notified).map(w=>[stockKey(w),w]));
    if(!active.size && !denials.size)return [];
    const items=new Map([...denials,...active]),known=[...items.values()];
    const single=active.size===1?[...active.keys()][0]:undefined;
    for(const [id,w] of items){
      const prior=denials.get(id);
      const correction=followUp && !active.size && denials.size===1 && question?.at===prior?.at;
      const unnamed=correction || (single===id && (answered || question?.at===w.at || question?.text===w.text));
      const {status,count}=stockStatement(text,"",{...w,explicit:true},known,unnamed)??{};
      // The quantity the owner quotes must never replace the customer's
      // request. Recheck the physical count if the reply states an amount.
      if(count && active.has(id))active.set(id,{...w,exact:true});
      if(status==="review"){
        const at=w.explicit?w.at:prior?.explicit?prior.at:w.at;
        denials.set(id,{name:w.name,unit:w.unit,count:Math.max(w.count,prior?.count??0),
          explicit:w.explicit || !!prior?.explicit,at,version:stockVersion(row,w)});
      }
      if(status==="confirmed" && prior){
        // A named correction can cover several earlier questions. Protect
        // every corrected item until dispatch, even when it isn't the last.
        if(!active.has(id))active.set(id,{name:w.name,unit:w.unit,count:w.count,explicit:w.explicit,at:w.at,text:w.name,exact:!!count});
        if((count??w.count)>=prior.count)denials.delete(id);
      }
    }
    if(denials.size || state.denials?.length){
      state.denials=[...denials.values()];
      write(row,state);
    }
    return [...active.values()];
  }
  // Use the same structured, versioned watch for an open dispute as for a
  // normal restock. Recounting clears the discrepancy, not the open request.
  function reviewStock(row,customer,event,item,explicit){
    const state=read(row,customer);
    const denial=state?.denials?.find(w=>stockKey(w)===stockKey(item));
    if(!explicit && !denial)return false;
    if(denial && explicit && !(denial.at>event.timestamp)){
      denial.explicit=true;
      denial.at=event.timestamp;
      write(row,state);
    }
    const ticket=find(row,customer);
    const watch={...item,explicit,at:event.timestamp,text:event.text.slice(0,300)};
    return recoverStock(row,{customer,review:true,items:[watch]},ticket?.id)??true;
  }
  function stop(row,customer,at,store){
    const grant=permission(row,peerOf(row,customer));
    if(!grant)return;
    const cutoff=Math.max(grant.stockStoppedAt??0,at);
    grant.stockStoppedAt=cutoff;
    // A delayed opt-out still cancels all earlier requests, including ties.
    // A later explicit opt-in for another item belongs to the new conversation.
    const newer=clear(row,customer,false,undefined,cutoff);
    // A price enquiry never opts the customer back in. Older automatic
    // acknowledgements did not have an explicit flag, but are always opt-ins.
    const reopened=retireReplies(row,customer,store.cancelPending,
      w=>!w.explicit || !(w.at>cutoff),w=>!(w.at>cutoff));
    if(reopened)store.publish(row,reopened,"Đã hủy tin nhắc hàng. Cần trả lời phần còn lại của khách.");
    return newer;
  }
  function cancelled(row,customer,at){
    return at<=(permission(row,peerOf(row,customer))?.stockStoppedAt??0);
  }
  function remember(row,customer,event,request,shortage=[]){
    const g=permission(row,peerOf(row,customer));
    if(!g)return;
    const state=read(row,customer)??{customer,watches:[]};
    const requested=request?.satisfied??request?.watch;
    if(requested && state.stockTimes?.[stockKey(requested)]>event.timestamp)return "stale";
    let changed=false;
    if(request?.satisfied){
      const {name,unit}=request.satisfied;
      const prior=state.watches.find(w=>w.name===name && w.unit===unit);
      if(prior && prior.at>event.timestamp)return "stale";
      if(prior){
        state.watches.splice(state.watches.indexOf(prior),1);
        changed=prior.notified;
      }
    }
    if(request?.card){
      state.cardTimes??=Object.fromEntries(Object.keys(state.card??{}).map(k=>[k,state.cardAt??0]));
      delete state.cardAt;
      const updates=Object.entries(request.card).filter(([k])=>event.timestamp>=(state.cardTimes[k]??0));
      if(!updates.length)return "stale";
      state.card??={};
      for(const [field,value] of updates){
        if(state.card[field]!==value)changed=true;
        state.card[field]=value;
        state.cardTimes[field]=event.timestamp;
      }
    }
    const wishes=request?.watch?[request.watch]:g.noSuggestions || g.noStockAlerts?[]:shortage;
    for(const item of wishes){
      const existing=state.watches.find(w=>w.name===item.name && w.unit===item.unit);
      if(existing?.at>event.timestamp || state.stockTimes?.[stockKey(item)]>event.timestamp){
        if(request?.watch)return "stale";
        continue;
      }
      if(existing?.explicit && !request?.watch)continue;
      // Restoring a queued answer can retain extra notified items for the
      // owner. Turning one back into a pending request needs a free slot.
      if((!existing && state.watches.length>=maxWatches) ||
         (existing?.notified && state.watches.filter(w=>!w.notified).length>=maxWatches)){
        if(request?.watch)return false;
        continue;
      }
      if(existing?.notified)changed=true;
      const watch={...item,at:event.timestamp,explicit:!!request?.watch,text:event.text.slice(0,300)};
      if(existing)Object.assign(existing,watch,{notified:false});
      else state.watches.push(watch);
    }
    if(requested)(state.stockTimes??={})[stockKey(requested)]=event.timestamp;
    if(changed)withdraw(row,state);
    const review=request?.satisfied && state.denials?.some(w=>stockKey(w)===stockKey(request.satisfied));
    write(row,state);
    return review?"review":true;
  }
  function fulfills(items,w){
    return items.some(i=>i.name===w.name && i.unit===w.unit && i.count>=w.count);
  }
  function fulfill(row,customer,items,cancelPending){
    clear(row,customer,false,items);
    retireReplies(row,customer,cancelPending,w=>fulfills(items,w));
  }
  function replaceQuantity(row,customer,request,at,cancelPending){
    const next=request.satisfied??request.watch;
    const sameItem=w=>w.name===next.name && w.unit===next.unit && !(w.at>at);
    // Refresh queued automatic replies even when recentAnswer would coalesce
    // the text. A manually written reply still applies if its facts agree.
    const coverage={};
    function refreshStock(alert,replyId,text){
      if(!request.satisfied)return false;
      const item=alert.items.find(w=>sameItem(w) && w.ready && w.count===next.count);
      if(!item)return false;
      const status=stockReplyStatus(text,request.reply,item,alert.items,!alert.mixed && alert.items.length===1);
      if(status==="review"){coverage.review=true;return false;}
      if(!status)return false;
      // A combined answer can be invalidated by another item. A price enquiry
      // must retain its original consent even when the texts are identical.
      if(alert.mixed || !item.explicit || alert.items.length>1){coverage.fallbackFor=replyId;return false;}
      item.at=at;
      coverage.covered=true;
      return true;
    }
    retireReplies(row,customer,cancelPending,w=>sameItem(w) &&
      (w.count!==next.count || !!w.ready!==!!request.satisfied),sameItem,refreshStock);
    return coverage;
  }
  function retireReplies(row,customer,cancelPending,matches,automatic=matches,refreshStock){
    const peer=peerOf(row,customer);
    if(!permission(row,peer))return;
    cancelPending(row,"favorites-"+peer.slice(0,16),({replyScope:scope})=>
      scope?.stockAlert?.items.some(automatic) || (scope?.watch && automatic(scope.watch)));
    const ticket=find(row,customer);
    if(!ticket)return;
    const cancelled=cancelStockReplies(row,ticket,cancelPending,matches,refreshStock);
    if(!cancelled)return;
    if(cancelled.items.length)recoverStock(row,cancelled,ticket.id);
    else if(settleCancelledReminder(row,ticket,cancelled) && cancelled.mixed)return ticket.id;
  }
  // A single owner message may answer several requests, and several messages
  // may still be queued. Preserve every unaffected item, newest version first.
  function cancelStockReplies(row,ticket,cancelPending,matches=()=>true,refreshStock){
    const replies=[];
    cancelPending(row,ticket.id,({replyScope})=>{
      const alert=replyScope?.stockAlert;
      if(!alert?.items.some(matches))return false;
      if(!alert.mixed || !(alert.version<=ticket.closedThrough))replies.push(alert);
      return true;
    },refreshStock);
    if(!replies.length)return;
    replies.sort((a,b)=>b.version-a.version);
    const items=replies.flatMap(a=>a.items.filter(w=>!matches(w)));
    return {...replies[0],mixed:replies.some(a=>a.mixed),items};
  }
  function clear(row,customer,all=false,fulfilled,cutoff=Infinity){
    const grant=permission(row,peerOf(row,customer));
    if(!grant)return;
    if(!fulfilled)grant.noStockAlerts=true;
    const state=read(row,customer);
    if(!state)return;
    const before=state.denials?.length??0;
    if(!fulfilled && before)state.denials=state.denials.filter(w=>w.explicit && w.at>cutoff);
    const removedDenial=before>(state.denials?.length??0);
    const cardRemoved=all && !!state.card;
    if(all){delete state.card;delete state.cardTimes;delete state.cardAt;}
    const ready=state.watches.filter(w=>w.notified);
    const size=state.watches.length;
    state.watches=state.watches.filter(w=>fulfilled?!fulfills(fulfilled,w):w.explicit && w.at>cutoff);
    // Older profiles have explicit watches but no per-item timestamps map.
    const retained=state.watches.some(w=>w.explicit && w.at>cutoff);
    if(!removedDenial && !cardRemoved && size===state.watches.length && (fulfilled || !state.stockTimes))return retained;
    if(!fulfilled && state.stockTimes){
      for(const [id,at] of Object.entries(state.stockTimes))if(at<=cutoff)delete state.stockTimes[id];
    }
    if(removedDenial || cardRemoved || ready.some(w=>!state.watches.includes(w)))withdraw(row,state);
    write(row,state);
    return retained || !!state.stockTimes;
  }
  function withdraw(row,state){
    const ticket=find(row,state.customer);
    if(ticket && ticket.state!=="closed"){
      if(ticket.version===state.ownAlert){
        if(state.watches.some(w=>w.notified))state.ownAlert=ticket.version+1;
        else{
          ticket.state="closed";
          delete state.ownAlert;
        }
      }
      // A profile edit invalidates a draft without creating a new customer issue.
      if(waitingOnStock(ticket))ticket.stockProfileVersion=ticket.version+1;
      ticket.version++;
      ticket.updated=clock();
      put(row,ticket);
    }
  }
  function restock(row){
    if(row.phase!=="active" || !row.data.book.shop.automatic)return;
    const records=db.prepare("SELECT peer,content,expires FROM zalo_care WHERE endpoint=? AND pending=1 AND expires>?")
      .all(row.endpoint,clock());
    const availabilityByRequest=new Map();
    function hasRequestedQuantity(w){
      const key=JSON.stringify([w.name,w.unit,w.count]);
      if(!availabilityByRequest.has(key))availabilityByRequest.set(key,!!available(row.data.book,w));
      return availabilityByRequest.get(key);
    }
    for(const record of records){
      if(permission(row,record.peer)?.expires!==record.expires)continue;
      const state=JSON.parse(open(key,scope(row,record.peer),record.content));
      const ready=state.watches.filter(w=>!w.notified && hasRequestedQuantity(w));
      if(!ready.length)continue;
      const customer=state.customer;
      const ticket=find(row,customer)??{id:"YC-"+randomBytes(8).toString("hex"),customer,version:0,messages:[],state:"closed"};
      const stockOnly=waitingOnStock(ticket);
      if(ticket.state==="closed" || stockOnly || state.ownAlert===ticket.version){
        if(ticket.state==="closed")for(const m of ticket.messages)m.resolved=true;
        for(const w of ready)ticket.messages.push({from:"customer",text:w.text,at:w.at,resolved:true});
        ticket.messages=ticket.messages.slice(-24);
        ticket.topic="message";
        state.ownAlert=ticket.version+1;
      }
      for(const w of ready)w.notified=true;
      ticket.state="open";
      ticket.updated=clock();
      ticket.version++;
      put(row,ticket);
      write(row,state);
    }
  }
  function version(row,ticket,state=read(row,ticket.customer)){
    if(ticket.state==="closed")return ticket.version;
    const alerts=state?.watches.filter(w=>w.notified)??[];
    // Recovered replies can outnumber the five normal reminder slots. Keep
    // the revision a safe integer even when the availability mask would not fit.
    if(alerts.length>12 || state?.denials?.length || alerts.some(w=>w.exact)){
      const snapshot=[ticket.version,alerts.map(w=>w.exact?stockAmount(row.data.book,w):!!available(row.data.book,w)),
        state?.denials?.map(w=>[stockKey(w),w.count,w.at,!!available(row.data.book,w)])];
      return 2**52+Number.parseInt(digest(JSON.stringify(snapshot)).slice(0,13),16);
    }
    const mask=alerts.reduce((bits,w,index)=>available(row.data.book,w)?bits:bits|(1<<index),0);
    return ticket.version+mask*2**40;
  }
  function taking(row,ticket){
    const state=read(row,ticket.customer);
    if(state?.ownAlert===ticket.version-1){
      state.ownAlert=ticket.version;
      write(row,state);
    }
  }
  function handled(row,customer){
    const state=read(row,customer);
    if(!state)return;
    state.watches=state.watches.filter(w=>!w.notified);
    delete state.ownAlert;
    write(row,state);
  }
  function settleCancelledReminder(row,ticket,alert){
    if(alert.version<=ticket.closedThrough || ticket.state!=="waiting" || (!alert.mixed && ticket.version!==alert.version &&
       !(waitingOnStock(ticket) && ticket.stockReplyVersion===alert.version)))return false;
    ticket.state=alert.mixed?"open":"closed";
    ticket.updated=clock();
    ticket.version++;
    put(row,ticket);
    return true;
  }
  function recoverStock(row,alert,id){
    const {customer}=alert;
    if(!customer || !permission(row,peerOf(row,customer)))return;
    const state=read(row,customer)??{customer,watches:[]};
    const ticket=find(row,customer)??{id:"YC-"+randomBytes(8).toString("hex"),customer,version:0,messages:[],state:"closed"};
    if(alert.mixed && (ticket.id!==id || ticket.state==="closed" || alert.version<=ticket.closedThrough))return;
    const owned=!alert.mixed && ticket.id===id && (alert.version===ticket.version || waitingOnStock(ticket));
    if(!owned && ticket.state==="closed"){
      for(const m of ticket.messages)m.resolved=true;
      ticket.topic="message";
    }
    const restored=[],overflow=[],seen=new Set();
    for(const {ready:_ready,reported:_reported,...w} of alert.items){
      const id=stockKey(w);
      if(seen.has(id) || state.stockTimes?.[id]>w.at)continue;
      seen.add(id);
      const index=state.watches.findIndex(x=>x.name===w.name && x.unit===w.unit);
      if(index!==-1){
        const prior=state.watches[index];
        if(alert.review){
          if(prior.at>w.at)continue;
          // A direct question can refine the answer, not replace the
          // customer's earlier explicit request or change its opt-in date.
          if(prior.explicit && !w.explicit){
            if(prior.notified){prior.exact||=w.exact;restored.push(w);}
            continue;
          }
        }else if(!w.explicit || prior.explicit)continue;
        state.watches.splice(index,1);
      }
      if(state.watches.length>=maxWatches)overflow.push(w);
      state.watches.push({...w,notified:true});
      restored.push(w);
    }
    if(!restored.length){
      if(!alert.review && ticket.id===id)settleCancelledReminder(row,ticket,alert);
      return;
    }
    // A recovered alert remains structured until the owner handles it, even
    // if the customer used every free slot while the original reply was queued.
    for(const w of alert.version?overflow:restored)
      ticket.messages.push({from:"customer",text:w.text,at:w.at,resolved:true});
    ticket.messages=ticket.messages.slice(-24);
    if(owned || ticket.state==="closed" || state.ownAlert===ticket.version)state.ownAlert=ticket.version+1;
    if(ticket.state!=="working")ticket.state="open";
    ticket.updated=clock();
    ticket.version++;
    put(row,ticket);
    write(row,state);
    return ticket.id;
  }
  return {read,disputedQuotes,remember,noteReply,reviewStock,clear,fulfill,replaceQuantity,cancelStockReplies,stop,cancelled,restock,remove,handled,taking,version,recoverStock,settleCancelledReminder,
    hint:(row,state)=>careHint(state,row.data.book),
    prune:row=>db.prepare("DELETE FROM zalo_care WHERE endpoint=? AND expires<=?").run(row.endpoint,clock()).changes};
}
