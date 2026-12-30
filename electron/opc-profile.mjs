import {createHash,randomBytes,randomUUID,scrypt} from "node:crypto";
import {promisify} from "node:util";
import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {seal,open} from "../apps/ai-pilot/mobile-sessions.mjs";
import {Fault} from "../apps/ai-pilot/ledger.mjs";

const derive=promisify(scrypt);
const tables=["opc_versions","opc_companies","opc_outcomes","opc_local_usage","opc_registrations","opc_work_links","opc_memory","opc_memory_links","opc_memory_files"];
const failure=()=>new Fault(409,"opc_locked");

// The company store runs in memory. Only one authenticated snapshot per profile reaches disk.
export async function unlockProfile(directory,{name,passphrase,create,backup},closed,start) {
  if (typeof name!=="string" || !name.trim() || name.length>100 || typeof create!=="boolean" ||
      typeof passphrase!=="string" || passphrase.trim().length<12 || passphrase.length>512) throw failure();
  const id=createHash("sha256").update(name.trim().normalize("NFC")).digest("hex");
  const disk=new DatabaseSync(join(directory,"profiles.sqlite"));
  let key,store;
  try {
    disk.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY,salt BLOB NOT NULL,version INTEGER NOT NULL,data BLOB NOT NULL)`);
    const read=disk.prepare("SELECT salt,version,data FROM profiles WHERE id=?");
    const existing=read.get(id);
    if (create===Boolean(existing)) throw failure();
    let row=existing, format="opc-private-v2";
    if (backup!==undefined) {
      if (!create || typeof backup!=="string" || backup.length>24000000) throw failure();
      const record=JSON.parse(backup);
      if (!["opc-private-v1","opc-private-v2"].includes(record.format) || !Number.isSafeInteger(record.version) || record.version<1) throw failure();
      format=record.format;
      row={version:record.version,salt:Buffer.from(record.salt,"base64"),data:Buffer.from(record.data,"base64")};
      if (row.salt.length!==32 || row.data.length<28) throw failure();
    }
    const salt=row?.salt ?? randomBytes(32);
    key=await derive(passphrase,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
    if (closed()) throw failure();
    let version=existing?.version ?? 0;
    const check=disk.prepare("SELECT version FROM profiles WHERE id=?");
    function current(){
      if (closed() || (check.get(id)?.version ?? 0)!==version) throw new Fault(409,"opc_changed");
    }
    current();
    const scope=(n,kind)=>(kind==="opc-private-v1" ? "company-profile-v1/" : "company-profile-v2/")+id+"/"+n;
    function readSnapshot() {
      if (!row) return {owner:randomUUID(),tables:{}};
      let plain;
      try {
        plain=open(key,scope(row.version,format),row.data);
      } catch (error) {
        if (backup!==undefined) throw error;
        format="opc-private-v1";
        plain=open(key,scope(row.version,format),row.data);
      }
      return JSON.parse(plain);
    }
    const snapshot=readSnapshot();
    const owner=snapshot.owner;
    function commit(db) {
      const records=Object.fromEntries(tables.map(table=>[table,db.prepare("SELECT * FROM "+table).all()]));
      const encoded=JSON.stringify({owner,tables:records});
      if (Buffer.byteLength(encoded)>16*1024*1024) throw new Fault(409,"opc_limit");
      const data=seal(key,scope(version+1,"opc-private-v2"),encoded);
      if (!version) disk.prepare("INSERT INTO profiles VALUES (?,?,1,?)").run(id,salt,data);
      else if (!disk.prepare("UPDATE profiles SET version=version+1,data=? WHERE id=? AND version=?")
        .run(data,id,version).changes) throw new Fault(409,"opc_changed");
      version++;
      format="opc-private-v2";
    }
    store=start(owner,commit,db=>{
      for (const table of tables) {
        const columns=db.prepare("PRAGMA table_info("+table+")").all().map(c=>c.name);
        const insert=db.prepare("INSERT INTO "+table+" VALUES("+columns.map(()=>"?").join(",")+")");
        for (const record of snapshot.tables[table] ?? []) {
          if (record.owner!==owner) throw failure();
          insert.run(...columns.map(c=>record[c]));
        }
      }
      if (backup!==undefined) {
        for (const {id:company,state} of db.prepare("SELECT id,state FROM opc_companies WHERE owner=?").all(owner)) {
          const value=JSON.parse(state);
          if (value.objective && !["accepted","rejected"].includes(value.objective.status)) {
            value.objective.status="stopped";
            for (const call of value.objective.calls) if (call.status==="running") call.status="unknown";
          }
          delete value.schedule;
          delete value.plan;
          value.paused=true;
          if (!value.profile.revoked) value.profile.updatedAt=0;
          for (const task of value.tasks) if (task.status==="review") task.verifiedAt=0;
          db.prepare("UPDATE opc_companies SET state=?,revision=revision+1 WHERE owner=? AND id=?")
            .run(JSON.stringify(value),owner,company);
        }
      }
      if (create) commit(db);
    },current);
    return {work:store.work,run(body){
      if (body.action!=="backup") return store.run(body);
      const saved=read.get(id);
      if (saved?.version!==version) return {error:"opc_changed"};
      return {data:JSON.stringify({format,version,
        salt:Buffer.from(salt).toString("base64"),data:Buffer.from(saved.data).toString("base64")})};
    },close(){store.close();key.fill(0);disk.close();}};
  } catch (error) {
    store?.close();
    key?.fill(0);
    disk.close();
    throw error;
  }
}
