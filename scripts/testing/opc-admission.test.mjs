import {expect,it,afterEach} from "vitest";
import {Ledger} from "../../apps/ai-pilot/ledger.mjs";
import {companyStore} from "../../apps/ai-pilot/opc.mjs";
import {objectiveAdmission} from "../../apps/ai-pilot/opc-admission.mjs";
import {randomUUID} from "node:crypto";

let db;
afterEach(()=>db.close());
function fixture() {
  const ledger=new Ledger(":memory:");
  db=ledger.db;
  ledger.issue("a");
  db.exec(`INSERT INTO orders(id,owner,sku,version,amount,currency,credits,created) VALUES('o','a','test','1',1,'usd',1000,0);
    INSERT INTO grants(id,payment,owner,orderId,start,credits) VALUES('g','p','a','o',0,1000)`);
  const company=companyStore(db);
  const {id,revision}=ledger.tx(()=>company("a",{action:"create",version:0,profile:{version:1,approved:true,
    locale:"en",name:"Sample",product:"Calendar",source:"Catalog",goal:"Launch",audience:"Studios",stage:"new",template:"saas",consent:false}}));
  const a={owner:"a",company:id,revision,period:"g",objective:"goal",parent:null,task:"root",model:"chosen",role:"ken",
    companyLimit:120,objectiveLimit:100,taskLimit:80,approved:true,request:randomUUID()};
  const bind=objectiveAdmission({db,active:owner=>db.prepare("SELECT * FROM grants WHERE owner=?").get(owner)});
  const start=()=>bind("a",a.request,a.model,()=>a,async()=>{});
  function reserve(amount,hook=start(),model=a.model) {
    return ledger.tx(()=>{
      db.prepare("INSERT INTO requests(owner,id,fingerprint,state,created) VALUES('a',?,'g','held',0)").run(a.request);
      db.prepare("INSERT INTO allocations VALUES('a',?,'g',?)").run(a.request,amount);
      db.prepare("INSERT INTO usage_details(owner,requestId,model) VALUES('a',?,?)").run(a.request,model);
      hook.record(amount);
      db.prepare("UPDATE grants SET spent=spent+?").run(amount);
      return a.request;
    });
  }
  return {a,start,reserve,ledger,company};
}
it("keeps unsettled calls pending and charges actual parent and child costs against both caps",()=>{
  const {a,reserve,ledger}=fixture();
  expect(()=>reserve(81)).toThrow("opc_limit");
  const first=reserve(80);
  Object.assign(a,{request:randomUUID(),parent:"root",task:"post",role:"marketing"});
  expect(()=>reserve(1)).toThrow();
  ledger.settle("a",first,"g1",32);
  expect(()=>reserve(69)).toThrow("opc_limit");
  const next=reserve(68);
  ledger.settle("a",next,"g2",60);
  Object.assign(a,{request:randomUUID(),parent:null,task:"new",objective:"next",role:"ken"});
  expect(()=>reserve(29)).toThrow("opc_limit");
  expect(db.prepare("SELECT spent FROM grants").get().spent).toBe(92);
  expect(db.prepare("SELECT count(*) n FROM requests").get().n).toBe(2);
});
it("rechecks the approved task, owner, exact hold and current source inside reservation",async()=>{
  const {a,start,reserve,ledger,company}=fixture();
  const hook=start();
  await hook.authorize();
  expect(()=>hook.record(1)).toThrow();
  expect(()=>reserve(2,hook,"other")).toThrow();
  for(const change of [{owner:"b"},{approved:false},{period:"old"},{company:"other"},{role:"sales"},{task:"changed"}]){
    const before={...a};
    Object.assign(a,change);
    expect(()=>reserve(2,hook)).toThrow();
    Object.assign(a,before);
  }
  ledger.tx(()=>company("a",{id:a.company,revision:a.revision,action:"revoke",confirm:a.company}));
  expect(()=>reserve(2,hook)).toThrow();
  expect(db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
});
it("blocks new goals during a hold and releases capacity after a definitive unsent settlement",()=>{
  const {a,reserve,ledger}=fixture();
  const first=reserve(80);
  Object.assign(a,{request:randomUUID(),task:"other",objective:"new"});
  expect(()=>reserve(80)).toThrow("pending_reconciliation");
  ledger.settle("a",first,"never-sent",0,{},true);
  expect(reserve(80)).toBe(a.request);
  expect(db.prepare("SELECT spent FROM grants").get().spent).toBe(80);
});
