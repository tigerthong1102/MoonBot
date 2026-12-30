import {Fault} from "./fault.mjs";
import {open,seal} from "./ledger-seal.mjs";
import {scaled,validStock} from "../../shared/zalo-units.ts";

const invalid=()=>{throw new Fault(409,"invalid_inventory");};
const same=(a,b)=>a.name===b.name && a.unit===b.unit;
const pageSize=12;
const context=(row,id)=>JSON.stringify(["zalo-stock-v1",row.owner,row.slot,row.data.ledgerId,id]);

// The catalog limit is the shift's capacity. The order engine already subtracts
// committed items. Never debit capacity again on fulfillment or payment.
export function stockRows(data){
  const {book,inventory}=data;
  const rows=book.shop.products.map(({name,unit,limit})=>{
    const policy=inventory?.settings.find(p=>p.name===name && p.unit===unit);
    return {name,unit,limit,minimum:policy?.minimum??0,cost:policy?.cost,preparing:0,held:0,sold:0};
  });
  const index=new Map(rows.map(r=>[r.name,r]));
  for(const o of book.orders){
    if(!["kitchen","shipping","done"].includes(o.phase))continue;
    for(const i of o.items){
      const r=index.get(i.name);
      if(!r || !same(r,i))invalid();
      if(o.phase==="kitchen")r.preparing+=scaled(i.count);
      if(o.phase==="done")r.sold+=scaled(i.count);
      else r.held+=scaled(i.count);
    }
  }
  for(const r of rows){
    r.onHand=(scaled(r.limit)-r.sold)/1000;
    r.available=(scaled(r.limit)-r.sold-r.held)/1000;
    r.low=r.available<=r.minimum;
    r.sold/=1000;r.held/=1000;r.preparing/=1000;
    if(r.cost!==undefined)r.value=Number((BigInt(scaled(r.onHand))*BigInt(r.cost)+500n)/1000n);
  }
  return rows;
}

