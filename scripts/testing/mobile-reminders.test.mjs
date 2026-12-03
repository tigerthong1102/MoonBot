import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { mobileReminders } from "../../apps/ai-pilot/mobile-reminders.mjs";
import { pilotServer } from "../../apps/ai-pilot/server.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

let f, alice, bob;
beforeEach(async () => { f=await startMobileFixture(); alice=await f.login("alice"); bob=await f.login("bob"); });
afterEach(async () => f.close());
const make = (extra={}) => ({id:randomUUID(),account:"alice",title:"Fixture reminder",time:"08:05",timeZone:"Asia/Ho_Chi_Minh",revision:0,...extra});
const read = (path,cookie=alice,account="alice") => f.call(path,cookie,{account,since:0});
const create = (input,cookie=alice) => f.call("/reminders/create",cookie,input);

it("validates ownership, handles response loss, caps reminders and never recreates a cancelled request", async () => {
  const input = make();
  expect((await create(input,bob)).status).toBe(409);
  expect((await create(input,null)).status).toBe(401);
  expect((await create({...input,timeZone:"Invalid/Zone"})).status).toBe(400);
  expect((await create({...input,time:"24:00"})).status).toBe(400);
  const saved = await (await create(input)).json();
  expect(saved.revision).toBe(1);
  expect(await (await create(input)).json()).toEqual(saved);
  expect((await create({...input,title:"changed"})).status).toBe(409);
  expect(await (await read("/reminders",bob,"bob")).json()).toEqual({revision:0,reminders:[]});
  expect((await f.call("/reminders/remove",bob,{...input,revision:1})).status).toBe(409);
  const remove = {...input,revision:1};
  expect((await f.call("/reminders/remove",alice,remove)).status).toBe(200);
  expect((await f.call("/reminders/remove",alice,remove)).status).toBe(200);
  expect((await create(input)).status).toBe(409);
  for (let i=0;i<24;i++) expect((await create(make({revision:2+i}))).status).toBe(200);
  expect((await create(make({revision:26}))).status).toBe(409);
  expect(f.generations).toEqual([]);
});

it("catches up on gateway restart with the phone signed out and commits the occurrence only once across workers", async () => {
  const input = make(), epoch = Date.now()-3*86400000;
  await create(input);
  await f.call("/logout",alice,{});
  f.ledger.db.prepare("UPDATE mobile_reminders SET nextAt=?").run(epoch);
  const peer = new Ledger(f.file), server=pilotServer(peer,f.settings,f.http);
  try {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const scheduler = mobileReminders(f.ledger);
    expect(scheduler.tick()).toBe(0);
    expect(peer.db.prepare("SELECT scheduledFor FROM mobile_reminder_receipts").all()).toEqual([{scheduledFor:epoch}]);
    const next = peer.db.prepare("SELECT nextAt FROM mobile_reminders").get().nextAt;
    expect(new Date(next).toISOString().slice(11,16)).toBe("01:05");
    expect(next).toBeGreaterThan(Date.now());
    alice=await f.login("alice");
    const today = await (await read("/today")).json();
    expect(today.reminders).toMatchObject([{id:input.id,title:input.title,scheduledFor:epoch}]);
    expect(today.routines).toEqual({ok:0,failed:0});
    expect(today.routineCount).toBe(0);
    expect(today.minutesSaved).toBe(0);
    expect((await (await read("/today",bob,"bob")).json()).reminders).toEqual([]);
    expect(f.generations).toEqual([]);
    expect(peer.db.prepare("SELECT * FROM requests").all()).toEqual([]);
    for (let day=0;day<35;day++) scheduler.tick(next+day*86400000);
    expect(peer.db.prepare("SELECT count(*) n FROM mobile_reminder_receipts").get().n).toBe(32);
  } finally { await new Promise(resolve=>server.close(resolve)); peer.db.close(); }
});

