import { expect,it,onTestFinished } from "vitest";
import { existsSync,mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname,join } from "node:path";
import { Ledger } from "../../apps/ai-pilot/ledger.mjs";

const limits={enabled:true,monthlyMicros:100,dailyMicros:100,requestsPerMinute:10,concurrent:4};
const config={version:"fixture",currency:"usd",mobileTrial:{creditMicros:200,days:1,maxAccounts:2},managedLimits:limits};
const turn={owner:"alice",id:"first",fingerprint:"bound",amount:100,model:"shared",token:"attempt",mobileThread:"thread"};
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),"wallet-tx-"));
  const connections=[];
  const open=()=>{
    const ledger=new Ledger(join(dir,"ledger.db"));
    connections.push(ledger);
    return ledger;
  };
  onTestFinished(()=>{
    for(const ledger of connections) if(ledger.db.isOpen) ledger.db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const a=open(),b=open();
  a.db.exec("CREATE TABLE mobile_turns(owner TEXT,id TEXT,thread TEXT,state TEXT,PRIMARY KEY(owner,id))");
  const reserve=(ledger,binding=turn,policy=limits)=>ledger.tx(()=>{
    ledger.claimMobileTrialInTransaction(binding.owner,config);
    ledger.db.prepare("INSERT OR IGNORE INTO mobile_turns VALUES(?,?,?,'running')")
      .run(binding.owner,binding.id,binding.mobileThread);
    return ledger.reserveWalletInTransaction(binding,policy);
  });
  const claim=(ledger,binding=turn)=>ledger.tx(()=>ledger.claimWalletInTransaction(binding));
  const rows=table=>b.db.prepare("SELECT * FROM "+table).all();
  return {a,b,open,reserve,claim,rows};
}

it("requires the caller transaction and rolls back trial, rate, turn and allocations together",()=>{
  const {a,rows}=fixture();
  expect(()=>a.reserveWalletInTransaction(turn,limits)).toThrow("transaction_required");
  expect(()=>a.claimWalletInTransaction(turn)).toThrow("transaction_required");
  expect(()=>a.tx(()=>{
    a.claimMobileTrialInTransaction("alice",config);
    a.db.exec("INSERT INTO mobile_turns VALUES('alice','first','thread','running')");
    expect(a.reserveWalletInTransaction(turn,limits)).toBe(true);
    throw new Error("pin failed");
  })).toThrow("pin failed");
  for(const table of ["users","orders","grants","managed_rate","mobile_turns","allocations","active_requests",
    "inference_attempts","requests","usage_details"]) expect(rows(table)).toEqual([]);
});
it("recovery wins across reopen and stale claims cannot reuse the released request",()=>{
  const {a,b,open,reserve,claim,rows}=fixture();
  reserve(a);
  a.db.exec("UPDATE inference_attempts SET expires=0");
  a.db.close();
  expect(b.recoverPreparing()).toBe(true);
  const c=open();
  expect(()=>claim(c)).toThrow("request_attempt_expired");
  expect(()=>reserve(c)).toThrow("request_conflict");
  expect(rows("requests")[0].state).toBe("retryable");
  expect(rows("grants")[0].spent).toBe(0);
  expect(rows("active_requests")).toEqual([]);
  expect(rows("mobile_turns")).toEqual([]);
});
it("claim wins across reopen and a timed out claimed attempt stays funded",()=>{
  const {a,b,open,reserve,claim,rows}=fixture();
  reserve(a);
  expect(()=>b.tx(()=>{b.claimWalletInTransaction(turn);throw new Error("claim rollback");})).toThrow("claim rollback");
  expect(rows("inference_attempts")[0].preparing).toBe(1);
  expect(claim(a)).toBe(true);
  a.db.exec("UPDATE inference_attempts SET expires=0");
  a.db.close();
  const c=open();
  expect(c.recoverPreparing()).toBe(false);
  expect(c.tx(()=>c.releasePreparing(turn.owner,turn.id,turn.token))).toBe(false);
  expect(()=>claim(c)).toThrow();
  expect(rows("requests")[0].state).toBe("held");
  expect(rows("grants")[0].spent).toBe(100);
});
it("counts the last quota reservation across connections and rolls back rejected rate increments",()=>{
  const {a,b,reserve,rows}=fixture();
  reserve(a);
  expect(()=>reserve(b,{...turn,id:"other",mobileThread:"other"})).toThrow("managed_budget_exhausted");
  expect(rows("managed_rate")[0].count).toBe(1);
  expect(rows("mobile_turns")).toHaveLength(1);
  expect(rows("allocations")).toHaveLength(1);
});
it.each(["owner","id","mobileThread","fingerprint","token","model","amount"])("rejects changed %s before claim",field=>{
  const {a,b,reserve,claim,rows}=fixture();
  reserve(a);
  expect(()=>claim(b,{...turn,[field]:field==="amount"?99:"other"})).toThrow();
  expect(rows("inference_attempts")[0].preparing).toBe(1);
});
it.each(["UPDATE mobile_turns SET state='stopping'","UPDATE inference_attempts SET expires=0",
  "UPDATE active_requests SET expires=0","UPDATE requests SET generation='observed'",
  "UPDATE allocations SET held=99","INSERT INTO managed_suspensions VALUES('alice')"])("refuses claim after %s",sql=>{
  const {a,b,reserve,claim,rows}=fixture();
  reserve(a);
  b.db.exec(sql);
  expect(()=>claim(a)).toThrow("request_attempt_expired");
  expect(rows("inference_attempts")[0].preparing).toBe(1);
});

it("disposes every wallet connection and its temporary directory",()=>{
  onTestFinished(()=>{
    expect([a,b,c].every(ledger=>!ledger.db.isOpen)).toBe(true);
    expect(existsSync(directory)).toBe(false);
  });
  const {a,b,open}=fixture(),c=open();
  const directory=dirname(a.db.prepare("PRAGMA database_list").get().file);
  expect([a,b,c].every(ledger=>ledger.db.isOpen) && existsSync(directory)).toBe(true);
});
