import { expect,it,onTestFinished } from "vitest";
import { existsSync,mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname,join } from "node:path";
import { digest,Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { boundedStreamingText } from "../../apps/ai-pilot/mobile-gateway-text.mjs";
import { gatewayExecution } from "../../apps/ai-pilot/mobile-gateway-execution.mjs";

const wallet={provider:"first",payer:"accountWallet",credentialScope:"account",auth:"accountSession"};
const personal={provider:"second",payer:"personal",credentialScope:"session",auth:"fixtureOAuth"};
const id="abcd0123-1234-4321-abcd-123456789abc";
const usage={generation:"generation",model:"shared",inputTokens:4,outputTokens:2};
function request(instanceId="a",key=id) {
  return {id:key,prompt:"private prompt",choice:{account:"alice",execution:"gateway",instanceId,
    driverKind:instanceId==="c"?"beta":"alpha",...instanceId==="c"?personal:wallet,
    routeId:"same",capability:"textChat",model:"shared"}};
}
function fixture() {
  const dir=mkdtempSync(join(tmpdir(),"gateway-test-"));
  let ledger;
  const connections=[];
  onTestFinished(()=>{
    for(const connection of connections) if(connection.db.isOpen) connection.db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const connect=()=>{
    const connection=new Ledger(join(dir,"fixture.db"));
    connections.push(connection);
    return connection;
  };
  const f={connect,time:10,calls:[],scope:{account:"alice",sessionProof:digest("session"),historyGeneration:0,
    termsProof:digest("accepted terms"),skill:"chat",system:"Trusted system",
    threadId:"thread",threadInstance:"original",instances:["a","b","c"].map(instanceId=>({
      account:"alice",execution:"gateway",instanceId,driverKind:instanceId==="c"?"beta":"alpha"}))},
    policy:{revision:digest("revision"),credentialProof:digest("credential"),tariffProof:digest("tariff"),
      validFrom:5,expiresAt:20,reserveMicros:10},
    run:({observe})=>{observe(usage);return true;}};
  const driver=(driverKind,contract,state,action)=>({driverKind,contracts:[{...contract,actions:{[state]:action}}],
    describe:()=>({displayName:driverKind,routes:[{...contract,routeId:"same",state,capabilities:["textChat"],
      defaultModel:"shared",models:[{model:"shared",maxOutput:64,maxPromptUsdPerMillion:2,maxOutputUsdPerMillion:5}]}]}),
    encodeText:boundedStreamingText,
    prepareExecution:({instanceId})=>({...f.policy,start:args=>{f.calls.push(instanceId);return f.run(args);}})});
  f.drivers=[driver("alpha",wallet,"configured","reviewWallet"),driver("beta",personal,"connected","reviewConnection")];
  f.open=()=>{
    ledger?.db.close();
    ledger=connect();
    f.db=ledger.db;
    f.ledger=ledger;
    f.db.exec("CREATE TABLE IF NOT EXISTS mobile_turns(owner TEXT,id TEXT,thread TEXT,state TEXT,prompt TEXT,answer TEXT,created INTEGER,PRIMARY KEY(owner,id))");
    f.db.exec("CREATE TABLE IF NOT EXISTS holds(id TEXT PRIMARY KEY COLLATE NOCASE,payer TEXT); CREATE TABLE IF NOT EXISTS events(payload TEXT); CREATE TABLE IF NOT EXISTS blocks(owner TEXT,reason TEXT)");
    const tx=ledger.tx.bind(ledger);
    ledger.tx=work=>{
      let result;
      try { result=tx(work); } catch(error) { f.afterRollback?.();throw error; }
      f.afterCommit?.();
      return result;
    };
    f.peer=()=>{
      const peer=connect();
      return gatewayExecution({ledger:peer,drivers:f.drivers,scope:()=>f.scope,now:()=>f.time,accounting:f.accounting});
    };
    Object.assign(f,gatewayExecution({ledger,drivers:f.drivers,scope:()=>f.scope,now:()=>f.time,accounting:f.accounting={
      reserve(db,pin){
        expect(db.isTransaction && Object.isFrozen(pin.review.choice)).toBe(true);
        db.prepare("INSERT INTO holds VALUES(?,?)").run(pin.id,pin.review.choice.payer);
        f.onReserve?.();
        return !f.deny;
      },
      verifyHold:(db,pin)=>db.prepare("SELECT payer FROM holds WHERE id=?").get(pin.id)?.payer===pin.review.choice.payer,
      blockOwner(db,pin,reason){
        expect(db.isTransaction).toBe(true);
        db.prepare("INSERT INTO blocks VALUES(?,?)").run(pin.review.choice.account,reason);
        return !f.failHook;
      },
      record(db,pin,event,valid){
        db.prepare("INSERT INTO events VALUES(?)").run(JSON.stringify({event,valid}));
        return event.inputTokens<=100;
      },
    }}));
  };
  f.rows=table=>f.db.prepare("SELECT * FROM "+table).all();
  f.open();
  return f;
}
it("pins instance and payer across overlap, concurrent retry and reopen",async()=>{
  const f=fixture(),r=request("b"),q=f.quote(r).confirmation;
  const other=request("c"),otherQuote=f.quote(other).confirmation;
  const first=f.send(r,q);
  await expect(f.send(r,q)).rejects.toThrow();
  const receipt=await first;
  f.open();
  expect(await f.send(r,q)).toEqual(receipt);
  expect(()=>f.quote(other)).toThrow();
  await expect(f.send(other,otherQuote)).rejects.toThrow();
  other.id=id.replace("a","b");
  await f.send(other,f.quote(other).confirmation);
  expect(f.calls).toEqual(["b","c"]);
  expect(f.rows("holds").map(h=>h.payer)).toEqual(["accountWallet","personal"]);
  expect(JSON.stringify(f.rows("gateway_pins"))).not.toContain(r.prompt);
});
it("rejects overrides, identity mismatches, non-executable adapters and legacy UUID aliases",async()=>{
  const f=fixture(),r=request();
  for(const change of [{account:"bob"},{provider:"second"},{payer:"personal"},{instanceId:"c"},{routeId:"missing"},
    {capability:"images"},{endpoint:"external"}]) expect(()=>f.quote({...r,choice:{...r.choice,...change}})).toThrow();
  expect(()=>f.quote({...r,endpoint:"external"})).toThrow();
  expect(()=>f.quote({...r,id:id.toUpperCase()})).toThrow();
  f.db.prepare("INSERT INTO holds VALUES(?,?)").run(id.toUpperCase(),"personal");
  await expect(f.send(r,f.quote(r).confirmation)).rejects.toThrow();
  delete f.drivers[0].prepareExecution;
  expect(()=>f.quote(r)).toThrow();
  expect(f.calls).toEqual([]);
});
it.each(["deny","sessionProof","historyGeneration","threadInstance","revision","credentialProof","tariffProof","termsProof","skill","system"])("rolls back changed admission %s",async key=>{
  const f=fixture(),r=request(),q=f.quote(r).confirmation;
  f.onReserve=()=>{if(key==="deny") f.deny=true;else (key in f.scope?f.scope:f.policy)[key]=key==="historyGeneration"?1:digest("changed");};
  await expect(f.send(r,q)).rejects.toThrow();
  expect([f.rows("holds"),f.rows("gateway_pins"),f.calls]).toEqual([[],[],[]]);
});
it.each([1,2])("refuses expired policy after commit %i",async n=>{
  const f=fixture(),r=request(),q=f.quote(r).confirmation;
  let commits=0;
  f.afterCommit=()=>{if(++commits===n) f.time=20;};
  await expect(f.send(r,q)).rejects.toThrow();
  expect(f.rows("gateway_pins")[0].state).toBe("unsent");
  expect(f.calls).toEqual([]);
});
it.each(["EOF","conflict","overrun","revoked","missing"])("retains hold and refuses redispatch after %s",async reason=>{
  const f=fixture(),r=request(),q=f.quote(r).confirmation;
  f.run=({observe})=>{
    if(reason==="missing") return true;
    observe(usage);
    if(reason==="EOF") throw new Error("private");
    if(reason==="revoked") f.scope.threadInstance="changed";
    else expect(()=>observe({...usage,inputTokens:reason==="overrun"?101:5})).toThrow();
    return true;
  };
  await expect(f.send(r,q)).rejects.toThrow("gateway_reconciliation_required");
  f.open();
  f.scope.threadInstance="original";
  await expect(f.send(r,q)).rejects.toThrow();
  expect(f.calls).toEqual(["a"]);
  expect(f.rows("holds")).toHaveLength(1);
  expect(f.rows("events")).toHaveLength(({missing:0,EOF:1,revoked:1,conflict:2,overrun:2})[reason]);
});
it("rejects credential rotation after the dispatch claim commits",async()=>{
  const f=fixture(),r=request(),q=f.quote(r).confirmation;
  let commits=0;
  f.afterCommit=()=>{if(++commits===2) f.policy.credentialProof=digest("replacement");};
  await expect(f.send(r,q)).rejects.toThrow();
  expect(f.calls).toEqual([]);
  expect(f.rows("gateway_pins")[0].state).toBe("unsent");
});
it("blocks replay after late contradictory evidence",async()=>{
  const f=fixture(),r=request(),q=f.quote(r).confirmation;
  let late;
  f.run=({observe})=>{late=observe;observe(usage);return true;};
  await f.send(r,q);
  expect(()=>late({...usage,model:"other"})).toThrow();
  expect(f.rows("events")).toHaveLength(2);
  await expect(f.send(r,q)).rejects.toThrow();
  expect(f.calls).toEqual(["a"]);
});
it("keeps a committed orphan hold across reopen",async()=>{
  const f=fixture(),r=request(),q=f.quote(r).confirmation;
  f.afterCommit=()=>{throw new Error("interrupted");};
  await expect(f.send(r,q)).rejects.toThrow("interrupted");
  f.afterCommit=undefined;
  f.open();
  await expect(f.send(r,q)).rejects.toThrow();
  expect(f.rows("holds")).toHaveLength(1);
  expect(f.calls).toEqual([]);
});
it.each(["generation","model","count","hook"])("fences the owner after malformed %s even across reopen",async reason=>{
  const f=fixture(),r=request(),next=request("c",id.replace("a","b"));
  const confirmation=f.quote(next).confirmation;
  f.failHook=reason==="hook";
  f.run=({observe})=>{
    const first={...usage,generation:"\ufffd"};
    observe(first);
    const change=reason==="generation"?{generation:"\ud800"}:reason==="model"?{model:"\udfff"}:{inputTokens:-1};
    expect(()=>observe({...first,...change})).toThrow();
    return true;
  };
  await expect(f.send(r,f.quote(r).confirmation)).rejects.toThrow();
  f.open();
  expect(f.rows("blocks")).toEqual(f.failHook?[]:[{owner:"alice",reason:"invalid_evidence"}]);
  expect(f.rows("events")).toHaveLength(1);
  expect(f.rows("holds")).toHaveLength(1);
  expect(()=>f.quote(next)).toThrow();
  await expect(f.send(next,confirmation)).rejects.toThrow();
  expect(f.calls).toEqual(["a"]);
  f.scope.account=next.choice.account="bob";
  for(const instance of f.scope.instances) instance.account="bob";
  f.run=({observe})=>{observe(usage);return true;};
  await f.send(next,f.quote(next).confirmation);
  expect(f.calls).toEqual(["a","c"]);
});
it.each([false,true])("commits rejected evidence and the fence together even when hook rollback is %s",async failHook=>{
  const f=fixture(),r=request(),q=f.quote(r).confirmation;
  f.failHook=failHook;
  const committed=[];
  f.afterCommit=()=>{
    if(f.rows("events").length===2) committed.push([f.rows("gateway_pins")[0].state,f.rows("blocks").length]);
  };
  f.run=({observe})=>{observe(usage);observe({...usage,model:"different"});return true;};
  await expect(f.send(r,q)).rejects.toThrow();
  expect(committed).toEqual([["blocked",failHook?0:1]]);
  f.open();
  expect(f.rows("events")).toHaveLength(2);
  expect(()=>f.quote(request("c",id.replace("a","b")))).toThrow();
});
it.each(["conflict","malformed"])("persists an independent pin fence after full SQLite rollback for %s",async reason=>{
  const f=fixture(),r=request(),q=f.quote(r).confirmation,next=request("c",id.replace("a","b"));
  const other=f.quote(next).confirmation;
  f.db.exec("CREATE TRIGGER abort_hook BEFORE INSERT ON blocks BEGIN SELECT RAISE(ROLLBACK,'hook rollback'); END");
  const commits=[];
  f.afterCommit=()=>commits.push(f.rows("gateway_pins")[0].state);
  f.run=({observe})=>{observe(usage);observe(reason==="conflict"?{...usage,model:"other"}:null);return true;};
  await expect(f.send(r,q)).rejects.toThrow();
  expect(commits).toEqual(["held","attempted","attempted","attempted","attempted","blocked"]);
  f.afterCommit=undefined;
  f.open();
  expect(f.rows("blocks")).toEqual([]);
  expect(f.rows("events")).toHaveLength(1);
  expect(f.rows("holds")).toHaveLength(1);
  await expect(f.send(next,other)).rejects.toThrow();
  expect(f.calls).toEqual(["a"]);
});
it.each(["blocks","events"])("denies a second connection in the rollback window for %s",async table=>{
  const f=fixture(),peer=f.peer(),r=request(),next=request("c",id.replace("a","b"));
  const other=peer.quote(next).confirmation;
  f.db.exec("CREATE TRIGGER abort_write BEFORE INSERT ON "+table+" BEGIN SELECT RAISE(ROLLBACK,'abort'); END");
  let concurrent;
  f.afterRollback=()=>{
    f.afterRollback=undefined;
    concurrent=peer.send(next,other);
  };
  f.run=({observe})=>{observe({...usage,model:"different"});return true;};
  await expect(f.send(r,f.quote(r).confirmation)).rejects.toThrow();
  await expect(concurrent).rejects.toThrow("gateway_execution_refused");
  expect(f.calls).toEqual(["a"]);
  expect(f.rows("holds")).toHaveLength(1);
  f.open();
  await expect(f.send(next,other)).rejects.toThrow();
});
it("retains the pending barrier after both accounting and recovery fail across reopen",async()=>{
  const f=fixture(),r=request(),next=request("c",id.replace("a","b"));
  const other=f.quote(next).confirmation;
  f.db.exec(`
    CREATE TRIGGER abort_record BEFORE INSERT ON events BEGIN SELECT RAISE(ROLLBACK,'abort record'); END;
    CREATE TRIGGER abort_recovery BEFORE UPDATE OF state ON gateway_pins WHEN NEW.state='blocked'
      BEGIN SELECT RAISE(ROLLBACK,'abort recovery'); END;
  `);
  await expect(f.send(r,f.quote(r).confirmation)).rejects.toThrow();
  f.open();
  expect(f.rows("gateway_pins")[0].state).toBe("uncertain");
  expect(f.rows("gateway_pending_evidence")).toHaveLength(1);
  expect(f.rows("holds")).toHaveLength(1);
  await expect(f.send(next,other)).rejects.toThrow();
  expect(f.calls).toEqual(["a"]);
});
it("sees a continuous owner fence when a peer replaces a ticket with a blocked pin during final validation",async()=>{
  const f=fixture(),r=request(),next=request("c",id.replace("a","b"));
  await f.send(r,f.quote(r).confirmation);
  const confirmation=f.quote(next).confirmation;
  const peer=f.connect();
  let commits=0,armed=false,converted=false;
  f.afterCommit=()=>{
    if(++commits!==2) return;
    peer.db.prepare("INSERT INTO gateway_pending_evidence(owner,id) VALUES(?,?)").run("alice",id);
    armed=true;
  };
  const prepare=f.db.prepare.bind(f.db);
  f.db.prepare=sql=>{
    const statement=prepare(sql);
    if(!armed || !sql.includes("FROM gateway_pins") || !sql.includes("blocked")) return statement;
    const get=statement.get.bind(statement);
    statement.get=(...args)=>{
      const result=get(...args);
      armed=false;
      peer.tx(()=>{
        peer.db.prepare("UPDATE gateway_pins SET state='blocked' WHERE owner=? AND id=?").run("alice",id);
        peer.db.prepare("DELETE FROM gateway_pending_evidence WHERE owner=? AND id=?").run("alice",id);
      });
      converted=true;
      return result;
    };
    return statement;
  };
  await expect(f.send(next,confirmation)).rejects.toThrow();
  expect(converted).toBe(true);
  expect(f.calls).toEqual(["a"]);
  expect(f.rows("gateway_pins").find(row=>row.id===next.id).state).toBe("unsent");
});

it("closes reopened and peer databases before removing the fixture directory",()=>{
  onTestFinished(()=>{
    expect([original.isOpen,f.db.isOpen,peer.db.isOpen]).toEqual([false,false,false]);
    expect(existsSync(directory)).toBe(false);
  });
  const f=fixture(),original=f.db,peer=f.connect();
  const directory=dirname(original.prepare("PRAGMA database_list").get().file);
  f.open();
  expect(peer.db.isOpen && f.db.isOpen && existsSync(directory)).toBe(true);
});

it.each(["reserve","claim","success"])("shares the gateway transaction with real wallet allocations at %s",async stage=>{
  const f=fixture(),r=request();
  const limits={enabled:true,monthlyMicros:10,dailyMicros:10,requestsPerMinute:1,concurrent:1};
  const binding=pin=>({
    owner:pin.review.choice.account,id:pin.id,fingerprint:pin.legacyFingerprint,amount:pin.reserveMicros,
    model:pin.review.choice.model,token:"fixture-attempt",mobileThread:pin.threadId,
  });
  f.accounting.reserve=(db,pin)=>{
    if(pin.review.choice.payer!=="accountWallet") return false;
    f.ledger.claimMobileTrialInTransaction("alice",{version:"fixture",currency:"usd",managedLimits:limits,
      mobileTrial:{creditMicros:10,days:1,maxAccounts:1}});
    db.prepare("INSERT INTO mobile_turns(owner,id,thread,state) VALUES(?,?,?,'running')").run("alice",pin.id,pin.threadId);
    f.ledger.reserveWalletInTransaction(binding(pin),limits);
    return stage!=="reserve";
  };
  f.accounting.verifyHold=(_db,pin)=>f.ledger.claimWalletInTransaction(binding(pin));
  if(stage==="claim") f.db.exec(`CREATE TRIGGER reject_claim BEFORE UPDATE OF state ON gateway_pins
    WHEN NEW.state='attempted' BEGIN SELECT RAISE(ABORT,'claim failed'); END`);
  const pending=f.send(r,f.quote(r).confirmation);
  if(stage==="success") await expect(pending).resolves.toMatchObject({settlement:"pending"});
  else await expect(pending).rejects.toThrow();
  expect(f.calls).toEqual(stage==="success"?["a"]:[]);
  if(stage==="reserve"){
    for(const table of ["gateway_pins","gateway_wire_v1","grants","allocations","managed_rate","mobile_turns"]) expect(f.rows(table)).toEqual([]);
    return;
  }
  expect(f.rows("requests")[0].fingerprint).toBe(f.rows("gateway_wire_v1")[0].legacyFingerprint);
  expect(f.rows("gateway_pins")[0].state).toBe(stage==="claim"?"unsent":"observed");
  expect(f.rows("inference_attempts")[0].preparing).toBe(stage==="claim"?1:0);
  expect(f.rows("grants")[0].spent).toBe(10);
  f.db.exec("UPDATE inference_attempts SET expires=0");
  f.open();
  expect(f.ledger.recoverPreparing()).toBe(stage==="claim");
  expect(f.rows("grants")[0].spent).toBe(stage==="claim"?0:10);
});

function history(db,key,prompt,answer,state="complete",account="alice",thread="thread") {
  db.prepare("INSERT INTO mobile_turns(owner,id,thread,state,prompt,answer,created) VALUES(?,?,?,?,?,?,1)")
    .run(account,key,thread,state,prompt,answer);
}
it.each(["0",-1,0.5,Number.MAX_SAFE_INTEGER+1,null])("rejects invalid history generation %s",value=>{
  const f=fixture();
  f.scope.historyGeneration=value;
  expect(()=>f.quote(request())).toThrow();
});
it("binds exact UTF-8 streaming bytes while preserving the legacy nonstream fingerprint and picker scope",async()=>{
  const f=fixture(),r={...request(),prompt:"Viết 🌿\n\"xin chào\""};
  for(let i=0;i<9;i++) history(f.db,String(i),"hỏi "+i,"đáp "+i,i===8?"limited":"complete");
  history(f.db,"excluded","x","y","running");
  history(f.db,"other","x","y","complete","bob");
  history(f.db,"sibling","x","y","complete","alice","other");
  const messages=[{role:"system",content:f.scope.system}];
  for(let i=1;i<9;i++) messages.push({role:"user",content:"hỏi "+i},{role:"assistant",content:"đáp "+i});
  messages.push({role:"user",content:r.prompt});
  const legacy={model:"shared",messages,max_tokens:64,stream:false,user:digest("alice"),
    provider:{require_parameters:true,max_price:{prompt:2,completion:5,request:0}}};
  const expected=JSON.stringify({...legacy,stream:true});
  let actual;
  f.run=({wire,observe})=>{actual=wire;observe(usage);return true;};
  await f.send(r,f.quote(r).confirmation);
  expect(actual).toBe(expected);
  expect(f.rows("gateway_wire_v1")).toEqual([{owner:"alice",id,wireHash:digest(Buffer.from(expected,"utf8")),
    legacyFingerprint:digest(JSON.stringify(legacy))}]);
  expect(JSON.stringify(f.rows("gateway_pins"))).not.toContain("xin chào");
});
it.each([0,1])("stops at the first turn exceeding the 16 KiB UTF-8 context budget by %i bytes",async extra=>{
  const f=fixture(),r={...request(),prompt:"🌿".repeat(2048)};
  history(f.db,"old","skip","old");
  history(f.db,"new","🌿".repeat(2047),"🌿"+"x".repeat(extra));
  let messages;
  f.run=({wire,observe})=>{messages=JSON.parse(wire).messages;observe(usage);return true;};
  await f.send(r,f.quote(r).confirmation);
  expect(messages).toHaveLength(extra?2:4);
  expect(()=>f.quote({...r,id:id.replace("a","b"),prompt:r.prompt+"x"})).toThrow();
});
it.each(["context","terms","encoding"])("rejects a changed %s before reserve and after claim",async kind=>{
  const change=f=>{
    if(kind==="context") history(f.db,"late","new","answer");
    if(kind==="terms") f.scope.termsProof=digest("new terms");
    if(kind==="encoding") f.drivers[0].encodeText=(review,messages)=>{
      const original=boundedStreamingText(review,messages);
      return {...original,wire:original.wire+" "};
    };
  };
  const r=request(),f=fixture(),q=f.quote(r).confirmation;
  change(f);
  await expect(f.send(r,q)).rejects.toThrow();
  expect(f.rows("holds")).toEqual([]);
  expect(f.calls).toEqual([]);
  const g=fixture(),confirmation=g.quote(r).confirmation;
  let commits=0;
  g.afterCommit=()=>{if(++commits===2) change(g);};
  await expect(g.send(r,confirmation)).rejects.toThrow();
  expect(g.rows("gateway_pins")[0].state).toBe("unsent");
  expect(g.calls).toEqual([]);
});
it("replays only the original authorized receipt after later history and restart",async()=>{
  const f=fixture(),r=request(),q=f.quote(r).confirmation;
  const receipt=await f.send(r,q);
  history(f.db,id,r.prompt,"original answer");
  history(f.db,"later","another","later answer");
  f.open();
  expect(f.quote(r).confirmation).toBe(q);
  expect(await f.send(r,q)).toEqual(receipt);
  await expect(f.send({...r,prompt:"changed"},q)).rejects.toThrow();
  f.scope.termsProof=digest("revoked");
  await expect(f.send(r,q)).rejects.toThrow();
  expect(f.calls).toEqual(["a"]);
});
it("rejects a peer history commit between reservation and claim",async()=>{
  const f=fixture(),peer=f.connect(),r=request(),q=f.quote(r).confirmation;
  f.afterCommit=()=>{
    f.afterCommit=undefined;
    history(peer.db,"other","peer","changed");
  };
  await expect(f.send(r,q)).rejects.toThrow();
  expect(f.rows("gateway_pins")[0].state).toBe("unsent");
  expect(f.calls).toEqual([]);
});
it("rolls back the context change, wire digest and hold when admission itself changes history",async()=>{
  const f=fixture(),r=request();
  f.onReserve=()=>history(f.db,"late","added","answer");
  await expect(f.send(r,f.quote(r).confirmation)).rejects.toThrow();
  for(const table of ["mobile_turns","gateway_wire_v1","gateway_pins","holds"]) expect(f.rows(table)).toEqual([]);
});
it.each(["history","terms","generation","thread","session"])("uses admitted wire evidence but revalidates authority after dispatch when %s changes",async change=>{
  const f=fixture(),peer=f.connect(),r=request(),q=f.quote(r).confirmation;
  let finish;
  f.run=({observe})=>{
    observe(usage);
    return new Promise(resolve=>{finish=resolve;});
  };
  const pending=f.send(r,q);
  expect(f.calls).toEqual(["a"]);
  peer.tx(()=>{
    history(peer.db,id,r.prompt,"completed by peer");
    history(peer.db,"later","new prompt","new answer");
  });
  if(change==="terms") f.scope.termsProof=digest("different terms");
  if(change==="generation") f.scope.historyGeneration++;
  if(change==="thread") f.scope.threadInstance="replacement";
  if(change==="session") f.scope.sessionProof=digest("replacement");
  finish(true);
  if(change==="history") {
    const receipt=await pending;
    expect(receipt.status).toBe("observed");
    f.open();
    expect(await f.send(r,q)).toEqual(receipt);
  } else {
    await expect(pending).rejects.toThrow("gateway_reconciliation_required");
    expect(f.rows("gateway_pins")[0].state).toBe("uncertain");
    await expect(f.send(r,q)).rejects.toThrow();
  }
  expect(f.rows("events")).toHaveLength(1);
  expect(f.rows("holds")).toHaveLength(1);
  expect(f.calls).toEqual(["a"]);
});
