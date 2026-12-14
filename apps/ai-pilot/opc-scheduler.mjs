import { affectedSchedule } from "./schedule-session.mjs";
import {Fault} from "./ledger.mjs";

export function companySchedules(ledger,company,issuer,enabled,generation) {
  const {db}=ledger;
  db.exec(`CREATE TABLE IF NOT EXISTS opc_authorizations(
    owner TEXT NOT NULL, company TEXT NOT NULL, schedule TEXT NOT NULL,
    proof TEXT NOT NULL, expires INTEGER NOT NULL, generation INTEGER NOT NULL, retry INTEGER NOT NULL,
    PRIMARY KEY(owner,company));
    CREATE TRIGGER IF NOT EXISTS opc_drop_authorization AFTER DELETE ON opc_companies BEGIN
      DELETE FROM opc_authorizations WHERE owner=OLD.owner AND company=OLD.id;
    END;`);
  ledger.tx(()=>{
    if (!db.prepare("PRAGMA table_info(opc_authorizations)").all().some(column=>column.name==="issuerBinding"))
      db.exec("ALTER TABLE opc_authorizations ADD COLUMN issuerBinding TEXT");
  });
  const pause=db.prepare(`UPDATE opc_companies SET state=json_set(state,'$.schedule.inactive',json('true')), revision=revision+1
    WHERE owner=? AND id=? AND json_extract(state,'$.schedule.id')=?`);
  const remove=db.prepare("DELETE FROM opc_authorizations WHERE owner=? AND company=?");
  const select=db.prepare(`SELECT a.*,c.revision,json_extract(c.state,'$.schedule.nextAt') due
    FROM opc_authorizations a JOIN opc_companies c ON a.owner=c.owner AND a.company=c.id
    WHERE a.retry<=? AND (a.expires<=? OR (json_extract(c.state,'$.paused')=0 AND due<=?))
    ORDER BY retry,due,a.owner,a.company LIMIT 1`);
  const same=db.prepare(`SELECT 1 FROM opc_authorizations a JOIN opc_companies c
    ON c.owner=a.owner AND c.id=a.company WHERE a.owner=? AND a.company=? AND a.schedule=?
    AND a.generation=? AND c.revision=? AND a.retry=? AND a.retry>? AND json_extract(c.state,'$.schedule.id')=a.schedule`);
  function bind(owner,result,proof,binding=null) {
    if (!db.isTransaction || !proof?.proof || proof.expiresAt<=result.schedule.nextAt)
      throw new Fault(409,"opc_renew");
    db.prepare("INSERT OR REPLACE INTO opc_authorizations(owner,company,schedule,proof,expires,generation,retry,issuerBinding) VALUES (?,?,?,?,?,?,0,?)")
      .run(owner,result.id,result.schedule.id,proof.proof,proof.expiresAt,generation(owner),proof.afterLogout ? "account" : binding);
  }
  async function tick(stopped=()=>false) {
    const now=Date.now(),claim=now+60000;
    const row=ledger.tx(()=>{
      const item=select.get(now,now,now);
      if (item) db.prepare("UPDATE opc_authorizations SET retry=? WHERE owner=? AND company=?")
        .run(claim,item.owner,item.company);
      return item;
    });
    if (!row) return false;
    const {owner,company:id,schedule,revision,proof,expires}=row;
    const allowed=()=>expires>Date.now() && enabled(owner);
    const current=()=>same.get(owner,id,schedule,generation(owner),revision,claim,Date.now());
    let valid=false;
    try {
      if (allowed()) valid=await issuer.check(proof,owner);
    } catch (error) {
      if (!(error instanceof Fault) || error.status!==401) return true;
    }
    if (stopped()) return false;
    ledger.tx(()=>{
      if (!current()) return;
      if (!valid || !allowed()) {
        remove.run(owner,id);
        pause.run(owner,id,schedule);
        return;
      }
      company(owner,{action:"visit",id},{occurrence:{schedule,due:row.due}});
      db.prepare("UPDATE opc_authorizations SET retry=0 WHERE owner=? AND company=?").run(owner,id);
    });
    return true;
  }
  function revoke(owner,scope) {
    if (!db.isTransaction) throw new Error("Expected transaction");
    for (const row of db.prepare("SELECT * FROM opc_authorizations WHERE owner=?").all(owner)) {
      if (affectedSchedule(owner,scope,row.issuerBinding,row.proof)) {
        pause.run(owner,row.company,row.schedule);
        remove.run(owner,row.company);
      }
    }
    db.prepare("UPDATE opc_authorizations SET generation=? WHERE owner=?").run(generation(owner),owner);
  }
  return {tick,bind,revoke,remove:(owner,id)=>remove.run(owner,id)};
}
