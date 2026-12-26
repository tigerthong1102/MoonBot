import {afterEach,beforeEach,expect,it} from "vitest";
import {startMobileFixture} from "./mobile-chat-fixture.mjs";
const profile={version:1,approved:true,locale:"vi",stage:"existing",template:"agency",name:"Alice Studio",goal:"Synthetic goal",product:"Design",audience:"Fixture clients",source:"Fixture only",consent:false};
let f,phone;
beforeEach(async()=>{
  f=await startMobileFixture();f.settings.opcOwners=["alice","bob"];
  for(const [owner,name] of [["alice","Alice Studio"],["bob","Other private company"]]){
    const web=await f.login(owner);
    const result=await f.call("/opc",web,{account:owner,action:"create",version:0,profile:{...profile,name}});
    expect(result.status).toBe(200);
  }
  await f.call("/code",null,{email:"alice@example.test"});
  const {token}=await (await f.call("/login",null,{client:"companion",email:"alice@example.test",otp:"12345678"})).json();
  phone=(path,body)=>fetch(f.url+path,{method:body?"POST":"GET",
    headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:body?JSON.stringify(body):undefined,redirect:"error"});
});
afterEach(async()=>{if(f)await f.close();});
it("real standalone gateway advertises matched owner and lists only owner metadata without visiting or executing anything",async()=>{
  const report=await (await phone("/api/today?since=0")).json(),reminders=await (await phone("/api/reminders")).json();
  expect(report.opcAccount).toBe("alice");expect(reminders.account).toBe(report.opcAccount);
  const db=f.ledger.db;
  // A due schedule in this synthetic company must not move merely because its names were listed.
  db.prepare("UPDATE opc_companies SET state=json_set(state,'$.schedule',json(?)) WHERE owner=?").run(JSON.stringify({nextAt:1,hosted:false}),"alice");
  const before=db.prepare("SELECT owner,id,revision,state FROM opc_companies ORDER BY owner,id").all();
  const versions=db.prepare("SELECT * FROM opc_versions ORDER BY owner").all();
  const response=await phone("/api/opc",{action:"list",account:report.opcAccount});
  expect(response.status).toBe(200);const index=await response.json();
  expect(Object.keys(index).sort()).toEqual(["companies","version"]);
  expect(index.companies).toHaveLength(1);
  expect(index.companies[0]).toMatchObject({name:"Alice Studio",revision:1});
  expect(Object.keys(index.companies[0]).sort()).toEqual(["id","name","revision"]);
  expect(JSON.stringify(index)).not.toMatch(/Other private company|Synthetic goal|schedule|provider|model/);
  expect((await phone("/api/opc",{action:"list",account:"bob"})).status).toBe(409);
  expect(db.prepare("SELECT owner,id,revision,state FROM opc_companies ORDER BY owner,id").all()).toEqual(before);
  expect(db.prepare("SELECT * FROM opc_versions ORDER BY owner").all()).toEqual(versions);
  expect(f.generations).toHaveLength(0);expect(f.behavior.keyCalls).toBe(0);
});
it("review-only entitlement, withdrawn access, and issuer revocation are checked on the fixed list request",async()=>{
  f.settings.opcOwners=[];
  f.settings.commercial={usage:owner=>({active:false,canRestore:owner==="alice"})};
  expect((await (await phone("/api/today?since=0")).json()).opcAccount).toBe("alice");
  const list=await (await phone("/api/opc",{action:"list",account:"alice"})).json();
  expect(list.reviewOnly).toBe(true);expect(list.companies).toHaveLength(1);
  f.settings.commercial={usage:()=>({active:false,canRestore:false})};
  expect(await (await phone("/api/today?since=0")).json()).not.toHaveProperty("opcAccount");
  expect((await phone("/api/opc",{action:"list",account:"alice"})).status).toBe(403);
  f.settings.opcOwners=["alice"];
  for(const [token,user] of f.tokens)if(user.id==="alice")f.tokens.delete(token);
  expect((await phone("/api/opc",{action:"list",account:"alice"})).status).toBe(401);
  expect(f.generations).toHaveLength(0);expect(f.behavior.keyCalls).toBe(0);
});
