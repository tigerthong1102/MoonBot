import {Buffer} from "node:buffer";
import {businessBooks} from "../../../apps/ai-pilot/zalo-finance.mjs";
import {newOrderBook,receiveOrder,confirmation,stepOrder,settle} from "../../../shared/zalo-orders.ts";
import {trades,catalogFor} from "../zalo-vn-scenarios.mjs";

import {database} from "../../../apps/ai-pilot/zalo-edge/database.mjs";

export function testBooks(storage,key){
  const db=database(storage.sql);
  db.exec("CREATE TABLE IF NOT EXISTS account_deletions (owner TEXT PRIMARY KEY);"+
    "CREATE TABLE IF NOT EXISTS verified_events (n INTEGER PRIMARY KEY);");
  const books=businessBooks({ledger:{db},settings:{zaloShop:{key:Buffer.from(key)}}});
  const row={owner:"qa",slot:"main",data:{name:"Quầy thử"}};
  const existing=db.prepare("SELECT book FROM zalo_ledgers WHERE owner=? AND slot=?").get(row.owner,row.slot);
  if(existing)row.data.ledgerId=existing.book;
  else books.create(row);
  function add(n){
    if(db.prepare("SELECT 1 FROM verified_events WHERE n=?").get(n))return false;
    const trade=trades[(n-1)%trades.length];
    const book=newOrderBook(catalogFor(trade));
    book.sequence=n-1;
    const at=Date.now(),sender=String(n);
    const text=trade[4]+(n%3===1?" tự lấy":" giao 12 Lê Lợi, Quận 1");
    const order=receiveOrder(book,{id:"first",sender,customer:"Khách mẫu",at,text});
    if(order?.phase!=="quote")throw Error("quote");
    receiveOrder(book,{id:"second",sender,customer:"Khách mẫu",at:at+1,text:confirmation(order)});
    if(!stepOrder(book,order.id,order.revision,"ready")||!stepOrder(book,order.id,order.revision,"delivered"))
      throw Error("delivery");
    books.record(row,order,at);
    if(n%2===0){
      if(!settle(book,order,order.total))throw Error("collect");
      books.record(row,order,at);
    }
    db.prepare("INSERT INTO verified_events VALUES(?)").run(n);
    return true;
  }
  return ({start,count})=>storage.transactionSync(()=>{
    let added=0;
    for(let n=start;n<start+count;n++)if(add(n))added++;
    const {totals}=books.report(row.owner,"all","summary");
    return {added,totals};
  });
}
