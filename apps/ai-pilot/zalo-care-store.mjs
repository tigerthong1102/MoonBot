import {randomBytes} from "node:crypto";
import {digest} from "./ledger-digest.mjs";
import {open,seal} from "./ledger-seal.mjs";
import {available,careHint} from "./zalo-care.mjs";

const maxWatches=5;
const peerOf=(row,customer)=>digest(JSON.stringify([row.endpoint,customer]));
const scope=(r,peer)=>JSON.stringify(["zalo-care-v1",r.owner,r.slot,r.bot,r.endpoint,peer]);

// A quiet request must not create a sale or an open support case. Only the
// opaque conversation key and expiry are indexed. Readiness is recalculated
// from the current shop in the same transaction as the stock adjustment.
export function careStore(db,key,clock,put,find){
  db.exec("CREATE TABLE IF NOT EXISTS zalo_care(endpoint TEXT NOT NULL REFERENCES zalo_shops(endpoint) ON DELETE CASCADE,"+
    "peer TEXT NOT NULL,expires INTEGER NOT NULL,pending INTEGER NOT NULL,content BLOB NOT NULL,PRIMARY KEY(endpoint,peer));"+
    "CREATE INDEX IF NOT EXISTS zalo_care_pending ON zalo_care(endpoint,pending,expires);");
  function permission(row,peer){
    const g=row.data.grants?.[peer];
    if(g?.state==="allowed" && g.scope==="sales" && g.expires>clock())return g;
  }
  function read(row,customer){
    const peer=peerOf(row,customer);
    const grant=permission(row,peer);
    if(!grant)return;
    const data=db.prepare("SELECT content FROM zalo_care WHERE endpoint=? AND peer=? AND expires=?")
      .get(row.endpoint,peer,grant.expires);
    if(data)return JSON.parse(open(key,scope(row,peer),data.content));
  }
  function remove(row,customer){
    db.prepare("DELETE FROM zalo_care WHERE endpoint=? AND peer=?").run(row.endpoint,peerOf(row,customer));
  }
  function write(row,state){
    const peer=peerOf(row,state.customer),grant=permission(row,peer);
    if(!grant)return;
    if(!state.card && !state.watches.length)return remove(row,state.customer);
    const pending=Number(state.watches.some(w=>!w.notified));
    db.prepare("INSERT INTO zalo_care(endpoint,peer,expires,pending,content) VALUES(?,?,?,?,?) "+
      "ON CONFLICT(endpoint,peer) DO UPDATE SET expires=excluded.expires,pending=excluded.pending,content=excluded.content")
      .run(row.endpoint,peer,grant.expires,pending,seal(key,scope(row,peer),JSON.stringify(state)));
  }
  function stop(row,customer,at){
    const grant=permission(row,peerOf(row,customer));
    if(!grant)return;
    grant.stockStoppedAt=Math.max(grant.stockStoppedAt??0,at);
    clear(row,customer);
  }
  function cancelled(row,customer,at){
    return at<=(permission(row,peerOf(row,customer))?.stockStoppedAt??0);
  }
  function remember(row,customer,event,request,shortage=[]){
    const g=permission(row,peerOf(row,customer));
    if(!g)return;
    const state=read(row,customer)??{customer,watches:[]};
    let changed=false;
    if(request?.satisfied){
      const {name,unit}=request.satisfied;
      const prior=state.watches.find(w=>w.name===name && w.unit===unit);
      if(prior && prior.at>event.timestamp)return "stale";
      if(!prior)return true;
      state.watches.splice(state.watches.indexOf(prior),1);
      changed=prior.notified;
    }
    if(request?.card){
      // Mobile events may arrive out of sequence. A new name says
      // nothing about the freshness of a separately corrected phone.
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
      if(existing && existing.at>event.timestamp){
        if(request?.watch)return "stale";
        continue;
      }
      if(existing?.explicit && !request?.watch)continue;
      if(existing?.notified)changed=true;
      if(!existing && state.watches.length>=maxWatches){
        if(request?.watch)return false;
        continue;
      }
      const watch={...item,at:event.timestamp,explicit:!!request?.watch,text:event.text.slice(0,300)};
      if(existing)Object.assign(existing,watch,{notified:false});
      else state.watches.push(watch);
    }
    if(changed)withdraw(row,state);
    write(row,state);
    return true;
  }
  function clear(row,customer,all=false,fulfilled){
    const grant=permission(row,peerOf(row,customer));
    if(!grant)return;
    if(!fulfilled)grant.noStockAlerts=true;
    const state=read(row,customer);
    if(!state)return;
    const cardRemoved=all && !!state.card;
    if(all){delete state.card;delete state.cardTimes;delete state.cardAt;}
    const ready=state.watches.filter(w=>w.notified);
    const size=state.watches.length;
    state.watches=fulfilled?state.watches.filter(w=>!fulfilled.some(i=>i.name===w.name && i.unit===w.unit && i.count>=w.count)):[];
    if(!cardRemoved && size===state.watches.length)return;
    if(cardRemoved || ready.some(w=>!state.watches.includes(w)))withdraw(row,state);
    write(row,state);
  }
  function withdraw(row,state){
    const ticket=find(row,state.customer);
    // Invalidate drafts based on removed information. Only close alerts
    // that still belong to us, never unrelated complaints.
    if(ticket && ticket.state!=="closed"){
      if(ticket.version===state.ownAlert){
        if(state.watches.some(w=>w.notified))state.ownAlert=ticket.version+1;
        else{
          ticket.state="closed";
          delete state.ownAlert;
        }
      }
      ticket.version++;
      ticket.updated=clock();
      put(row,ticket);
    }
  }
  function restock(row){
    if(row.phase!=="active" || !row.data.book.shop.automatic)return;
    const records=db.prepare("SELECT peer,content,expires FROM zalo_care WHERE endpoint=? AND pending=1 AND expires>?")
      .all(row.endpoint,clock());
    // One availability lookup per distinct request, even when the same
    // lunch item was requested by hundreds of different customers.
    const stock=new Map();
    function inStock(w){
      const key=JSON.stringify([w.name,w.unit,w.count]);
      if(!stock.has(key))stock.set(key,!!available(row.data.book,w));
      return stock.get(key);
    }
    for(const record of records){
      if(permission(row,record.peer)?.expires!==record.expires)continue;
      const state=JSON.parse(open(key,scope(row,record.peer),record.content));
      const ready=state.watches.filter(w=>!w.notified && inStock(w));
      if(!ready.length)continue;
      const customer=state.customer;
      const ticket=find(row,customer)??{id:"YC-"+randomBytes(8).toString("hex"),customer,version:0,messages:[],state:"closed"};
      if(ticket.state==="closed" || state.ownAlert===ticket.version){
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
  // A draft must be invalidated when the last serving is sold, even if
  // another customer's checkout never wrote to this conversation.
  function version(row,ticket,state=read(row,ticket.customer)){
    if(ticket.state==="closed")return ticket.version;
    const mask=state?.watches.filter(w=>w.notified).reduce((bits,w,index)=>
      available(row.data.book,w)?bits:bits|(1<<index),0)??0;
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
  function recoverStock(row,alert,id){
    const {customer}=alert;
    if(!customer || !permission(row,peerOf(row,customer)))return;
    const state=read(row,customer)??{customer,watches:[]};
    const ticket=find(row,customer)??{id:"YC-"+randomBytes(8).toString("hex"),customer,version:0,messages:[],state:"closed"};
    const owned=alert.version===ticket.version && ticket.id===id;
    if(!owned && ticket.state==="closed"){
      for(const m of ticket.messages)m.resolved=true;
      ticket.topic="message";
    }
    const restored=[];
    for(const {ready:_ready,...w} of alert.items){
      if(state.watches.length>=maxWatches || state.watches.some(x=>x.name===w.name && x.unit===w.unit))continue;
      state.watches.push({...w,notified:true});
      restored.push(w);
    }
    if(!alert.version){
      for(const w of alert.items)ticket.messages.push({from:"customer",text:w.text,at:w.at,resolved:true});
      ticket.messages=ticket.messages.slice(-24);
    }
    if(restored.length && (owned || ticket.state==="closed" || state.ownAlert===ticket.version))state.ownAlert=ticket.version+1;
    ticket.state="open";
    ticket.updated=clock();
    ticket.version++;
    put(row,ticket);
    write(row,state);
  }
  return {read,remember,clear,stop,cancelled,restock,remove,handled,taking,version,recoverStock,
    hint:(row,state)=>careHint(state,row.data.book),
    prune:row=>db.prepare("DELETE FROM zalo_care WHERE endpoint=? AND expires<=?").run(row.endpoint,clock()).changes};
}