export function inventoryStore(db,key,clock){
  db.exec("CREATE TABLE IF NOT EXISTS zalo_stock_moves("+
    "seq INTEGER PRIMARY KEY AUTOINCREMENT,book TEXT NOT NULL REFERENCES zalo_ledgers(book) ON DELETE CASCADE,content BLOB NOT NULL);"+
    "CREATE INDEX IF NOT EXISTS zalo_stock_by_book ON zalo_stock_moves(book,seq);");
  function log(row,type,lines,order){
    const seq=db.prepare("INSERT INTO zalo_stock_moves(book,content) VALUES(?,x'')").run(row.data.ledgerId).lastInsertRowid;
    const content=seal(key,context(row,seq),JSON.stringify({at:clock(),type,order,lines}));
    db.prepare("UPDATE zalo_stock_moves SET content=? WHERE seq=?").run(content,seq);
  }
  function view(row,before){
    const state=row.data.inventory;
    if(!state)return;
    if(before!==undefined && (!Number.isSafeInteger(before)||before<1))invalid();
    const records=db.prepare("SELECT seq,content FROM zalo_stock_moves WHERE book=? AND seq<? ORDER BY seq DESC LIMIT ?")
      .all(row.data.ledgerId,before??Number.MAX_SAFE_INTEGER,pageSize+1);
    const entries=records.slice(0,pageSize).map(r=>JSON.parse(open(key,context(row,r.seq),r.content)));
    const rows=state.enabled?stockRows(row.data):[];
    return {enabled:state.enabled,rows,entries,before,next:records.length>pageSize?records[pageSize-1].seq:undefined};
  }
  function change(row,b){
    const {inventory,book}=row.data;
    if(b.consent!==true || row.phase!=="active" || !book.shop.automatic || !book.shop.products.length ||
       b.authority!==row.data.authority || b.revision!==row.revision)invalid();
    if(b.operation==="enable"){
      if(inventory?.enabled)invalid();
      row.data.inventory={enabled:true,checks:inventory?.checks,settings:(inventory?.settings??[]).filter(p=>book.shop.products.some(x=>same(p,x)))};
      log(row,"opening",stockRows(row.data).map(({name,unit,onHand})=>({name,unit,count:onHand})));
      return;
    }
    if(!inventory?.enabled)invalid();
    if(b.operation==="disable"){
      inventory.enabled=false;
      log(row,"closing",stockRows(row.data).map(({name,unit,onHand})=>({name,unit,count:onHand})));
      return;
    }
    const product=book.shop.products.find(p=>p.name===b.name);
    if(!product)invalid();
    const {name,unit}=product;
    const {onHand,held,sold}=stockRows(row.data).find(p=>p.name===name);
    const {operation,amount,minimum,cost}=b;
    if(!["in","out","count","settings"].includes(operation) ||
        (operation!=="settings" && minimum!==undefined) || (operation==="settings" && amount!==undefined) ||
        (!["settings","in"].includes(operation) && cost!==undefined))invalid();
    let delta=0;
    if(operation!=="settings"){
      if(!validStock(amount,unit) || (operation!=="count" && amount===0))invalid();
      delta=operation==="count"?scaled(amount)-scaled(onHand):scaled(amount)*(operation==="in"?1:-1);
      const limit=(scaled(product.limit)+delta)/1000;
      if(!validStock((scaled(limit)-scaled(sold))/1000,unit)||scaled(limit)<scaled(held)+scaled(sold))invalid();
      product.limit=limit;
      // A physical recount also confirms the SKU when the count is unchanged.
      (inventory.checks??={})[JSON.stringify([name,unit])]=row.data.authority+1;
    }
    if(operation==="settings" || (operation==="in" && cost!==undefined)){
      if(operation==="settings" && !validStock(minimum,unit))invalid();
      if(cost!==undefined && (!Number.isSafeInteger(cost)||cost<0||cost>1e9))invalid();
      let policy=inventory.settings.find(p=>p.name===name);
      if(!policy){policy={name,unit,minimum:0};inventory.settings.push(policy);}
      if(policy.unit!==unit){policy.unit=unit;policy.minimum=0;}
      if(operation==="settings")policy.minimum=minimum;
      policy.cost=cost;
    }
    log(row,operation,[{name,unit,count:delta/1000,onHand:(scaled(onHand)+delta)/1000,minimum,cost}]);
  }
  function delivered(row,o){
    if(!row.data.inventory?.enabled)return;
    log(row,"sale",o.items.map(({name,unit,count})=>({name,unit,count:-count})),o.id);
  }
  function writeOff(row,o) {
    if(o.phase!=="cancelled" || o.writtenOff || !o.items.length)invalid();
    const rows=stockRows(row.data);
    const lines=o.items.map(i=>{
      const stock=rows.find(r=>same(r,i));
      if(!stock || scaled(i.count)<=0 || scaled(stock.available)<scaled(i.count))invalid();
      return {name:i.name,unit:i.unit,count:-i.count,onHand:(scaled(stock.onHand)-scaled(i.count))/1000};
    });
    if(new Set(lines.map(i=>i.name)).size!==lines.length)invalid();
    for(const line of lines) {
      const product=row.data.book.shop.products.find(p=>same(p,line));
      product.limit=(scaled(product.limit)-scaled(-line.count))/1000;
    }
    o.writtenOff=true;
    if(row.data.inventory?.enabled)log(row,"out",lines,o.id);
  }
  function catalog(row,products,source=[]){
    if(!row.data.inventory?.enabled){
      // Workbooks exported before tracking was turned off contain physical counts.
      // Match them against this book. A stale count cannot undo sales or manual adjustments.
      if(source.some(p=>p.stockBasis==="physical")){
        const rows=stockRows(row.data);
        for(const [i,p] of products.entries()){
          if(source[i].stockBasis!=="physical")continue;
          const current=rows.find(x=>same(p,x));
          if(!current || (!row.data.inventory && !current.sold))continue;
          if(p.limit!==current.onHand)throw new Fault(409,"shop_prices_locked");
          p.limit=current.limit;
        }
      }
      return;
    }
    const current=row.data.book.shop.products;
    for(const p of current){
      const next=products.find(x=>same(x,p));
      if(!next)invalid();
      next.limit=p.limit;
    }
    const additions=products.filter(p=>!current.some(x=>same(x,p)));
    if(additions.length)log(row,"opening",additions.map(({name,unit,limit})=>({name,unit,count:limit})));
  }
  function carry(row,b){
    if(!row.data.inventory?.enabled)return b.shop;
    if(b.carryStock!==true || b.shop!==undefined)invalid();
    const shop=structuredClone(row.data.book.shop);
    const rows=stockRows(row.data);
    for(const p of shop.products)p.limit=rows.find(r=>r.name===p.name).available;
    return shop;
  }
  const archived=a=>({owner:a.owner,slot:a.slot,data:{ledgerId:a.book,inventory:{enabled:false}}});
  function offlineSale(a,o){
    const row=archived(a);
    const last=view(row).entries[0];
    if(last && last.type!=="closing"){
      row.data.inventory.enabled=true;
      delivered(row,o);
    }
  }
  return {view,change,catalog,delivered,writeOff,carry,offlineSale,history:(a,before)=>view(archived(a),before)};
}