it("uses the shared calendar's DST policy and keeps native Today scoped to actual chat rows", async () => {
  await create(make({timeZone:"America/New_York",time:"01:30"}));
  const firstFold = Date.parse("2027-11-07T05:30:00Z");
  f.ledger.db.prepare("UPDATE mobile_reminders SET nextAt=?").run(firstFold);
  const runtime=mobileReminders(f.ledger);
  expect(runtime.tick(firstFold)).toBe(1);
  expect(runtime.tick(Date.parse("2027-11-07T06:30:00Z"))).toBe(0);
  expect(f.ledger.db.prepare("SELECT nextAt FROM mobile_reminders").get().nextAt).toBe(Date.parse("2027-11-08T06:30:00Z"));
  const email="alice@example.test";
  await f.call("/code",null,{email});
  const {token} = await (await f.call("/login",null,{client:"companion",email,otp:"12345678"})).json();
  const get=path=>fetch(f.url+path,{headers:{authorization:"Bearer "+token}});
  expect((await get("/api/today")).status).toBe(400);
  expect((await fetch(f.url+"/api/today?since=0")).status).toBe(401);
  expect((await get("/api/routines")).status).toBe(501);
  f.grant("alice");
  const thread=randomUUID();
  await (await f.call("/send",alice,{account:"alice",thread,id:randomUUID(),prompt:"Fixture chat",save:true})).text();
  const report=await (await get("/api/today?since=0")).json();
  expect(report.lines).toMatchObject([{title:"Fixture chat",botId:thread,threadId:thread,startedBy:"person",ok:true}]);
  expect(report).toMatchObject({tiles:[],routines:{ok:0,failed:0},needsYou:[],moreLines:0,routineCount:0,reminders:[]});
  expect((await (await read("/today",bob,"bob")).json()).lines).toEqual([]);
});

it("dates completed AI replies by durable finish evidence and keeps desktop receipts out of Today", async () => {
  f.grant("alice");
  const started = Promise.withResolvers();
  f.behavior.onProviderStream = stream => started.resolve(stream);
  f.behavior.delay = 12000;
  const thread = randomUUID(), id = randomUUID();
  const sending = f.call("/send",alice,{account:"alice",thread,id,prompt:"Spanning midnight",save:true});
  const stream = await started.promise;
  const midnight = new Date(); midnight.setHours(0,0,0,0);
  const before = midnight.getTime()-1;
  f.ledger.db.prepare("UPDATE mobile_turns SET created=? WHERE owner=? AND id=?").run(before,"alice",id);
  const insert = f.ledger.db.prepare("INSERT INTO mobile_turns(owner,thread,id,prompt,answer,state,created) VALUES ('alice',?,?,?, ?,?,?)");
  insert.run(thread,randomUUID(),"handed off","desktop received","desktop",Date.now());
  insert.run(thread,randomUUID(),"legacy reply","completed before upgrade","complete",Date.now());
  const report = async () => (await (await f.call("/today",alice,{account:"alice",since:midnight.getTime()})).json());
  try {
    expect((await report()).lines).toEqual([]);
    const finishStarted = Date.now();
    stream.finish();
    expect(await (await sending).text()).toContain('"state":"complete"');
    const finished = await report();
    expect(finished.lines).toHaveLength(1);
    expect(finished.lines[0]).toMatchObject({id,title:"Spanning midnight",ok:true});
    expect(finished.lines[0].at).toBeGreaterThanOrEqual(finishStarted);
    const stored = f.ledger.db.prepare("SELECT finishedAt FROM mobile_chat_completions WHERE owner=? AND id=?").get("alice",id);
    expect(finished.lines[0].at).toBe(stored.finishedAt);
    expect((await f.call("/history/erase",alice,{account:"alice",historyGeneration:0,confirm:"erase-standalone-history"})).status).toBe(200);
    expect((await report()).lines).toEqual([]);
    expect(f.ledger.db.prepare("SELECT * FROM mobile_chat_completions").all()).toEqual([]);
  } finally { await sending; }
});

