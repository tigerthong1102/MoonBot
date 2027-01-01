import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

let f, cookie;
beforeEach(async () => {
  f = await startMobileFixture();
  cookie = await f.login("alice");
});
afterEach(async () => { await f.close(); });
const batch = (changes={}) => ({account:"alice",historyGeneration:0,thread:null,count:100,mascotBody:"animal-dog",requestId:randomUUID(),...changes});
const roster = async () => (await f.call("/threads",cookie)).json();
const create = body => f.call("/agent-batch",cookie,body);

it("creates the first verified Ken and 100 dog agents without billing and replays only that batch", async () => {
  const payload = batch();
  expect(await roster()).toMatchObject({agentBatch:{first:true,threads:[]},threads:[]});
  const response = await create(payload);
  expect(response.status).toBe(200);
  const receipt = {createdCount:100,requestId:payload.requestId};
  expect(await response.json()).toEqual(receipt);
  expect(await (await create(payload)).json()).toEqual(receipt);
  const data = await roster();
  expect(data.threads).toHaveLength(101);
  expect(data.agentBatch.first).toBe(false);
  expect(data.agentBatch.threads).toHaveLength(1);
  const [thread] = data.agentBatch.threads;
  expect(data.threads.find(t=>t.id===thread).title).toBe("Ken");
  expect(f.ledger.db.prepare("SELECT count(*) AS n FROM mobile_agent_looks WHERE owner='alice' AND mascotBody='animal-dog'").get().n).toBe(100);
  expect((await create(batch())).status).toBe(409);
  expect((await create({...payload,thread,count:99})).status).toBe(409);
  expect(await (await create({...payload,thread})).json()).toEqual(receipt);
  expect((await roster()).threads).toHaveLength(101);
  expect(f.generations).toHaveLength(0);
  expect(f.behavior.keyCalls).toBe(0);
  expect(f.ledger.db.prepare("SELECT COUNT(*) AS n FROM mobile_turns").get().n).toBe(0);
});

it("uses server membership for a BYOK conversation and rejects spoofed names, stale scope and shop feeds", async () => {
  const thread = randomUUID();
  const db = f.ledger.db;
  db.prepare("INSERT INTO mobile_threads VALUES(?,?,?,?)").run("alice",thread,"Notes",Date.now());
  db.prepare("INSERT INTO mobile_byok_threads(owner,thread,keyHash,provider) VALUES (?,?,?,'openrouter')").run("alice",thread,"fixture");
  expect((await roster()).agentBatch).toEqual({first:false,threads:[thread]});
  expect((await create(batch({thread,count:2,mascotBody:undefined}))).status).toBe(200);
  const agent = (await roster()).threads.find(t=>t.id!==thread);
  db.prepare("UPDATE mobile_threads SET title='Ken' WHERE id=?").run(agent.id);
  expect((await roster()).agentBatch.threads).toEqual([thread]);
  expect((await create(batch({thread:agent.id}))).status).toBe(409);
  expect((await create(batch({thread:randomUUID()}))).status).toBe(409);
  expect((await create(batch({thread,historyGeneration:1}))).status).toBe(409);
  expect((await create(batch({thread,account:"bob"}))).status).toBe(409);
  expect((await f.call("/agent-batch",await f.login("bob"),batch({account:"bob",thread}))).status).toBe(409);
  db.prepare("INSERT INTO mobile_turns(owner,thread,id,prompt,answer,state,created) VALUES(?,?,?,?,?,'zalo_shop',?)")
    .run("alice",thread,randomUUID(),"fixture","fixture",Date.now());
  expect((await roster()).agentBatch.threads).toEqual([]);
  expect((await create(batch({thread}))).status).toBe(409);
  expect((await roster()).threads).toHaveLength(3);
  expect(f.generations).toHaveLength(0);
  expect(f.behavior.chatKeys).toHaveLength(0);
});

it("requires an authenticated cookie, same origin, an exact batch and workspace metadata", async () => {
  const payload = batch();
  expect((await f.call("/agent-batch",null,payload)).status).toBe(401);
  expect((await f.call("/agent-batch",cookie,payload,{headers:{origin:"https://other.example.test"}})).status).toBe(403);
  expect((await create({...payload,count:undefined,name:"Ken"})).status).toBe(400);
  expect((await create({...payload,name:"Ken"})).status).toBe(400);
  expect((await create({...payload,thread:undefined})).status).toBe(400);
  expect((await create({...payload,count:101})).status).toBe(400);
  expect((await roster()).threads).toEqual([]);
  f.settings.accountWorkspaceMetadataPreview = false;
  await f.reopen();
  expect((await roster()).agentBatch).toBeUndefined();
  expect((await create(payload)).status).toBe(404);
  expect((await roster()).threads).toEqual([]);
});

it("keeps commercial-only mode closed even when metadata preview is configured", async () => {
  f.settings.commercialOnly = true;
  await f.reopen();
  expect((await create(batch())).status).toBe(404);
  expect((await roster()).agentBatch).toBeUndefined();
});

it("excludes group conversations and does not bootstrap an existing workspace as first-time Ken", async () => {
  const thread = randomUUID(), group = randomUUID(), db = f.ledger.db;
  db.prepare("INSERT INTO mobile_threads VALUES(?,?,?,?)").run("alice",thread,"Ken",Date.now());
  db.prepare("INSERT INTO mobile_account_groups VALUES(?,?,?,?,?)").run("alice",group,"Ken",Date.now(),randomUUID());
  db.prepare("INSERT INTO mobile_account_group_threads VALUES(?,?,?)").run("alice",group,thread);
  expect(await roster()).toMatchObject({threads:[],agentBatch:{first:false,threads:[]}});
  expect((await create(batch({thread}))).status).toBe(409);
  expect((await create(batch())).status).toBe(409);
  expect(db.prepare("SELECT COUNT(*) AS n FROM mobile_account_agents").get().n).toBe(0);
});

it.each(["logout","erase"])("checks session and history after the appearance lookup during %s", async action => {
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  f.behavior.appearance = async owner => {
    started.resolve();
    await resume.promise;
    return Response.json({owner,mascot:"animal-cat"});
  };
  const creating = create(batch());
  await started.promise;
  const changed = action === "logout" ? await f.call("/logout",cookie,{}) :
    await f.call("/history/erase",cookie,{account:"alice",historyGeneration:0,confirm:"erase-standalone-history"});
  resume.resolve();
  expect(changed.status).toBe(200);
  expect((await creating).status).toBe(action === "logout" ? 401 : 409);
  expect(f.ledger.db.prepare("SELECT COUNT(*) AS n FROM mobile_account_agents").get().n).toBe(0);
});
