import { randomUUID } from "node:crypto";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup,DatabaseSync } from "node:sqlite";
import { expect,it,onTestFinished } from "vitest";

function transaction(db,work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result=work();
    if(result?.then) throw new Error("async_work");
    db.exec("COMMIT");
    return result;
  } catch(error) {
    if(db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function requireState(condition,error="closed") {
  if(!condition) throw new Error(error);
}

const uuid=value=>typeof value==="string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

function epochSource(db,deployment) {
  function read() {
    const rows=db.prepare("SELECT * FROM authority").all();
    const row=rows[0];
    requireState(rows.length===1 && row.deployment===deployment &&
      Number.isSafeInteger(row.revision) && row.revision>0 &&
      uuid(row.epoch) && (uuid(row.nonce) || (row.phase==="closed" && row.nonce===null)) &&
      ["open","closed"].includes(row.phase));
    return row;
  }
  function exclusive(work) {
    return transaction(db,()=>work(read()));
  }
  function close(expected) {
    return exclusive(row=>{
      requireState(row.phase==="open" && row.epoch===expected && row.revision<Number.MAX_SAFE_INTEGER);
      const epoch=randomUUID();
      db.prepare("UPDATE authority SET epoch=?,revision=revision+1,phase='closed',nonce=NULL").run(epoch);
      return epoch;
    });
  }
  function marker(local,row) {
    const rows=local.prepare("SELECT * FROM marker").all();
    requireState(rows.length===1 && rows[0].deployment===deployment && rows[0].epoch===row.epoch &&
      uuid(row.nonce) && rows[0].nonce===row.nonce);
  }
  function stage(local,expected,verify) {
    exclusive(row=>{
      requireState(row.phase==="closed" && row.epoch===expected && row.nonce===null);
      const nonce=randomUUID();
      transaction(local,()=>{
        requireState(local.prepare("UPDATE marker SET epoch=?,nonce=? WHERE deployment=?")
          .run(expected,nonce,deployment).changes===1);
        requireState(verify()===true);
        marker(local,{...row,nonce});
      });
      requireState(db.prepare("UPDATE authority SET nonce=? WHERE phase='closed' AND epoch=? AND nonce IS NULL")
        .run(nonce,expected).changes===1);
    });
  }
  function reopen(local,expected) {
    exclusive(row=>{
      requireState(row.phase==="closed" && row.epoch===expected);
      marker(local,row);
      db.prepare("UPDATE authority SET phase='open'").run();
    });
  }
  function worker(local,bootEpoch) {
    function guarded(work) {
      return exclusive(row=>{
        requireState(row.phase==="open" && row.epoch===bootEpoch);
        return transaction(local,()=>{
          marker(local,row);
          return work(row.epoch);
        });
      });
    }
    function login(owner) {
      return guarded(epoch=>{
        const token=randomUUID();
        local.prepare("INSERT INTO sessions VALUES(?,?,?)").run(token,owner,epoch);
        return token;
      });
    }
    function authorized(token,work) {
      return guarded(epoch=>{
        const session=local.prepare("SELECT * FROM sessions WHERE token=?").get(token);
        requireState(session?.epoch===epoch,"signed_out");
        const owner=session.owner;
        const {generation}=local.prepare("SELECT generation FROM history WHERE owner=?").get(owner);
        return work({owner,epoch,generation});
      });
    }
    const scope=token=>authorized(token,current=>current);
    function erase(token,confirmation) {
      return authorized(token,current=>{
        requireState(confirmation?.owner===current.owner && confirmation.epoch===current.epoch &&
          Number.isSafeInteger(confirmation.generation) && confirmation.generation>=0 &&
          confirmation.generation<=current.generation,"stale_confirmation");
        if(confirmation.generation<current.generation) return current.generation;
        local.prepare("UPDATE history SET turns=0,generation=generation+1 WHERE owner=?").run(current.owner);
        return current.generation+1;
      });
    }
    async function afterIssuer(token,confirmation,verify) {
      scope(token);
      requireState((await verify())===true,"signed_out");
      return erase(token,confirmation);
    }
    return {login,scope,erase,afterIssuer};
  }
  return {close,stage,reopen,worker};
}

async function fixture() {
  const root=mkdtempSync(join(tmpdir(),"restore-epoch-")),connections=[];
  onTestFinished(()=>{
    for(const db of connections) if(db.isOpen) db.close();
    rmSync(root,{recursive:true,force:true});
  });
  function open(name) {
    const db=new DatabaseSync(join(root,name));
    connections.push(db);
    return db;
  }
  const deployment=randomUUID(),epoch=randomUUID(),nonce=randomUUID();
  const external=open("authority"),live=open("ledger");
  external.exec("CREATE TABLE authority(deployment TEXT,revision INTEGER,epoch TEXT,phase TEXT,nonce TEXT)");
  external.prepare("INSERT INTO authority VALUES(?,1,?,'open',?)").run(deployment,epoch,nonce);
  live.exec(`CREATE TABLE marker(deployment TEXT,epoch TEXT,nonce TEXT);
    CREATE TABLE sessions(token TEXT PRIMARY KEY,owner TEXT,epoch TEXT);
    CREATE TABLE history(owner TEXT PRIMARY KEY,generation INTEGER,turns INTEGER);
    INSERT INTO history VALUES('alice',0,2),('bob',0,1)`);
  live.prepare("INSERT INTO marker VALUES(?,?,?)").run(deployment,epoch,nonce);
  const source=epochSource(external,deployment),old=source.worker(live,epoch);
  const token=old.login("alice"),confirmation=old.scope(token);
  await backup(live,join(root,"snapshot"));
  const snapshot=open("snapshot");
  const history=()=>snapshot.prepare("SELECT * FROM history ORDER BY owner").all();
  return {deployment,epoch,external,live,source,old,token,confirmation,snapshot,history,open};
}

it("keeps ingress closed across interrupted staging, then rejects restored sessions and stale erase even after login",async()=>{
  const f=await fixture();
  expect(f.snapshot.prepare("SELECT name FROM sqlite_schema WHERE name='authority'").get()).toBeUndefined();
  f.old.erase(f.token,f.confirmation);
  f.live.exec("DELETE FROM sessions");
  const next=f.source.close(f.epoch);
  const worker=f.source.worker(f.snapshot,next);
  expect(()=>worker.login("alice")).toThrow("closed");
  expect(()=>f.old.scope(f.token)).toThrow("closed");
  expect(()=>f.source.stage(f.snapshot,next,()=>{throw new Error("interrupted");})).toThrow("interrupted");
  expect(f.snapshot.prepare("SELECT epoch FROM marker").get().epoch).toBe(f.epoch);
  f.external.close();
  const restarted=epochSource(f.open("authority"),f.deployment);
  expect(()=>restarted.reopen(f.snapshot,next)).toThrow("closed");
  expect(()=>restarted.stage(f.snapshot,next,async()=>true)).toThrow("closed");
  restarted.stage(f.snapshot,next,()=>true);
  const current=restarted.worker(f.snapshot,next);
  expect(()=>current.login("alice")).toThrow("closed");
  expect(()=>restarted.reopen(f.snapshot,f.epoch)).toThrow("closed");
  restarted.reopen(f.snapshot,next);
  expect(()=>restarted.worker(f.live,next).login("alice")).toThrow("closed");
  expect(()=>restarted.worker(f.snapshot,f.epoch).login("alice")).toThrow("closed");
  expect(()=>current.scope(f.token)).toThrow("signed_out");
  const fresh=current.login("alice"),scope=current.scope(fresh);
  expect(scope).toEqual({...f.confirmation,epoch:next});
  const before=f.history();
  for(const stale of [f.confirmation,{owner:"alice",generation:0},{...scope,owner:"bob"}])
    expect(()=>current.erase(fresh,stale)).toThrow("stale_confirmation");
  expect(f.history()).toEqual(before);
  expect(current.erase(fresh,scope)).toBe(1);
  f.snapshot.exec("UPDATE history SET turns=1 WHERE owner='alice'");
  expect(current.erase(fresh,scope)).toBe(1);
  expect(f.history().map(r=>r.turns)).toEqual([1,1]);
  const newer=restarted.close(next);
  expect(newer).not.toBe(next);
  expect(()=>restarted.reopen(f.snapshot,next)).toThrow("closed");
  expect(()=>current.erase(fresh,{...scope,generation:1})).toThrow("closed");
});

it("rechecks after issuer work",async()=>{
  const f=await fixture(),peer=epochSource(f.open("authority"),f.deployment);
  const second=peer.worker(f.live,f.epoch);
  const pending=second.afterIssuer(f.token,f.confirmation,async()=>{
    f.source.close(f.epoch);
    return true;
  });
  await expect(pending).rejects.toThrow("closed");
  expect(f.live.prepare("SELECT turns FROM history WHERE owner='alice'").get().turns).toBe(2);
});

it.each(["unavailable","busy","missing","malformed","foreign"])("never uses cached authority on %s",async failure=>{
  const f=await fixture(),worker=f.source.worker(f.snapshot,f.epoch);
  expect(worker.scope(f.token)).toEqual(f.confirmation);
  const before=f.history();
  if(failure==="unavailable") f.external.close();
  if(failure==="busy") f.open("authority").exec("BEGIN IMMEDIATE");
  if(failure==="missing") f.external.exec("DELETE FROM authority");
  if(failure==="malformed") f.external.exec("UPDATE authority SET epoch='invalid'");
  if(failure==="foreign") f.external.exec("UPDATE authority SET deployment='different'");
  expect(()=>worker.login("alice")).toThrow();
  expect(()=>worker.scope(f.token)).toThrow();
  expect(()=>worker.erase(f.token,f.confirmation)).toThrow();
  expect(f.history()).toEqual(before);
});

it("prevents a competing close from interleaving with the local erase in this lock model",async()=>{
  const f=await fixture(),peer=epochSource(f.open("authority"),f.deployment);
  let blocked=false;
  f.live.function("compete",()=>{
    try { peer.close(f.epoch); }
    catch(error) { blocked=error.errcode===5; }
    return 0;
  });
  f.live.exec("CREATE TEMP TRIGGER compete_on_write BEFORE UPDATE ON history BEGIN SELECT compete(); END");
  expect(f.old.erase(f.token,f.confirmation)).toBe(1);
  expect(blocked).toBe(true);
  peer.close(f.epoch);
  expect(()=>f.old.scope(f.token)).toThrow("closed");
});

it("exposes the limit when the ledger is silently rewound without closing and advancing the external epoch",async()=>{
  const f=await fixture();
  f.live.exec("DELETE FROM sessions");
  expect(()=>f.old.scope(f.token)).toThrow("signed_out");
  const unannounced=f.source.worker(f.snapshot,f.epoch);
  expect(unannounced.scope(f.token)).toEqual(f.confirmation);
});

it("never opens an unverified copy sharing the target epoch, even after another copy passes",async()=>{
  const f=await fixture(),next=f.source.close(f.epoch);
  f.snapshot.prepare("UPDATE marker SET epoch=?").run(next);
  expect(()=>f.source.stage(f.snapshot,next,()=>false)).toThrow("closed");
  expect(()=>f.source.reopen(f.snapshot,next)).toThrow("closed");
  f.source.stage(f.live,next,()=>true);
  expect(()=>f.source.reopen(f.snapshot,next)).toThrow("closed");
  f.source.reopen(f.live,next);
  expect(()=>f.source.worker(f.snapshot,next).login("alice")).toThrow("closed");
  expect(f.source.worker(f.live,next).login("alice")).toBeTruthy();
});

it.each([{verified:false},"true",1,false,null])("rejects non-affirmative issuer output %j before erase",async result=>{
  const f=await fixture(),worker=f.source.worker(f.snapshot,f.epoch),before=f.history();
  await expect(worker.afterIssuer(f.token,f.confirmation,async()=>result)).rejects.toThrow("signed_out");
  expect(f.history()).toEqual(before);
  expect(await worker.afterIssuer(f.token,f.confirmation,async()=>true)).toBe(1);
});

it("requires fresh verification if the local marker commits but the authority write fails",async()=>{
  const f=await fixture(),next=f.source.close(f.epoch);
  f.external.exec("CREATE TEMP TRIGGER reject_stage BEFORE UPDATE ON authority BEGIN SELECT RAISE(ABORT,'interrupted'); END");
  expect(()=>f.source.stage(f.snapshot,next,()=>true)).toThrow("interrupted");
  const local=f.snapshot.prepare("SELECT epoch,nonce FROM marker").get();
  expect(local.epoch).toBe(next);
  f.external.close();
  const restarted=epochSource(f.open("authority"),f.deployment);
  expect(()=>restarted.reopen(f.snapshot,next)).toThrow("closed");
  restarted.stage(f.snapshot,next,()=>true);
  expect(f.snapshot.prepare("SELECT nonce FROM marker").get().nonce).not.toBe(local.nonce);
  expect(()=>restarted.stage(f.live,next,()=>true)).toThrow("closed");
  restarted.reopen(f.snapshot,next);
  expect(restarted.worker(f.snapshot,next).login("alice")).toBeTruthy();
});