it("binds native reminder mutations to the bearer owner, schedule revision and original ID", async () => {
  async function tokenFor(owner) {
    const email = owner + "@example.test";
    await f.call("/code",null,{email});
    return (await (await f.call("/login",null,{client:"companion",email,otp:"12345678"})).json()).token;
  }
  const [a,b] = await Promise.all([tokenFor("alice"),tokenFor("bob")]);
  const api = (token,path,body) => fetch(f.url+"/api/reminders"+path,{
    method:body ? "POST" : "GET", headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:body && JSON.stringify(body),
  });
  expect(await (await api(a,"")).json()).toEqual({account:"alice",revision:0,reminders:[]});
  const input = make();
  expect((await api(b,"/create",input)).status).toBe(409);
  const saved = await (await api(a,"/create",input)).json();
  expect(saved).toMatchObject({account:"alice",revision:1,reminders:[{id:input.id}]});
  expect(await (await api(a,"/create",input)).json()).toEqual(saved);
  expect((await api(a,"/remove",input)).status).toBe(409);
  expect((await api(b,"/remove",{...input,revision:1})).status).toBe(409);
  expect(await (await api(a,"")).json()).toEqual(saved);
  expect(await (await api(a,"/remove",{...input,revision:1})).json()).toEqual({account:"alice",revision:2,reminders:[]});
  expect(f.generations).toHaveLength(0);
});

it("removes only the confirmed schedule and its recorded occurrences", async () => {
  const first = make(), other = make({revision:1}), theirs = make({account:"bob"});
  await create(first);
  await create(other);
  await create(theirs,bob);
  const now = Date.now();
  f.ledger.db.prepare("UPDATE mobile_reminders SET nextAt=?").run(now-1000);
  mobileReminders(f.ledger).tick(now);
  expect((await (await read("/today")).json()).reminders.map(r=>r.id).sort()).toEqual([first.id,other.id].sort());
  const deleted = await f.call("/reminders/remove",alice,{account:"alice",id:first.id,revision:2});
  expect(deleted.status).toBe(200);
  expect((await (await read("/today")).json()).reminders.map(r=>r.id)).toEqual([other.id]);
  expect((await (await read("/today",bob,"bob")).json()).reminders.map(r=>r.id)).toEqual([theirs.id]);
});

it.each(["/today","/reminders","/reminders/create","/history/erase"])("rejects %s after logout while issuer verification is pending",async path=>{
  const saved=make();
  await create(saved);
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  f.behavior.beforeMe=()=>{started.resolve();return release.promise;};
  const pending=f.call(path,alice,{...make(),revision:1,since:0,confirm:"erase-standalone-history",historyGeneration:0});
  await started.promise;
  try {
    expect((await f.call("/logout",alice,{})).status).toBe(200);
  } finally {release.resolve();}
  const response=await pending;
  expect(response.status).toBe(401);
  expect((await response.json()).error.code).toBe("signed_out");
  expect(f.ledger.db.prepare("SELECT id FROM mobile_reminders WHERE owner=?").all("alice")).toEqual([{id:saved.id}]);
  expect(f.ledger.db.prepare("SELECT generation FROM mobile_history_generations WHERE owner=?").get("alice")).toBeUndefined();
});

it.each(["/reminders/create","/reminders/remove","/today","/history/erase","/rename","/send"])("honors a peer revocation immediately before the %s transaction",async path=>{
  const saved=make(),thread=randomUUID();
  await create(saved);
  f.ledger.db.prepare("INSERT INTO mobile_threads VALUES (?,?,?,?)").run("alice",thread,"Original",Date.now());
  const peer=new Ledger(f.file),tx=f.ledger.tx.bind(f.ledger);
  let revoked=0;
  f.ledger.tx=work=>{
    f.ledger.tx=tx;
    revoked=peer.db.prepare("DELETE FROM mobile_sessions WHERE owner=?").run("alice").changes;
    return tx(work);
  };
  try {
    const response=await f.call(path,alice,{...make(),id:path.endsWith("remove")?saved.id:randomUUID(),thread,title:"Changed",prompt:"Hello",save:true,
      revision:1,since:0,confirm:"erase-standalone-history",historyGeneration:0});
    expect(revoked).toBe(1);
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("signed_out");
    expect(peer.db.prepare("SELECT title FROM mobile_threads WHERE id=?").get(thread).title).toBe("Original");
    expect(peer.db.prepare("SELECT id FROM mobile_reminders WHERE owner=?").all("alice")).toEqual([{id:saved.id}]);
    expect(peer.db.prepare("SELECT count(*) AS n FROM mobile_history_writers").get().n).toBe(0);
    expect(peer.db.prepare("SELECT count(*) AS n FROM mobile_turns").get().n).toBe(0);
  } finally {f.ledger.tx=tx;peer.db.close();}
});
