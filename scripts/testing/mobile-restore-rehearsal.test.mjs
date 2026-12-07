import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync,renameSync,rmSync,writeFileSync } from "node:fs";
import { acquireLedger } from "../../apps/ai-pilot/restore-guard.mjs";
import { join } from "node:path";
import { backup } from "node:sqlite";
import { expect,it } from "vitest";
import { digest,Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { pilotServer } from "../../apps/ai-pilot/server.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

async function request(url,token,path,body) {
  const response=await fetch(url+path,{method:body?"POST":"GET",
    headers:{authorization:"Bearer "+token,"content-type":"application/json"},
    body:body && JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
}

async function readScope(url,{token,threadId}) {
  const result=await request(url,token,"/api/threads/"+threadId+"/messages?limit=1");
  expect(result.status).toBe(200);
  const {account,historyGeneration,threadInstance}=result.body;
  expect(threadInstance).toMatch(/^[0-9a-f-]{36}$/);
  return {account,historyGeneration,threadInstance,threadId};
}

async function createOwner(f,account) {
  f.grant(account);
  const email=account+"@example.test";
  await f.call("/code",null,{email});
  const {token}=await (await f.call("/login",null,{client:"companion",email,otp:"12345678"})).json();
  const {id:bot,threadId}=(await request(f.url,token,"/api/bots")).body.bots[0];
  const owner={token,threadId,bot};
  const scope=await readScope(f.url,owner);
  expect(scope.account).toBe(account);
  return {...owner,scope};
}

function send(url,owner,scope,text) {
  return request(url,owner.token,"/api/bots/"+owner.bot+"/scoped-messages",{...scope,sendId:randomUUID(),text});
}

function erase(url,owner) {
  const {account,historyGeneration}=owner.scope;
  return request(url,owner.token,"/api/mobile-history/erase",{account,historyGeneration,confirm:"erase-standalone-history"});
}

function contents(db) {
  const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all();
  return Object.fromEntries(tables.map(({name})=>{
    const rows=db.prepare('SELECT * FROM "' + name.replaceAll('"','""') + '"').all();
    return [name,digest(JSON.stringify(rows))];
  }));
}

function invalidateFixtureScopes(ledger) {
  return ledger.tx(()=>{
    const {db}=ledger;
    if(db.prepare("SELECT 1 FROM mobile_history_writers LIMIT 1").get() ||
       db.prepare("SELECT 1 FROM mobile_turns WHERE state IN ('running','stopping') LIMIT 1").get())
      throw new Error("fixture_not_idle");
    return db.prepare("DELETE FROM mobile_thread_instances").run().changes;
  });
}

it("does not report logout success until issuer revocation survives an old backup",async()=>{
  const f=await startMobileFixture();
  const snapshot=join(f.dir,"before-logout.sqlite");
  try {
    const alice=await createOwner(f,"alice");
    await backup(f.ledger.db,snapshot);
    f.behavior.authOffline=true;
    expect((await request(f.url,alice.token,"/api/auth/logout",{})).status).toBe(503);
    expect((await request(f.url,alice.token,"/api/bots")).status).toBe(401);
    f.behavior.authOffline=false;
    expect((await request(f.url,alice.token,"/api/auth/logout",{})).status).toBe(200);
    const restored=new Ledger(snapshot),server=pilotServer(restored,f.settings,f.http);
    try {
      server.listen(0,"127.0.0.1");
      await once(server,"listening");
      const url="http://127.0.0.1:"+server.address().port;
      expect((await request(url,alice.token,"/api/bots")).status).toBe(401);
    } finally {
      await new Promise(resolve=>server.close(resolve));
      restored.db.close();
    }
  } finally {
    f.behavior.authOffline=false;
    await f.close();
  }
});

it("confirms issuer revocation after the sign-out response is lost",async()=>{
  const f=await startMobileFixture();
  try {
    const alice=await createOwner(f,"alice");
    f.behavior.loseSignOutResponse=true;
    f.behavior.unauthorizedSignedOut=true;
    expect((await request(f.url,alice.token,"/api/auth/logout",{})).status).toBe(503);
    expect((await request(f.url,alice.token,"/api/bots")).status).toBe(401);
    expect((await request(f.url,alice.token,"/api/auth/logout",{})).status).toBe(200);
    expect((await request(f.url,alice.token,"/api/bots")).status).toBe(401);
  } finally { await f.close(); }
});

it("rehearses scoped draft invalidation on disposable SQLite backups and exposes remaining restore risks",async()=>{
  const f=await startMobileFixture();
  const raw=join(f.dir,"raw.sqlite"),rotated=join(f.dir,"rotated.sqlite");
  async function offline(file,work) {
    const ledger=new Ledger(file);
    try { return await work(ledger); }
    finally { ledger.db.close(); }
  }
  async function serve(file,work) {
    await offline(file,async ledger=>{
      const server=pilotServer(ledger,f.settings,f.http);
      try {
        server.listen(0,"127.0.0.1");
        await once(server,"listening");
        await work("http://127.0.0.1:"+server.address().port,ledger.db);
      } finally {
        await new Promise(resolve=>server.close(resolve));
      }
    });
  }
  try {
    const alice=await createOwner(f,"alice"),bob=await createOwner(f,"bob");
    expect((await send(f.url,alice,alice.scope,"before backup")).status).toBe(200);
    f.ledger.reserve("alice",randomUUID(),"unresolved",100);
    f.ledger.db.prepare(`INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,reviewToken)
      VALUES('bob',?,?,'fixture','synthetic',123,'unresolved')`).run(randomUUID(),Date.now());
    const original=contents(f.ledger.db);
    await backup(f.ledger.db,raw);
    await backup(f.ledger.db,rotated);
    expect((await erase(f.url,alice)).status).toBe(200);
    expect(f.ledger.db.prepare("SELECT count(*) n FROM mobile_turns WHERE owner='alice'").get().n).toBe(0);
    expect((await send(f.url,alice,alice.scope,"stale")).status).toBe(409);
    f.ledger.db.exec("DELETE FROM mobile_sessions");
    expect((await request(f.url,bob.token,"/api/bots")).status).toBe(401);

    await serve(raw,async(url,db)=>{
      expect(db.prepare("SELECT count(*) n FROM mobile_turns WHERE owner='alice' AND prompt='before backup'").get().n).toBe(1);
      const calls=f.generations.length;
      expect(await readScope(url,alice)).toEqual(alice.scope);
      expect((await send(url,alice,alice.scope,"stale")).status).toBe(200);
      expect(f.generations).toHaveLength(calls+1);
    });

    await offline(rotated,ledger=>{
      const {db}=ledger;
      expect(contents(db)).toEqual(original);
      db.exec("INSERT INTO mobile_history_writers VALUES('fixture','alice',0)");
      expect(()=>invalidateFixtureScopes(ledger)).toThrow("fixture_not_idle");
      db.exec("DELETE FROM mobile_history_writers");
      db.exec(`CREATE TEMP TRIGGER interrupt_rotation AFTER DELETE ON mobile_thread_instances
        WHEN (SELECT count(*) FROM mobile_thread_instances)=1 BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
      expect(()=>invalidateFixtureScopes(ledger)).toThrow("interrupted");
    });
    await offline(rotated,ledger=>{
      expect(contents(ledger.db)).toEqual(original);
      expect(invalidateFixtureScopes(ledger)).toBe(2);
      expect(invalidateFixtureScopes(ledger)).toBe(0);
    });
    await offline(rotated,({db})=>{
      expect(contents(db)).toEqual({...original,mobile_thread_instances:digest("[]")});
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    });

    const fresh=[];
    await serve(rotated,async(url,db)=>{
      const empty=contents(db),beforeCalls=f.generations.length;
      expect((await send(url,alice,alice.scope,"before refresh")).status).toBe(409);
      expect(f.generations).toHaveLength(beforeCalls);
      expect(contents(db)).toEqual(empty);
      for(const owner of [alice,bob]) {
        const scope=await readScope(url,owner);
        expect(scope).toEqual({...owner.scope,threadInstance:expect.any(String)});
        expect(scope.threadInstance).not.toBe(owner.scope.threadInstance);
        fresh.push(scope);
        const before=contents(db),calls=f.generations.length;
        expect((await send(url,owner,owner.scope,"stale")).status).toBe(409);
        expect(f.generations).toHaveLength(calls);
        expect(contents(db)).toEqual(before);
      }
    });
    await serve(rotated,async(url,db)=>{
      for(const [i,owner] of [alice,bob].entries()) {
        expect(await readScope(url,owner)).toEqual(fresh[i]);
        expect((await send(url,owner,fresh[i],"newly authored")).status).toBe(200);
      }
      const calls=f.generations.length;
      const legacy=await request(url,alice.token,"/api/bots/"+alice.bot+"/messages",{
        threadId:alice.scope.threadId,sendId:randomUUID(),text:"stale",
      });
      expect(legacy.status).toBe(200);
      expect(f.generations).toHaveLength(calls+1);
      expect(db.prepare("SELECT count(*) n FROM mobile_turns WHERE owner='alice' AND prompt='newly authored'").get().n).toBe(1);
      expect((await erase(url,alice)).status).toBe(200);
      expect(db.prepare("SELECT count(*) n FROM mobile_threads WHERE owner='alice'").get().n).toBe(0);
      expect(await readScope(url,bob)).toEqual(fresh[1]);
    });
  } finally {
    await f.close();
  }
});

it.skipIf(process.platform === "win32")("refuses a silent rewind and recovers erased history and held charges together",async()=>{
  let lease;
  const f=await startMobileFixture({openLedger(file) {
    lease=acquireLedger(file,file+"-protected","init-empty");
    return lease.ledger;
  }});
  const root=f.file+"-protected",old=join(f.dir,"old.sqlite");
  try {
    const alice=await createOwner(f,"alice");
    expect((await send(f.url,alice,alice.scope,"must stay erased")).status).toBe(200);
    await backup(f.ledger.db,old);
    expect((await erase(f.url,alice)).status).toBe(200);
    const id=randomUUID();
    f.ledger.reserve("alice",id,"unresolved",100);
    f.ledger.db.exec("DELETE FROM mobile_sessions");
    const expected=contents(f.ledger.db);
    expect(()=>acquireLedger(old,root,"serve")).toThrow(/locked/);
    await new Promise(resolve=>f.server.close(resolve));
    lease.finish();
    copyFileSync(old,f.file);
    expect(()=>acquireLedger(f.file,root,"serve")).toThrow("ledger_rewind");
    expect(()=>acquireLedger(f.file,root,"restore-new")).toThrow("refuse_existing_ledger");
    const replacement=join(f.dir,"recovered.sqlite");
    const recovered=acquireLedger(replacement,root,"restore-new");
    expect(contents(recovered.ledger.db)).toEqual(expected);
    expect(recovered.ledger.db.prepare("SELECT state FROM requests WHERE id=?").get(id).state).toBe("held");
    expect(()=>recovered.ledger.reserve("alice",id,"unresolved",100)).toThrow("request_held");
    expect(contents(recovered.ledger.db)).toEqual(expected);
    recovered.finish();
    const restart=acquireLedger(replacement,root,"serve");
    const server=pilotServer(restart.ledger,f.settings,f.http);
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    try {
      const url="http://127.0.0.1:"+server.address().port;
      expect((await request(url,alice.token,"/api/bots")).status).toBe(401);
      expect(restart.ledger.db.prepare("SELECT count(*) n FROM mobile_turns").get().n).toBe(0);
    } finally {
      await new Promise(resolve=>server.close(resolve));
      restart.finish();
    }
    writeFileSync(replacement+"-wal","stale");
    expect(()=>acquireLedger(replacement,root,"serve")).toThrow("ledger_sidecars_present");
    renameSync(replacement+"-wal",join(f.dir,"unused"));
    writeFileSync(join(root,"live.sqlite"),"corrupt");
    expect(()=>acquireLedger(replacement,root,"serve")).toThrow("checkpoint_corrupt");
  } finally {
    if (f.server.listening) await f.close();
    else rmSync(f.dir,{recursive:true,force:true});
  }
});

it.skipIf(process.platform === "win32")("rolls back interrupted closure and preserves the accepted tombstone across recovery",async()=>{
  let lease;
  const f=await startMobileFixture({openLedger(file) {
    lease=acquireLedger(file,file+"-authority","init-empty");
    return lease.ledger;
  }});
  const root=f.file+"-authority",old=join(f.dir,"prior.sqlite");
  try {
    f.settings.accountDeletionReview=true;
    const owner=await createOwner(f,"alice");
    expect((await send(f.url,owner,owner.scope,"erase this")).status).toBe(200);
    const post=(op,body={})=>request(f.url,owner.token,"/api/account-deletion/"+op,{account:"alice",...body});
    const confirm=async()=>{
      const {receipt}=(await post("start")).body;
      const result=await post("confirm",{receipt,otp:"12345678",confirm:"erase-personal-gateway-data-and-request-account-review"});
      return {receipt,result};
    };
    const db=f.ledger.db;
    await backup(db,old);
    db.exec("CREATE TEMP TRIGGER interrupt_close BEFORE DELETE ON mobile_threads BEGIN SELECT RAISE(ABORT,'interrupted'); END");
    expect((await confirm()).result.status).toBe(503);
    expect(db.prepare("SELECT count(*) n FROM account_deletions").get().n).toBe(0);
    expect(await readScope(f.url,owner)).toEqual(owner.scope);
    db.exec("DROP TRIGGER interrupt_close");
    const {receipt,result}=await confirm();
    expect(result.status).toBe(202);
    expect(result.body.state).toBe("external_review_required");
    const expected=contents(db);
    await new Promise(resolve=>f.server.close(resolve));
    lease.finish();
    expect(()=>acquireLedger(old,root,"serve")).toThrow("ledger_rewind");
    const recovered=acquireLedger(join(f.dir,"recovered.sqlite"),root,"restore-new");
    expect(contents(recovered.ledger.db)).toEqual(expected);
    expect(()=>recovered.ledger.issue("alice")).toThrow("gateway_access_closed");
    const server=pilotServer(recovered.ledger,f.settings,f.http);
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    try {
      const url="http://127.0.0.1:"+server.address().port;
      expect((await request(url,owner.token,"/api/bots")).status).toBe(401);
      expect((await request(url,"","/api/account-deletion/receipt",{receipt})).body).toEqual(result.body);
      expect(recovered.ledger.db.prepare("SELECT count(*) n FROM mobile_turns").get().n).toBe(0);
    } finally {
      await new Promise(resolve=>server.close(resolve));
      recovered.finish();
    }
  } finally {
    if (f.server.listening) await f.close();
    else rmSync(f.dir,{recursive:true,force:true});
  }
});
