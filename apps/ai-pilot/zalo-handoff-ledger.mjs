import {Fault} from "./fault.mjs";

export function handoffLedger(ledger,pack,unpack,receiptKey){
  const {db}=ledger;
  db.exec("CREATE TABLE IF NOT EXISTS zalo_handoff_log(seq INTEGER PRIMARY KEY AUTOINCREMENT,"+
    "book TEXT NOT NULL REFERENCES zalo_ledgers(book) ON DELETE CASCADE,bill TEXT NOT NULL,kind TEXT NOT NULL,"+
    "at INTEGER NOT NULL,until INTEGER,content BLOB NOT NULL);"+
    "CREATE INDEX IF NOT EXISTS zalo_handoff_period ON zalo_handoff_log(book,at);"+
    "CREATE INDEX IF NOT EXISTS zalo_handoff_open ON zalo_handoff_log(book,bill,kind) WHERE until IS NULL;"+
    "CREATE INDEX IF NOT EXISTS zalo_transfer_at ON zalo_handoff_log(book,bill,at) WHERE kind='transfer';"+
    "CREATE TRIGGER IF NOT EXISTS supersede_zalo_handoff AFTER INSERT ON zalo_handoff_log BEGIN "+
    "UPDATE zalo_handoff_log SET until=NEW.at WHERE book=NEW.book AND bill=NEW.bill AND kind=NEW.kind AND until IS NULL AND seq<>NEW.seq; END;");
  const insert=db.prepare("INSERT INTO zalo_handoff_log(seq,book,bill,kind,at,content) VALUES(?,?,?,?,?,?)");
  const latest=db.prepare("SELECT * FROM zalo_handoff_log WHERE book=? AND bill=? AND kind=? AND until IS NULL");
  const period=db.prepare("SELECT h.*,e.closed FROM zalo_handoff_log h LEFT JOIN zalo_entries e "+
    "ON h.until IS NULL AND e.book=h.book AND e.bill=h.bill AND e.until IS NULL "+
    "WHERE h.book=? AND h.at>=? AND h.at<? AND (h.until IS NULL OR h.until>=?) AND h.seq<? ORDER BY h.seq DESC LIMIT 51");
  const read=(a,r)=>unpack(a,["handoff",r.bill,r.kind,r.at],r.content);
  function indexReceipts(){
    db.exec("CREATE TABLE IF NOT EXISTS zalo_retail_receipts(tag TEXT PRIMARY KEY,"+
      "book TEXT NOT NULL REFERENCES zalo_ledgers(book) ON DELETE CASCADE)");
    const prior=db.prepare("SELECT h.*,l.owner,l.slot FROM zalo_handoff_log h JOIN zalo_ledgers l ON l.book=h.book "+
      "WHERE h.kind='transfer' AND h.until IS NULL").iterate();
    for(const row of prior)remember(row,read(row,row));
  }
  if(!db.prepare("PRAGMA table_info(zalo_retail_receipts)").all().length){
    if(ledger.tx)ledger.tx(indexReceipts);
    else indexReceipts();
  }
  const known=db.prepare("SELECT 1 FROM zalo_retail_receipts WHERE tag=?");
  const hasReceipt=(...fields)=>!!known.get(receiptKey(...fields));
  function remember(a,value){
    if(value?.remote && value.destination?.store)
      db.prepare("INSERT OR IGNORE INTO zalo_retail_receipts(tag,book) VALUES(?,?)")
        .run(receiptKey(a.owner,value.provider,value.destination.store,value.remote),a.book);
  }
  function append(a,id,kind,value,at,seq=null){
    insert.run(seq,a.book,id,kind,at,pack(a,["handoff",id,kind,at],value));
    if(kind==="transfer")remember(a,value);
  }
  const legacyColumns=db.prepare("PRAGMA table_info(zalo_handoffs)");
  function migrate(){
    if(!legacyColumns.all().length)return;
    const old=db.prepare("SELECT max(seq) AS seq FROM zalo_handoffs").get().seq??0;
    const current=db.prepare("SELECT max(seq) AS seq FROM zalo_handoff_log").get().seq??0;
    let seq=Math.max(old,current);
    const legacy=db.prepare("SELECT h.bill,h.at,h.content,l.book,l.owner,l.slot FROM zalo_handoffs h "+
      "JOIN zalo_ledgers l ON l.book=h.book ORDER BY h.seq").iterate();
    for(const row of legacy){
      const receipt=unpack(row,["handoff",row.bill,row.at],row.content);
      for(const kind of ["printState","transfer"]){
        if(receipt[kind]!==undefined && !latest.get(row.book,row.bill,kind))
          append(row,row.bill,kind,receipt[kind],row.at,++seq);
      }
    }
    db.exec("DROP TABLE zalo_handoffs");
  }
  if(legacyColumns.all().length){
    if(ledger.tx)ledger.tx(migrate);
    else migrate();
  }
  function get(a,id,kind){
    const row=latest.get(a.book,id,kind);
    return row && {value:read(a,row),at:row.at,version:row.seq};
  }
  function save(a,id,kind,value,at){
    if(value===undefined)return;
    const previous=get(a,id,kind);
    if(kind==="transfer" && value.state!=="skipped" && previous && previous.value.state!=="skipped"){
      // Older transfers may have been sent with only the order ID.
      value={...value,shopCode:previous.value.shopCode};
    }
    if(previous){
      if(JSON.stringify(previous.value)===JSON.stringify(value))return;
      if(at<previous.at)throw new Fault(409,"shop_clock_changed");
    }
    append(a,id,kind,value,at);
  }
  function rows(a,p,before){
    return period.all(a.book,p.start,p.end,p.end,before??Number.MAX_SAFE_INTEGER).map(row=>({
      id:row.bill,[row.kind]:read(a,row),at:row.at,version:row.seq,
      ...(row.until!==null?{historical:true}:{}),...(row.closed!==null?{closed:true}:{})}));
  }
  const transfers=db.prepare("SELECT h.* FROM json_each(?) ids CROSS JOIN zalo_handoff_log h "+
    "WHERE h.book=? AND h.bill=ids.value AND h.kind='transfer' AND h.at<? AND (h.until IS NULL OR h.until>=?)");
  function attachTransferCodes(a,end,pending){
    if(!pending.size)return;
    for(const row of transfers.iterate(JSON.stringify([...pending.keys()]),a.book,end,end)){
      const transfer=read(a,row);
      if(transfer.state!=="skipped" && transfer.shopCode)pending.get(row.bill).transferShopCode=transfer.shopCode;
    }
  }
  const version=db.prepare("SELECT max(seq) AS stamp FROM zalo_handoff_log WHERE book=?");
  return {get,save,rows,attachTransferCodes,hasReceipt,stamp:book=>version.get(book).stamp};
}
