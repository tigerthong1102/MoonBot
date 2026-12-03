import { randomUUID } from "node:crypto";
import { afterEach,beforeEach,expect,it } from "vitest";
import { Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

let f,alice,bob,thread,turn,input,generation;
const content="Line\r\n🌱 cafe\u0301";
const call=(op,body={},cookie=alice,account="alice")=>f.call("/excerpts/"+op,cookie,{account,historyGeneration:account==="alice"?generation:0,...body});
async function source() {
  const args={thread,turn,part:"answer"};
  const {instance,fingerprint,revision}=await (await call("prepare",args)).json();
  return {...args,instance,fingerprint,revision,start:6,end:8,consent:"save-selected-excerpt"};
}
function seed(owner) {
  f.ledger.db.prepare("INSERT INTO mobile_threads VALUES (?,?,?,?)").run(owner,thread,owner+" chat",Date.now());
  f.ledger.db.prepare("INSERT INTO mobile_turns VALUES (?,?,?,?,?,?,?)").run(owner,thread,turn,"User text",content,"complete",Date.now());
}
beforeEach(async()=>{
  f=await startMobileFixture();alice=await f.login("alice");bob=await f.login("bob");
  generation=0;thread=randomUUID();turn=randomUUID();seed("alice");seed("bob");
  input=await source();
});
afterEach(async()=>f.close());

it("saves explicit original UTF-16 ranges, cites the correct owner and forgets without stale resurrection",async()=>{
  expect((await (await call("list")).json()).items).toEqual([]);
  const [a,b]=await Promise.all([call("save",input),call("save",input)]);
  const saved=await a.json();
  expect(await b.json()).toEqual(saved);
  expect((await (await call("citation",{id:saved.id})).json())).toMatchObject({quote:"🌱",content,start:6,end:8,title:"alice chat",turn,thread});
  expect((await call("citation",{id:saved.id},bob,"bob")).status).toBe(404);
  expect((await call("save",input,bob,"bob")).status).toBe(409);
  expect((await call("list",{account:"alice"},bob)).status).toBe(409);
  expect(await (await call("list",{},bob,"bob")).json()).toEqual({revision:0,items:[]});
  expect((await call("forget",{id:saved.id,revision:0})).status).toBe(409);
  expect((await call("forget",saved)).ok).toBe(true);
  expect((await call("save",input)).status).toBe(409);
  expect((await call("citation",{id:saved.id})).status).toBe(404);
  expect(f.generations).toEqual([]);
});

it.each(["delete","erase"])("cascades %s and rejects old selection against a recreated identical source",async kind=>{
  const saved=await (await call("save",input)).json();
  const result=kind==="delete"?await f.call("/delete",alice,{account:"alice",thread}):
    await f.call("/history/erase",alice,{account:"alice",historyGeneration:0,confirm:"erase-standalone-history"});
  expect(result.ok).toBe(true);
  if (kind==="erase") generation++;
  expect((await call("citation",{id:saved.id})).status).toBe(404);
  seed("alice");
  if (kind==="erase") expect((await call("prepare",{thread,turn,part:"answer",historyGeneration:0})).status).toBe(409);
  const fresh=await source();
  expect(fresh.instance).not.toBe(input.instance);
  expect((await call("save",{...input,revision:fresh.revision})).status).toBe(409);
  expect((await (await call("list")).json()).items).toEqual([]);
  expect((await call("prepare",{thread,turn,part:"answer"},bob,"bob")).ok).toBe(true);
});

it("refuses fabricated, unconfirmed, stale, oversized, split-surrogate and non-final selections",async()=>{
  for(const patch of [{consent:""},{start:7},{end:7},{end:6},{start:-1},{end:3000},{quote:"fake"},{content:"fake"},{start:1.1}])
    expect((await call("save",{...input,...patch})).status).toBe(400);
  expect((await call("save",{...input,fingerprint:"invented"})).status).toBe(409);
  const update=f.ledger.db.prepare("UPDATE mobile_turns SET state=?,answer=? WHERE owner='alice' AND id=?");
  update.run("running",content,turn);
  expect((await call("prepare",{thread,turn,part:"answer"})).status).toBe(404);
  update.run("complete","x".repeat(2100),turn);
  expect((await call("save",input)).status).toBe(409);
  input=await source();
  expect((await call("save",{...input,start:0,end:2001})).status).toBe(400);
  for(let i=1;i<=100;i++) expect((await call("save",{...input,start:0,end:i,revision:i-1})).ok).toBe(true);
  expect((await (await call("save",{...input,start:0,end:101,revision:100})).json()).error.code).toBe("excerpt_full");
});

it("shares the owner library with an authenticated native companion and displays exact canonical text",async()=>{
  const email="alice@example.test";
  await f.call("/code",null,{email});
  const {token}=await (await f.call("/login",null,{client:"companion",email,otp:"12345678"})).json();
  const native=(op,body)=>fetch(f.url+"/api/excerpts/"+op,{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({historyGeneration:0,...body})});
  const saved=await (await native("save",{...input,account:"alice",start:6,end:content.length})).json();
  expect((await (await call("list")).json()).items[0].quote).toBe("🌱 cafe\u0301");
  expect((await native("citation",{id:saved.id,account:"bob"})).status).toBe(409);
  expect((await native("forget",{...saved,account:"alice"})).ok).toBe(true);
  expect((await (await call("list")).json()).items).toEqual([]);
});

it("blocks a stale prepare when a peer erases and recreates the same source before transaction admission",async()=>{
  const peer=new Ledger(f.file),tx=f.ledger.tx.bind(f.ledger);
  f.ledger.tx=work=>{
    f.ledger.tx=tx;
    peer.tx(()=>{
      peer.db.prepare("DELETE FROM mobile_threads WHERE owner='alice'").run();
      peer.db.prepare("INSERT OR REPLACE INTO mobile_history_generations VALUES ('alice',1)").run();
      peer.db.prepare("INSERT INTO mobile_threads VALUES (?,?,?,?)").run("alice",thread,"replacement",Date.now());
      peer.db.prepare("INSERT INTO mobile_turns VALUES (?,?,?,?,?,?,?)").run("alice",thread,turn,"new","private replacement","complete",Date.now());
    });
    return tx(work);
  };
  try {
    const response=await call("prepare",{thread,turn,part:"answer"});
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("history_changed");
    expect(peer.db.prepare("SELECT count(*) n FROM mobile_excerpt_sources WHERE owner='alice'").get().n).toBe(0);
  } finally {f.ledger.tx=tx;peer.db.close();}
});
