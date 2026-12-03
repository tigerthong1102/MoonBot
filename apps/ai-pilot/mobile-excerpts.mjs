import { randomUUID } from "node:crypto";
import { digest, Fault } from "./ledger.mjs";

const uuid=/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const changed=()=>new Fault(409,"excerpt_changed");

export function mobileExcerpts(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS mobile_excerpt_sources(
    owner TEXT NOT NULL,turn TEXT NOT NULL,instance TEXT NOT NULL UNIQUE,PRIMARY KEY(owner,turn),
    FOREIGN KEY(owner,turn) REFERENCES mobile_turns(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_excerpts(
    id TEXT PRIMARY KEY,instance TEXT NOT NULL REFERENCES mobile_excerpt_sources(instance) ON DELETE CASCADE,
    part TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,fingerprint TEXT NOT NULL,created INTEGER NOT NULL,
    UNIQUE(instance,part,start,end));
    CREATE TABLE IF NOT EXISTS mobile_excerpt_versions(owner TEXT PRIMARY KEY,revision INTEGER NOT NULL)`);
  const turn=db.prepare("SELECT id,thread,prompt,answer FROM mobile_turns WHERE owner=? AND thread=? AND id=? AND state IN ('complete','limited')");
  const rows=db.prepare(`SELECT e.*,s.turn,t.thread,t.prompt,t.answer,h.title FROM mobile_excerpts e
    JOIN mobile_excerpt_sources s ON e.instance=s.instance JOIN mobile_turns t ON t.owner=s.owner AND t.id=s.turn
    JOIN mobile_threads h ON h.owner=t.owner AND h.id=t.thread WHERE s.owner=? ORDER BY e.created DESC,e.id`);
  const bump=db.prepare("INSERT INTO mobile_excerpt_versions VALUES (?,1) ON CONFLICT(owner) DO UPDATE SET revision=revision+1");
  const revision=owner=>db.prepare("SELECT revision FROM mobile_excerpt_versions WHERE owner=?").get(owner)?.revision ?? 0;

  return function handle(owner,operation,body) {
    const version=revision(owner);
    if (operation==="citation" && !uuid.test(body.id)) throw new Fault(400,"invalid_message");
    if (operation==="list" || operation==="citation") {
      const items=[];
      for (const row of rows.all(owner)) {
        if (operation==="citation" && row.id!==body.id) continue;
        const content=row[row.part];
        if (digest(content)!==row.fingerprint) continue;
        const item={id:row.id,thread:row.thread,turn:row.turn,title:row.title,part:row.part,
          quote:content.slice(row.start,row.end),start:row.start,end:row.end};
        if (operation==="citation") return {...item,content};
        items.push(item);
      }
      if (operation==="citation") throw new Fault(404,"not_found");
      return {revision:version,items};
    }
    if (operation==="forget") {
      if (body.revision!==version) throw changed();
      if (!uuid.test(body.id)) throw new Fault(400,"invalid_message");
      const deleted=db.prepare("DELETE FROM mobile_excerpts WHERE id=? AND instance IN (SELECT instance FROM mobile_excerpt_sources WHERE owner=?)").run(body.id,owner);
      if (deleted.changes) bump.run(owner);
      return {revision:revision(owner)};
    }
    if (!["prepare","save"].includes(operation) || !["prompt","answer"].includes(body.part) || !uuid.test(body.turn) || !uuid.test(body.thread))
      throw new Fault(400,"invalid_message");
    const source=turn.get(owner,body.thread,body.turn);
    if (!source) throw new Fault(404,"not_found");
    const content=source[body.part];
    const fingerprint=digest(content);
    if (operation==="prepare") {
      db.prepare("INSERT OR IGNORE INTO mobile_excerpt_sources VALUES (?,?,?)").run(owner,body.turn,randomUUID());
      const {instance}=db.prepare("SELECT instance FROM mobile_excerpt_sources WHERE owner=? AND turn=?").get(owner,body.turn);
      return {instance,fingerprint,content,revision:version};
    }
    const {start,end}=body;
    if (["content","quote","prompt","answer"].some(key=>Object.hasOwn(body,key))) throw new Fault(400,"invalid_excerpt");
    if (body.consent!=="save-selected-excerpt" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start<0 || end>content.length || end<=start || end-start>2000 || !content.slice(start,end).trim() ||
        !content.slice(start,end).isWellFormed()) throw new Fault(400,"invalid_excerpt");
    if (!uuid.test(body.instance) || fingerprint!==body.fingerprint || !db.prepare("SELECT 1 FROM mobile_excerpt_sources WHERE owner=? AND turn=? AND instance=?").get(owner,body.turn,body.instance)) throw changed();
    const prior=db.prepare("SELECT id FROM mobile_excerpts WHERE instance=? AND part=? AND start=? AND end=?").get(body.instance,body.part,start,end);
    if (prior) return {id:prior.id,revision:version};
    if (version!==body.revision) throw changed();
    if (db.prepare("SELECT count(*) n FROM mobile_excerpts e JOIN mobile_excerpt_sources s USING(instance) WHERE s.owner=?").get(owner).n>=100)
      throw new Fault(409,"excerpt_full");
    const id=randomUUID();
    db.prepare("INSERT INTO mobile_excerpts VALUES (?,?,?,?,?,?,?)").run(id,body.instance,body.part,start,end,fingerprint,Date.now());
    bump.run(owner);
    return {id,revision:revision(owner)};
  };
}
