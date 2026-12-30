import {careStore} from "./zalo-care-store.mjs";
import {replyOptions} from "./zalo-reply-options.mjs";
import {ownerCheck} from "./zalo-complaints.mjs";
import {verificationHint} from "./zalo-work.mjs";
import {answerFor} from "./zalo-knowledge.mjs";
import {digest} from "./ledger-digest.mjs";
import {open,seal} from "./ledger-seal.mjs";

const size=32;
const contact=(row,customer)=>digest(JSON.stringify([row.endpoint,customer]));
const context=(row,id)=>JSON.stringify(["zalo-ticket-v1",row.owner,row.slot,row.bot,row.endpoint,id]);

// One sealed conversation per private chat. A busy inbox must not enlarge every
// update of the shop row or expose a sender identifier in a sync response.
export function ticketStore(db,key,clock){
  db.exec("CREATE TABLE IF NOT EXISTS zalo_tickets("+
    "endpoint TEXT NOT NULL REFERENCES zalo_shops(endpoint) ON DELETE CASCADE,"+
    "peer TEXT NOT NULL,id TEXT NOT NULL,done INTEGER NOT NULL,updated INTEGER NOT NULL,"+
    "expires INTEGER NOT NULL,content BLOB NOT NULL,PRIMARY KEY(endpoint,peer),UNIQUE(endpoint,id));"+
    "CREATE TABLE IF NOT EXISTS zalo_ticket_alerts(endpoint TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(endpoint,id),"+
    "FOREIGN KEY(endpoint,id) REFERENCES zalo_tickets(endpoint,id) ON DELETE CASCADE);"+
    "CREATE INDEX IF NOT EXISTS zalo_ticket_feed ON zalo_tickets(endpoint,done,updated DESC,id);");
  const decode=(row,record)=>record&&JSON.parse(open(key,context(row,record.id),record.content));
  function put(row,item){
    if(item.state==="closed")item.closedThrough=item.version;
    const peer=contact(row,item.customer);
    const grant=row.data.grants?.[peer];
    if(grant?.state!=="allowed"||grant.expires<=clock())return;
    db.prepare("INSERT INTO zalo_tickets(endpoint,peer,id,done,updated,expires,content) VALUES(?,?,?,?,?,?,?) "+
      "ON CONFLICT(endpoint,peer) DO UPDATE SET id=excluded.id,done=excluded.done,updated=excluded.updated,expires=excluded.expires,content=excluded.content")
      .run(row.endpoint,peer,item.id,Number(item.state==="closed"),item.updated,grant.expires,seal(key,context(row,item.id),JSON.stringify(item)));
    if(item.state==="open")db.prepare("INSERT OR IGNORE INTO zalo_ticket_alerts(endpoint,id) VALUES(?,?)").run(row.endpoint,item.id);
    else db.prepare("DELETE FROM zalo_ticket_alerts WHERE endpoint=? AND id=?").run(row.endpoint,item.id);
  }
  const find=(row,customer)=>decode(row,db.prepare("SELECT id,content FROM zalo_tickets WHERE endpoint=? AND peer=? AND expires>?")
    .get(row.endpoint,contact(row,customer),clock()));
  const care=careStore(db,key,clock,put,find);
  function attention(row){
    return db.prepare("SELECT t.id,count(*) OVER() AS n FROM zalo_ticket_alerts a JOIN zalo_tickets t "+
      "ON t.endpoint=a.endpoint AND t.id=a.id WHERE t.endpoint=? AND t.done=0 AND t.expires>? ORDER BY t.updated DESC,t.id LIMIT 1")
      .get(row.endpoint,clock());
  }
  function page(row,requested,delivery,focusTicket){
    const now=clock();
    const {n,closed}=db.prepare("SELECT count(*) n,coalesce(sum(done),0) closed FROM zalo_tickets WHERE endpoint=? AND expires>?").get(row.endpoint,now);
    const pages=Math.max(1,Math.ceil(n/size));
    if(pages>1 && typeof focusTicket==="string" && /^YC-[a-z0-9-]{1,64}$/i.test(focusTicket)){
      const pos=db.prepare("SELECT rank FROM (SELECT t.id,row_number() OVER(ORDER BY t.done,a.id IS NULL,t.updated DESC,t.id) AS rank "+
        "FROM zalo_tickets t LEFT JOIN zalo_ticket_alerts a ON t.endpoint=a.endpoint AND t.id=a.id "+
        "WHERE t.endpoint=? AND t.expires>?) WHERE id=?").get(row.endpoint,now,focusTicket);
      if(pos)requested=Math.floor((pos.rank-1)/size);
    }
    const index=Number.isSafeInteger(requested)?Math.max(0,Math.min(requested,pages-1)):0;
    const records=db.prepare("SELECT t.id,t.content FROM zalo_tickets t LEFT JOIN zalo_ticket_alerts a ON t.endpoint=a.endpoint AND t.id=a.id "+
      "WHERE t.endpoint=? AND t.expires>? ORDER BY t.done,a.id IS NULL,t.updated DESC,t.id LIMIT ? OFFSET ?")
      .all(row.endpoint,now,size,index*size);
    const tickets=records.map(record=>{
      const source=decode(row,record);
      const review=ownerCheck(source,row.data.book);
      const hint=source.state!=="closed" && source.messages.filter(m=>m.from==="customer" && !m.resolved)
        .map(m=>verificationHint(m.text)).findLast(Boolean);
      const account=source.state==="closed"?null:care.read(row,source.customer)??null;
      const checks=[review,hint,source.state!=="closed" && care.hint(row,account)].filter(Boolean);
      const check=checks.length?{vi:checks.map(c=>c.vi).join(" "),en:checks.map(c=>c.en).join(" ")}:undefined;
      const {customer:_contact,closedThrough:_closed,stockProfileVersion:_profile,stockReplyVersion:_stock,...item}=source;
      const last=item.messages.findLast(m=>m.from!=="ken");
      const draft=item.state!=="closed" && last?.from==="customer" && answerFor(row.data.answers,last.text,row.data.book.shop.products);
      const suggestions=check?[]:draft?[draft]:replyOptions(item);
      const messages=item.messages.map(({order:_order,recoveredAtPosition:_position,resolved:_resolved,...message})=>message);
      return {...item,version:care.version(row,source,account),messages,...(check?{check}:{}),...(suggestions.length?{suggestions}:{}),delivery:delivery.get(item.id)?.customer};
    });
    return {tickets,ticketPage:index,ticketPages:pages,ticketTotal:n,ticketOpen:n-closed};
  }
  return {put,page,attention,
    find,care,
    byId:(row,id)=>typeof id==="string"?decode(row,db.prepare("SELECT id,content FROM zalo_tickets WHERE endpoint=? AND id=? AND expires>?")
      .get(row.endpoint,id,clock())):undefined,
    forget:(row,customer)=>{
      care.remove(row,customer);
      return db.prepare("DELETE FROM zalo_tickets WHERE endpoint=? AND peer=?").run(row.endpoint,contact(row,customer));
    },
    prune:row=>care.prune(row)+db.prepare("DELETE FROM zalo_tickets WHERE endpoint=? AND expires<=?").run(row.endpoint,clock()).changes,
  };
}
