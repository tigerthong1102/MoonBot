import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { digest, Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { pilotServer } from "../../apps/ai-pilot/server.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

const account = "personal";
let f, cookie, id, calls, reply, data;
const post = (path,body = {},session = cookie) => f.call("/"+path,session,{account,...body});
const check = (body = {},session = cookie) => post("provider/reconcile",{id,...body},session);
const usage = async () => (await post("account-usage")).json();
const row = () => f.ledger.db.prepare("SELECT * FROM mobile_byok_usage WHERE owner=? AND id=?").get(account,id);
async function connect() {
  const {url} = await (await post("provider/start")).json();
  expect((await post("provider/complete",{state:new URL(url).searchParams.get("state"),code:"fixture-code"})).status).toBe(200);
}

beforeEach(async () => {
  f = await startMobileFixture();
  f.settings.openRouterOAuth = true;
  cookie = await f.login(account);
  await connect();
  id = randomUUID();
  f.behavior.disconnect = true;
  expect(await (await post("send",{thread:randomUUID(),id,provider:"openrouter",prompt:"hello",save:true})).text()).toContain("interrupted");
  data = {id:row().generation,external_user:f.generations[0].user,model:f.generations[0].model,
    is_byok:false,upstream_inference_cost:null,streamed:true,cancelled:false,finish_reason:"stop",total_cost:0.0001001,native_tokens_prompt:20,native_tokens_completion:3};
  calls = 0;
  reply = () => Response.json({data});
  f.behavior.generationMetadata = (url,init) => {
    calls++;
    expect(url.href).toBe("https://openrouter.ai/api/v1/generation?id="+encodeURIComponent(data.id));
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    expect(digest(init.headers.authorization)).toBe(digest("Bearer "+f.behavior.personalKey));
    return reply();
  };
});
afterEach(async () => f.close());

it("settles a carried reservation once from server-bound metadata, even after erasure", async () => {
  f.ledger.db.prepare("UPDATE mobile_byok_usage SET created=0").run();
  expect((await post("history/erase",{historyGeneration:0,confirm:"erase-standalone-history"})).status).toBe(200);
  const prior = row();
  expect(await usage()).toMatchObject({byokPendingBeforeTodayUTC:prior.reserved,
    byokReview:[{id,created:0,model:prior.model,reserved:prior.reserved}]});
  const response = await check();
  expect(response.status).toBe(200);
  const receipt = await response.json();
  expect(receipt).toEqual({id,costMicros:101,reconciledAt:expect.any(Number)});
  expect(row()).toMatchObject({cost:101,input:20,output:3,reserved:prior.reserved,evidenceSource:"openrouter-generation-v1",
    evidenceHash:expect.stringMatching(/^[a-f0-9]{64}$/),reconciledAt:receipt.reconciledAt});
  expect(await (await check()).json()).toEqual(receipt);
  expect(await usage()).toMatchObject({byokPendingBeforeTodayUTC:0,byokTodayUTC:{settled:0,pending:0},byokReview:[]});
  expect(calls).toBe(1);
  expect(f.generations).toHaveLength(1);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
});

it("enforces a carried hold after erase and reopen until settlement permits the same new send", async () => {
  f.ledger.db.prepare("UPDATE mobile_byok_usage SET created=0,reserved=250000 WHERE owner=? AND id=?").run(account,id);
  const erased = await post("history/erase",{historyGeneration:0,confirm:"erase-standalone-history"});
  expect(await erased.json()).toEqual({historyGeneration:1});
  const previous = f.ledger.db;
  await f.reopen();
  expect(previous.isOpen).toBe(false);
  expect(f.ledger.db.isOpen).toBe(true);
  f.behavior.disconnect = false;
  const next = {thread:randomUUID(),id:randomUUID(),provider:"openrouter",prompt:"next",save:true,historyGeneration:1};
  expect(await usage()).toMatchObject({byokPendingBeforeTodayUTC:250000});
  const blocked = await post("send",next);
  expect(blocked.status).toBe(429);
  expect((await blocked.json()).error.code).toBe("provider_daily_limit");
  expect(f.generations).toHaveLength(1);
  const receipt = await (await check({historyGeneration:1})).json();
  expect(receipt).toMatchObject({id,costMicros:101});
  expect(await (await check({historyGeneration:1})).json()).toEqual(receipt);
  expect(calls).toBe(1);
  expect(await usage()).toMatchObject({byokPendingBeforeTodayUTC:0});
  const admitted = await post("send",next);
  expect(admitted.status).toBe(200);
  expect(await admitted.text()).toContain("complete");
  expect(f.generations).toHaveLength(2);
  expect(row().cost).toBe(101);
  expect(f.ledger.db.prepare("SELECT cost FROM mobile_byok_usage WHERE owner=? AND id=?").get(account,next.id))
    .toEqual({cost:100});
  expect(f.ledger.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
});

it("does not take fees, generation IDs, account overrides or another session from the caller", async () => {
  const before = row();
  for (const body of [{cost:1},{generation:data.id},{account:"other"},{id:randomUUID()},{url:"https://example.invalid"}]) {
    expect((await check(body)).ok).toBe(false);
  }
  expect((await check({},await f.login(account))).ok).toBe(false);
  expect((await check({account:"other"},await f.login("other"))).ok).toBe(false);
  expect((await check({},null)).status).toBe(401);
  expect(row()).toEqual(before);
  expect(calls).toBe(0);
});

it("keeps incomplete or conflicting provider evidence pending", async () => {
  const before = row();
  for (const change of [{id:"other"},{external_user:null,user:digest(account)},{external_user:digest("other")},
    {model:"different/model"},{streamed:null},{cancelled:true},{finish_reason:null},{finish_reason:"error"},
    {is_byok:null},{is_byok:undefined},{is_byok:"false"},{total_cost:null},{total_cost:"1"},{total_cost:0},{total_cost:-1},{total_cost:1e30},
    {native_tokens_prompt:-1},{native_tokens_completion:null}]) {
    reply = () => Response.json({data:{...data,...change}});
    expect((await check()).status).toBe(409);
    expect(row()).toEqual(before);
  }
  for (const failure of [() => Response.redirect("https://example.invalid"),() => Response.json({}, {status:404}),
    () => Response.json({}, {status:401}),() => Response.json({}, {status:429}),() => Response.json({}, {status:500}),
    () => new Response("{",{headers:{"content-type":"application/json"}}),
    () => Response.json({data,padding:"x".repeat(65537)}),() => { throw Error("offline"); }]) {
    reply = failure;
    expect((await check()).status).toBe(409);
    expect(row()).toEqual(before);
  }
  expect(f.generations).toHaveLength(1);
});

it("requires original session evidence, a unique generation and a finished local turn", async () => {
  const db = f.ledger.db, original = row();
  db.exec("UPDATE mobile_byok_usage SET sessionProof=NULL");
  expect((await check()).status).toBe(409);
  expect((await usage()).byokReview).toEqual([]);
  db.prepare("UPDATE mobile_byok_usage SET sessionProof=?,generation=NULL").run(original.sessionProof);
  expect((await check()).status).toBe(409);
  db.prepare("UPDATE mobile_byok_usage SET generation=?").run(original.generation);
  db.exec("UPDATE mobile_turns SET state='running'");
  expect((await check()).status).toBe(409);
  db.exec("UPDATE mobile_turns SET state='interrupted'");
  db.prepare(`INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,provider,generation)
    VALUES ('other','other',0,'fixture','other',10,'openrouter',?)`).run(original.generation);
  expect((await check()).status).toBe(409);
  expect((await usage()).byokReview).toEqual([]);
  expect(row()).toEqual(original);
  expect(calls).toBe(0);
});

it.each(["logout","issuer","rotate","disconnect","pause","generation"])("revalidates after lookup during %s", async action => {
  reply = async () => {
    if (action === "logout") await post("logout");
    if (action === "issuer") f.tokens.clear();
    if (action === "rotate") await connect();
    if (action === "disconnect") await post("provider/disconnect");
    if (action === "pause") f.settings.openRouterOAuth = false;
    if (action === "generation") f.ledger.db.exec("UPDATE mobile_byok_usage SET generation='changed'");
    return Response.json({data});
  };
  expect((await check()).ok).toBe(false);
  expect(calls).toBe(1);
  expect(row()).toMatchObject({cost:null,reconciledAt:null,evidenceHash:null});
});

it.each([false,true])("serializes two gateways, first response reports an upstream key = %s", async upstream => {
  const other = new Ledger(f.file), server = pilotServer(other,f.settings,f.http);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  try {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    reply = async () => {
      if (calls === 1) {
        entered.resolve();
        await release.promise;
        return Response.json({data:{...data,is_byok:upstream}});
      }
      return Response.json({data});
    };
    const first = check();
    await entered.promise;
    const second = await fetch("http://127.0.0.1:"+server.address().port+"/mobile/provider/reconcile",{
      method:"POST",headers:{cookie,origin:f.settings.mobileOrigin,"content-type":"application/json"},body:JSON.stringify({account,id}),
    });
    expect(second.status).toBe(409);
    release.resolve();
    const late = await first;
    if (upstream) {
      expect(late.status).toBe(409);
      expect((await check()).status).toBe(409);
      expect(row()).toMatchObject({cost:null,upstreamByok:1});
    } else {
      expect(late.status).toBe(200);
      expect(await (await check()).json()).toEqual(await late.json());
      expect(row().cost).toBe(101);
    }
    expect(calls).toBe(1);
  } finally {
    release.resolve();
    await new Promise(resolve => server.close(resolve));
    other.db.close();
  }
});

it("keeps the hold private even when another session connects the same key", async () => {
  cookie = await f.login(account);
  f.behavior.nextPersonalKey = f.behavior.personalKey;
  await connect();
  expect((await usage()).byokReview).toEqual([]);
  expect((await check()).status).toBe(409);
  expect(row().cost).toBeNull();
  expect(calls).toBe(0);
});

it("accepts documented token counts when native counts are absent", async () => {
  reply = () => Response.json({data:{...data,finish_reason:"length",native_tokens_prompt:null,
    native_tokens_completion:null,tokens_prompt:15,tokens_completion:4}});
  expect((await check()).status).toBe(200);
  expect(row()).toMatchObject({input:15,output:4,cost:101});
});

it("preserves a stream settlement that arrives while metadata is in flight", async () => {
  reply = () => {
    f.ledger.db.exec("UPDATE mobile_byok_usage SET cost=201,input=10,output=2");
    return Response.json({data});
  };
  expect((await check()).status).toBe(409);
  expect(row()).toMatchObject({input:10,output:2,cost:201,evidenceHash:null,reconciledAt:null});
});

it("remembers an upstream key and never treats a later contradictory response as the whole bill", async () => {
  reply = () => Response.json({data:{...data,is_byok:true,upstream_inference_cost:0.0009}});
  expect((await check()).status).toBe(409);
  reply = () => Response.json({data});
  expect((await check()).status).toBe(409);
  expect(calls).toBe(1);
  expect(row()).toMatchObject({cost:null,upstreamByok:1});
});

it.each([["0.000123",123],["0.0001230001",124],["123e-6",123],["1e-400",1],
  ["9007199254.740991",Number.MAX_SAFE_INTEGER],["9007199254.74099000001",Number.MAX_SAFE_INTEGER],
  ["9007199254.74099100001",null],["9007199254.740992",null],["1e1000",null]])("rounds the original USD decimal %s", async (literal,expected) => {
  reply = () => new Response(JSON.stringify({data}).replace('"total_cost":0.0001001','"total_cost":'+literal),
    {headers:{"content-type":"application/json"}});
  expect((await check()).status).toBe(expected === null ? 409 : 200);
  expect(row().cost).toBe(expected);
});

it("keeps later duplicate generations pending in both ledgers and preserves the first receipt", async () => {
  const receipt = await (await check()).json();
  f.behavior.disconnect = false;
  f.behavior.generationId = data.id;
  const another = randomUUID();
  await (await post("send",{thread:randomUUID(),id:another,provider:"openrouter",prompt:"hello",save:true})).text();
  expect(f.ledger.db.prepare("SELECT generation,cost FROM mobile_byok_usage WHERE id=?").get(another))
    .toEqual({generation:data.id,cost:null});
  f.grant(account);
  const managed = randomUUID();
  await (await post("send",{thread:randomUUID(),id:managed,provider:"managed",prompt:"hello",save:true})).text();
  expect(f.ledger.db.prepare("SELECT generation,state,cost FROM requests WHERE id=?").get(managed))
    .toEqual({generation:data.id,state:"held",cost:null});
  expect(() => f.ledger.settle(account,managed,data.id,101)).toThrow();
  expect(await (await check()).json()).toEqual(receipt);
  expect(row().cost).toBe(101);
});

it("uses the documented generation total once when ordinary routing reports its own upstream cost", async () => {
  reply = () => Response.json({data:{...data,is_byok:false,total_cost:0.0015,usage:0.0015,
    upstream_inference_cost:0.0012,tokens_prompt:10,tokens_completion:25,provider_name:"fixture",
    created_at:new Date(row().created).toISOString(),native_finish_reason:"stop"}});
  expect((await check()).status).toBe(200);
  expect(row()).toMatchObject({cost:1500,upstreamByok:0});
});

it("keeps a late personal stream pending after a managed settlement", async () => {
  f.grant(account);
  const managed = randomUUID(), generation = "gen-" + randomUUID();
  f.ledger.reserve(account,managed,"fixture",100);
  f.ledger.settle(account,managed,generation,100);
  f.behavior.disconnect = false;
  f.behavior.generationId = generation;
  id = randomUUID();
  await (await post("send",{thread:randomUUID(),id,provider:"openrouter",prompt:"hello",save:true})).text();
  expect(row()).toMatchObject({generation,cost:null});
  expect((await check()).status).toBe(409);
  expect(calls).toBe(0);
  expect(f.ledger.db.prepare("SELECT state,cost FROM requests WHERE id=?").get(managed)).toEqual({state:"settled",cost:100});
});

async function completedWithoutFlag() {
  f.behavior.disconnect = false;
  f.behavior.separateUsage = true;
  f.behavior.usage = {is_byok:undefined,cost:data.total_cost,total_tokens:23,cost_details:{upstream_inference_cost:0.00008}};
  f.behavior.generationId = "gen-" + randomUUID();
  data.id = f.behavior.generationId;
  id = randomUUID();
  const response = await f.call("/send",cookie,{account,thread:randomUUID(),id,provider:"openrouter",prompt:"hello",save:true},
    {headers:{connection:"close"}});
  expect(await response.text()).toContain('"state":"complete"');
  expect(f.ledger.db.prepare("SELECT state,answer FROM mobile_turns WHERE id=?").get(id)).toEqual({state:"complete",answer:"Xin chào"});
  expect(f.ledger.db.prepare("SELECT count(*) n FROM mobile_history_writers").get().n).toBe(0);
}

it("returns the answer before a single background lookup and settles without another inference", async () => {
  const release = Promise.withResolvers();
  reply = () => release.promise;
  try {
    await completedWithoutFlag();
    await vi.waitFor(() => expect(calls).toBe(1),{timeout:6000});
    expect(row().cost).toBeNull();
    release.resolve(Response.json({data}));
    await vi.waitFor(() => expect(row().cost).toBe(101),{timeout:6000});
    expect((await check()).status).toBe(200);
    expect(calls).toBe(1);
    expect(f.generations).toHaveLength(2);
  } finally { release.resolve(Response.json({}, {status:404})); }
});

it("retains the answer and manual recovery when background metadata is unavailable", async () => {
  reply = () => Response.json({}, {status:404});
  await completedWithoutFlag();
  await vi.waitFor(() => expect(calls).toBe(1),{timeout:6000});
  expect(row().cost).toBeNull();
  expect((await usage()).byokReview.some(item => item.id === id)).toBe(true);
  reply = () => Response.json({data});
  expect((await check()).status).toBe(200);
  expect(f.generations).toHaveLength(2);
});

it("does not settle after issuer revocation during a background lookup", async () => {
  reply = () => { f.tokens.clear(); return Response.json({data}); };
  await completedWithoutFlag();
  await vi.waitFor(() => expect(calls).toBe(1),{timeout:6000});
  expect(row().cost).toBeNull();
  expect(f.generations).toHaveLength(2);
});

it("bounds concurrent background lookups and leaves overflow available for manual review", async () => {
  const release = Promise.withResolvers();
  f.behavior.generationMetadata = () => { calls++; return release.promise.then(() => Response.json({}, {status:404})); };
  try {
    for (let i=0;i<5;i++) await completedWithoutFlag();
    await vi.waitFor(() => expect(calls).toBe(4),{timeout:6000});
    expect((await usage()).byokReview.some(item => item.id === id)).toBe(true);
    expect(row().cost).toBeNull();
  } finally { release.resolve(); }
});

it.each(["logout","duplicate","manual"])("preserves the answer across a background %s race", async action => {
  const release = Promise.withResolvers(), received = Promise.withResolvers();
  reply = async () => {
    if (calls !== 1) return Response.json({data});
    await release.promise;
    received.resolve();
    return Response.json({data:{...data,native_tokens_completion:9}});
  };
  try {
    await completedWithoutFlag();
    await vi.waitFor(() => expect(calls).toBe(1),{timeout:6000});
    if (action === "logout") expect((await post("logout")).status).toBe(200);
    if (action === "manual") expect((await check()).status).toBe(409);
    if (action === "duplicate") {
      const other = randomUUID();
      f.behavior.usage = {is_byok:false,cost:0.0009};
      const response = await post("send",{thread:randomUUID(),id:other,provider:"openrouter",prompt:"hello",save:true});
      expect(await response.text()).toContain('"state":"complete"');
      expect(f.ledger.db.prepare("SELECT cost FROM mobile_byok_usage WHERE id=?").get(other).cost).toBeNull();
    }
    release.resolve();
    await received.promise;
    await vi.waitFor(() => expect(row().reviewToken).toBeNull());
    expect(row().cost).toBe(action === "manual" ? 101 : null);
    if (action === "manual") {
      expect(row().output).toBe(9);
      expect((await check()).status).toBe(200);
    }
    expect(f.ledger.db.prepare("SELECT state,answer FROM mobile_turns WHERE id=?").get(id)).toEqual({state:"complete",answer:"Xin chào"});
    expect(f.generations).toHaveLength(action === "duplicate" ? 3 : 2);
    expect(calls).toBe(1);
  } finally { release.resolve(); }
});

it("keeps conflicting stream and generation costs pending for both automatic and manual checks", async () => {
  reply = () => Response.json({data:{...data,total_cost:0.0001002}});
  await completedWithoutFlag();
  await vi.waitFor(() => expect(calls).toBe(1),{timeout:6000});
  expect((await check()).status).toBe(409);
  expect(row()).toMatchObject({cost:null,streamUSD:"1001e-7",evidenceHash:null});
  expect(f.generations).toHaveLength(2);
});

async function sendFrames(frames,omitDone = false) {
  id = randomUUID();
  data.id = f.behavior.generationId = "gen-" + randomUUID();
  Object.assign(f.behavior,{disconnect:false,usageFrames:frames,omitDone});
  return (await post("send",{thread:randomUUID(),id,provider:"openrouter",prompt:"hello",save:true})).text();
}

async function afterRestart(work) {
  const file = f.file + ".restart";
  f.ledger.db.prepare("VACUUM INTO ?").run(file);
  const ledger = new Ledger(file), server = pilotServer(ledger,f.settings,f.http);
  try {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const retry = () => fetch("http://127.0.0.1:"+server.address().port+"/mobile/provider/reconcile",{
      method:"POST",headers:{cookie,origin:f.settings.mobileOrigin,"content-type":"application/json"},body:JSON.stringify({account,id}),
    });
    await work(retry,() => ledger.db.prepare("SELECT * FROM mobile_byok_usage WHERE owner=? AND id=?").get(account,id));
  } finally {
    await new Promise(resolve => server.close(resolve));
    ledger.db.close();
  }
}

it.each([false,undefined])("retains the first valid cost through EOF and restart with flag %s", async flag => {
  expect(await sendFrames([{usage:{cost:0.009,is_byok:flag}}],true)).toContain("interrupted");
  expect(row()).toMatchObject({generation:data.id,streamUSD:"9e-3",cost:null,streamEvidence:null});
  await afterRestart(async (retry,read) => {
    data.total_cost = 0.000001;
    expect((await retry()).status).toBe(409);
    expect(read().cost).toBeNull();
    data.total_cost = 0.009;
    expect((await retry()).status).toBe(200);
    expect(read().cost).toBe(9000);
  });
});

it.each(["cost","generation","malformed"])("blocks conflicting %s evidence through completion and restart", async conflict => {
  const first = {usage:{cost:0.009,is_byok:false}};
  const second = conflict === "generation" ? {id:"gen-different",...first}
    : {usage:{cost:conflict === "cost" ? 0.000001 : "invalid",is_byok:false}};
  const answer = await sendFrames([first,second,first]);
  expect(answer).toContain(conflict === "generation" ? "interrupted" : "complete");
  expect(row()).toMatchObject({generation:data.id,streamUSD:"9e-3",streamEvidence:"conflict",cost:null});
  data.total_cost = 0.009;
  await afterRestart(async (retry,read) => {
    expect((await retry()).status).toBe(409);
    expect(read().cost).toBeNull();
  });
  expect(calls).toBe(0);
});

it("settles repeated matching frame evidence once", async () => {
  const frame = {usage:{cost:0.000123,is_byok:false}};
  expect(await sendFrames([frame,frame])).toContain("complete");
  expect(row()).toMatchObject({cost:123,streamUSD:"123e-6",streamEvidence:null});
});

it("persists the upstream block before an issuer outage and refuses a later false flag", async () => {
  reply = () => {
    f.behavior.authOffline = true;
    return Response.json({data:{...data,is_byok:true}});
  };
  expect((await check()).status).toBe(409);
  expect(row()).toMatchObject({upstreamByok:1,cost:null,reviewToken:null});
  f.behavior.authOffline = false;
  reply = () => Response.json({data});
  await afterRestart(async (retry,read) => {
    expect((await retry()).status).toBe(409);
    expect(read().cost).toBeNull();
  });
  expect(calls).toBe(1);
});

it("recovers an expired issuer check without letting the old worker commit or release its replacement", async () => {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  reply = () => {
    if (calls !== 1) return second.promise;
    f.behavior.beforeMe = () => { f.behavior.beforeMe = undefined; return first.promise; };
    return Response.json({data:{...data,total_cost:0.9}});
  };
  try {
    const stale = check();
    await vi.waitFor(() => expect(row().reviewUntil).toBeGreaterThan(0));
    f.ledger.db.exec("UPDATE mobile_byok_usage SET reviewUntil=0");
    const fresh = check();
    await vi.waitFor(() => expect(calls).toBe(2));
    const token = row().reviewToken;
    first.resolve();
    expect((await stale).status).toBe(409);
    expect(row()).toMatchObject({reviewToken:token,cost:null});
    second.resolve(Response.json({data}));
    expect((await fresh).status).toBe(200);
    expect(row()).toMatchObject({reviewToken:null,cost:101});
  } finally {
    first.resolve();
    second.resolve(Response.json({}, {status:404}));
  }
});

it.each(["stream","lookup"])("does not assume a crashed %s finished without contrary evidence", async phase => {
  if (phase === "stream") f.ledger.db.exec("UPDATE mobile_byok_usage SET streamEvidence='streaming'");
  else f.ledger.db.exec("UPDATE mobile_byok_usage SET reviewToken='in-flight',reviewUntil=NULL");
  await afterRestart(async (retry,read) => {
    expect((await retry()).status).toBe(409);
    expect(read().cost).toBeNull();
  });
  expect(calls).toBe(0);
});

it("triages snapshot holds without exposing identity, settling or contacting the provider", () => {
  const db = f.ledger.db;
  const report = db.prepare(readFileSync(new URL("../../apps/ai-pilot/byok-holds.sql",import.meta.url),"utf8"));
  const original = row();
  const expectGroup = first_observation => {
    const before = row();
    db.exec("PRAGMA query_only=ON");
    try {
      expect(report.all()).toEqual([{first_observation,holds:1,reserved_micro_usd:original.reserved}]);
    } finally {
      db.exec("PRAGMA query_only=OFF");
    }
    expect(row()).toEqual(before);
  };
  expectGroup("check_original_session");
  db.exec("UPDATE mobile_byok_usage SET streamEvidence='streaming'");
  for (const state of ["running","stopping"]) {
    db.prepare("UPDATE mobile_turns SET state=?").run(state);
    expectGroup("turn_in_progress");
  }
  db.exec("UPDATE mobile_turns SET state='interrupted'");
  expectGroup("stream_marker");
  db.exec("UPDATE mobile_byok_usage SET streamEvidence=NULL,reviewToken='fixture',reviewUntil=NULL");
  expectGroup("review_without_deadline");
  db.prepare("UPDATE mobile_byok_usage SET reviewUntil=?").run(Date.now()+60000);
  expectGroup("review_lease");
  db.exec("UPDATE mobile_byok_usage SET reviewUntil=1");
  expectGroup("check_original_session");
  db.exec("UPDATE mobile_byok_usage SET sessionProof=NULL");
  expectGroup("missing_session_proof");
  db.exec("UPDATE mobile_byok_usage SET generation=NULL");
  expectGroup("missing_or_invalid_generation");
  db.exec("UPDATE mobile_byok_usage SET streamEvidence='conflict'");
  expectGroup("stream_marker");
  db.exec("UPDATE mobile_byok_usage SET upstreamByok=1");
  expectGroup("upstream_flag");
  db.exec("UPDATE mobile_byok_usage SET cost=0");
  expect(report.all()).toEqual([]);
  expect(calls).toBe(0);
});

it("counts each hold once across owners and both generation indexes", () => {
  const db = f.ledger.db;
  const report = db.prepare(readFileSync(new URL("../../apps/ai-pilot/byok-holds.sql",import.meta.url),"utf8"));
  const {reserved} = row();
  db.exec(`INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,generation)
    SELECT 'other',id,created,model,keyHash,17,generation FROM mobile_byok_usage`);
  expect(report.all()).toEqual([{first_observation:"generation_collision",holds:2,reserved_micro_usd:reserved+17}]);
  db.exec("UPDATE mobile_byok_usage SET generation='different',cost=0 WHERE owner='other'");
  f.grant(account);
  const managed = randomUUID();
  f.ledger.reserve(account,managed,"fixture",100);
  f.ledger.settle(account,managed,"managed-first",100);
  db.prepare("UPDATE mobile_byok_usage SET generation='managed-first' WHERE owner=?").run(account);
  expect(report.all()).toEqual([{first_observation:"generation_collision",holds:1,reserved_micro_usd:reserved}]);
});

it("keeps a finite review lease out of session checks when SQLite cannot read subsecond time", () => {
  const db = f.ledger.db;
  db.exec("UPDATE mobile_byok_usage SET reviewToken='fixture',reviewUntil=1");
  db.function("unixepoch",(_time,_modifier) => null);
  const report = db.prepare(readFileSync(new URL("../../apps/ai-pilot/byok-holds.sql",import.meta.url),"utf8"));
  expect(report.all()).toEqual([{first_observation:"clock_unavailable",holds:1,reserved_micro_usd:row().reserved}]);
});

it("keeps an erased personal ID out of scoped wallet sends before and after reconciliation", async () => {
  f.grant(account);
  const email = account+"@example.test";
  await f.call("/code",null,{email});
  const {token} = await (await f.call("/login",null,{email,otp:"12345678",client:"companion"})).json();
  const headers = {authorization:"Bearer "+token,"content-type":"application/json"};
  async function target() {
    const {bots:[bot]} = await (await fetch(f.url+"/api/bots",{headers})).json();
    const {historyGeneration,threadInstance} = await (await fetch(f.url+"/api/threads/"+bot.threadId+"/messages?limit=1",{headers})).json();
    return {bot:bot.id,threadId:bot.threadId,historyGeneration,threadInstance};
  }
  const old = await target();
  expect((await post("history/erase",{historyGeneration:0,confirm:"erase-standalone-history"})).status).toBe(200);
  await f.reopen();
  const fresh = await target();
  expect(fresh.historyGeneration).toBe(1);
  expect(fresh.threadInstance).not.toBe(old.threadInstance);
  const send = ({bot,...scope}) => fetch(f.url+"/api/bots/"+bot+"/scoped-messages",{
    method:"POST",headers,body:JSON.stringify({...scope,account,sendId:id,text:"hello"}),
  });
  const stale = await send(old);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toEqual({error:"thread_changed"});
  const expectPayerConflict = async () => {
    const response = await send(fresh);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({error:"request_exists"});
  };
  await expectPayerConflict();
  expect(row().cost).toBeNull();
  expect(await (await check({historyGeneration:1})).json()).toMatchObject({id,costMicros:101});
  await expectPayerConflict();
  expect(row().cost).toBe(101);
  expect(calls).toBe(1);
  expect(f.generations).toHaveLength(1);
  for (const table of ["requests","mobile_turns","mobile_history_writers"])
    expect(f.ledger.db.prepare("SELECT count(*) n FROM "+table).get().n).toBe(0);
});
