import {afterEach,beforeEach,expect,it} from "vitest";
import {companyStore} from "../../apps/ai-pilot/opc.mjs";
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
it("pages a large review-only index in UTF-8 byte order without losing companies or changing legacy lists",async()=>{
  const list={action:"list",account:"alice"};
  const company=companyStore(f.ledger.db);
  f.ledger.tx(()=>{
    for (let version=1;version<=120;version++) {
      company("alice",{action:"create",version,profile:{...profile,name:"企".repeat(100)}});
    }
  });
  const legacy=await (await phone("/api/opc",list)).json();
  expect(legacy.version).toBe(121);
  expect(legacy.companies).toHaveLength(121);
  expect(Buffer.byteLength(JSON.stringify(legacy))).toBeGreaterThan(16_384);
  expect(legacy.companies.map(c=>c.id)).toEqual(legacy.companies.map(c=>c.id).sort());
  expect(await (await f.call("/opc",await f.login("alice"),list)).json()).toEqual(legacy);
  f.settings.opcOwners=[];
  f.settings.commercial={usage:owner=>({active:false,canRestore:owner==="alice"})};
  const collected=[];
  let cursor={},pages=0;
  for (;;) {
    const response=await phone("/api/opc",{...list,paged:true,...cursor});
    expect(response.status).toBe(200);
    const bytes=await response.arrayBuffer();
    expect(bytes.byteLength).toBeLessThanOrEqual(16_384);
    const page=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
    expect(page.version).toBe(legacy.version);
    expect(page.reviewOnly).toBe(true);
    expect(page.companies.length).toBeGreaterThan(0);
    collected.push(...page.companies);
    expect(collected.length).toBeLessThanOrEqual(legacy.companies.length);
    pages++;
    if (page.nextAfter===undefined) break;
    expect(page.nextAfter).toBe(collected.at(-1).id);
    cursor={after:page.nextAfter,version:page.version};
  }
  expect(pages).toBeGreaterThan(2);
  expect(collected).toEqual(legacy.companies);
  expect(f.generations).toHaveLength(0);
});
it("invalidates a paged company snapshot on either side of the cursor, isolated from other owners and legacy versions",async()=>{
  const list={action:"list",account:"alice",paged:true};
  const db=f.ledger.db,company=companyStore(db);
  f.ledger.tx(()=>{
    for(let version=1;version<=75;version++)
      company("alice",{action:"create",version,profile:{...profile,name:"企".repeat(100)}});
  });
  const first=async()=> (await phone("/api/opc",list)).json();
  const page=await first();
  expect(page.nextAfter).toBeTruthy();
  const next = p=>phone("/api/opc",{...list,version:p.version,after:p.nextAfter});
  const tail=db.prepare("SELECT id FROM opc_companies WHERE owner=? ORDER BY id DESC LIMIT 1").get("alice").id;
  db.prepare("UPDATE opc_companies SET revision=revision+1 WHERE owner=?").run("bob");
  expect((await next(page)).status).toBe(200);
  const edit=db.prepare("UPDATE opc_companies SET state=json_set(state,'$.profile.name',?) WHERE owner=? AND id=?");
  edit.run("New name","alice",page.companies[0].id);
  expect((await next(page)).status).toBe(409);
  const fresh=await first();
  expect(fresh.companies[0].name).toBe("New name");
  expect(fresh.nextAfter < tail).toBe(true);
  db.prepare("UPDATE opc_companies SET revision=revision+1 WHERE owner=? AND id=?").run("alice",tail);
  expect((await next(fresh)).status).toBe(409);
  const current=await first();
  expect((await (await next(current)).json()).companies.at(-1)).toMatchObject({id:tail,revision:2});
  expect((await (await phone("/api/opc",{action:"list",account:"alice"})).json()).version).toBe(76);
});

it("rejects malformed, foreign and stale company continuations and rechecks entitlement",async()=>{
  const list={action:"list",account:"alice",paged:true};
  const first=await (await phone("/api/opc",list)).json();
  expect(first).toEqual({version:1,companies:[{id:expect.any(String),name:"Alice Studio",revision:1}]});
  const after=first.companies[0].id;
  const foreign=f.ledger.db.prepare("SELECT id FROM opc_companies WHERE owner='bob'").get().id;
  for (const bad of [{after},{after:null,version:1},{after:"bad",version:1},{version:1},{paged:"true"}])
    expect((await phone("/api/opc",{...list,...bad})).status).toBe(400);
  expect((await phone("/api/opc",{...list,after:foreign,version:1})).status).toBe(409);
  const next={...list,after,version:1};
  expect((await phone("/api/opc",{...next,account:"bob"})).status).toBe(409);
  expect((await phone("/api/opc",{action:"create",account:"alice",profile,version:1})).status).toBe(200);
  expect((await phone("/api/opc",next)).status).toBe(409);
  f.settings.opcOwners=[];
  expect((await phone("/api/opc",{...next,version:2})).status).toBe(403);
});
it("real standalone gateway advertises matched owner and lists only owner metadata without visiting or executing anything",async()=>{
  const report=await (await phone("/api/today?since=0")).json(),reminders=await (await phone("/api/reminders")).json();
  expect(report.opcAccount).toBe("alice");expect(reminders.account).toBe(report.opcAccount);
  const db=f.ledger.db;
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
