import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { migrateMobileProviders, personalUsage } from "../../apps/ai-pilot/mobile-byok-ledger.mjs";
import { pilotServer } from "../../apps/ai-pilot/server.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

let f, cookie;
const account = "personal";
const tables = ["mobile_provider_keys","mobile_byok_threads","mobile_byok_usage","mobile_byok_rejections"];
const post = (path,body = {},url = f.url) => fetch(url + "/mobile/" + path,{
  method:"POST",headers:{cookie,origin:f.settings.mobileOrigin,"content-type":"application/json"},
  body:JSON.stringify({account,...body}),
});
const message = () => ({thread:randomUUID(),id:randomUUID(),provider:"openrouter",save:true,prompt:"hello"});

async function secondGateway(file,work) {
  const ledger = new Ledger(file);
  const server = pilotServer(ledger,f.settings,f.http);
  try {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    return await work("http://127.0.0.1:" + server.address().port,ledger.db);
  } finally {
    await new Promise(resolve => server.close(resolve));
    ledger.db.close();
  }
}

beforeEach(async () => {
  f = await startMobileFixture();
  f.settings.openRouterOAuth = true;
  cookie = await f.login(account);
  const {url} = await (await post("provider/start")).json();
  expect((await post("provider/complete",{state:new URL(url).searchParams.get("state"),code:"fixture-code"})).status).toBe(200);
});
afterEach(async () => f.close());

it("rejects unsafe or negative aggregated personal usage", () => {
  const {db} = f.ledger, now = Date.now();
  const add = db.prepare("INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,cost,provider) VALUES (?,?,?,'fixture','fixture',?,?, 'openrouter')");
  add.run(account,randomUUID(),now,Number.MAX_SAFE_INTEGER,null);
  add.run(account,randomUUID(),now - 86400000,1,null);
  expect(() => personalUsage(db,account,"openrouter",now)).toThrow("account_unavailable");
  db.prepare("DELETE FROM mobile_byok_usage WHERE owner=?").run(account);
  add.run(account,randomUUID(),now,-1,null);
  expect(() => personalUsage(db,account,"openrouter",now)).toThrow("account_unavailable");
});

it("upgrades legacy rows twice without changing keys, paid amounts or unresolved holds", async () => {
  const email = account + "@example.test";
  await f.call("/code",null,{email});
  const login = await f.call("/login",null,{email,otp:"12345678",client:"companion"});
  const {token} = await login.json();
  const paid = message(), interrupted = message();
  expect(await (await post("send",paid)).text()).toContain("complete");
  f.behavior.chatRejection = 429;
  expect((await post("send",message())).status).toBe(429);
  f.behavior.chatRejection = 0;
  f.behavior.disconnect = true;
  expect(await (await post("send",interrupted)).text()).toContain("interrupted");
  const file = join(f.dir,"legacy.sqlite");
  f.ledger.db.prepare("VACUUM INTO ?").run(file);
  const legacy = new Ledger(file);
  const db = legacy.db;
  let rows;
  try {
    db.exec("DROP INDEX mobile_byok_unsettled; ALTER TABLE mobile_byok_usage DROP COLUMN policy");
    for (const column of ["streamEvidence","reviewToken","reviewUntil","streamUSD","upstreamByok","sessionProof","reconciledAt","evidenceSource","evidenceHash"]) db.exec(`ALTER TABLE mobile_byok_usage DROP COLUMN ${column}`);
    for (const table of tables) db.exec(`ALTER TABLE ${table} DROP COLUMN provider`);
    db.exec("UPDATE mobile_byok_usage SET created=0; UPDATE mobile_byok_usage SET reserved=250000 WHERE cost IS NULL");
    rows = tables.map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  } finally {
    db.close();
  }
  for (let boot = 0; boot < 2; boot++) await secondGateway(file,async (url,db) => {
    for (const [index,table] of tables.entries()) {
      const expected = rows[index].map(row => ({...row,provider:"openrouter",...(table === "mobile_byok_usage" ? {policy:null,streamEvidence:null,reviewToken:null,reviewUntil:null,streamUSD:null,upstreamByok:null,sessionProof:null,reconciledAt:null,evidenceSource:null,evidenceHash:null} : {})}));
      expect(db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).toEqual(expected);
    }
    expect(await (await post("account-usage",{},url)).json()).toMatchObject({
      byokTodayUTC:{settled:0,pending:0},byokPendingBeforeTodayUTC:250000,
    });
    const native = await fetch(url+"/api/account-usage",{headers:{authorization:"Bearer "+token}});
    expect(await native.json()).toMatchObject({
      account,byokTodayUTC:{settled:0,pending:0},byokPendingBeforeTodayUTC:250000,
    });
    expect((await post("send",message(),url)).status).toBe(429);
    expect((await post("send",interrupted,url)).status).toBe(409);
  });
  expect(f.generations).toHaveLength(2);
});

it("rolls back every schema change if migration fails midway", () => {
  const ledger = new Ledger(":memory:");
  try {
    ledger.db.exec("CREATE TABLE mobile_provider_keys(session TEXT); CREATE TABLE mobile_byok_threads(thread TEXT)");
    expect(() => migrateMobileProviders(ledger)).toThrow(/mobile_byok_usage/);
    expect(ledger.db.prepare("PRAGMA table_info(mobile_provider_keys)").all().map(row => row.name)).toEqual(["session"]);
    expect(ledger.db.prepare("PRAGMA table_info(mobile_byok_threads)").all().map(row => row.name)).toEqual(["thread"]);
  } finally {
    ledger.db.close();
  }
});

it("shares unresolved exposure across keys and gateway connections and admits only one last reservation", async () => {
  const db = f.ledger.db;
  expect(await (await post("send",message())).text()).toContain("complete");
  const first = db.prepare("SELECT * FROM mobile_byok_usage").get();
  expect(first.provider).toBe("openrouter");
  expect(JSON.parse(first.policy)).toEqual([f.config.model,f.config.maxOutput,f.config.maxPromptUsdPerMillion,f.config.maxOutputUsdPerMillion]);
  db.prepare("UPDATE mobile_byok_usage SET created=0,keyHash='previous',cost=NULL,reserved=?").run(250000-first.reserved);
  f.behavior.delay = 15000;
  let supplier;
  f.behavior.onProviderStream = stream => { supplier = stream; };
  await secondGateway(f.file,async url => {
    const responses = await Promise.all([post("send",message()),post("send",message(),url)]);
    supplier?.finish();
    expect(responses.map(r => r.status).sort()).toEqual([200,429]);
    await Promise.all(responses.map(r => r.text()));
  });
  expect(f.generations).toHaveLength(2);
  expect(personalUsage(db,account,"openrouter",Date.now())).toEqual({settled:100,pending:0,carried:250000-first.reserved});
});

it("isolates budgets and rate windows by provider and account but keeps request IDs unique per owner", async () => {
  const db = f.ledger.db;
  const other = message();
  const seed = db.prepare("INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,provider) VALUES (?,?,?,?,?,?,?)");
  seed.run(account,other.id,0,"fixture","other",250000,"other");
  seed.run("bob",other.id,0,"fixture","other",250000,"openrouter");
  for (let i=0;i<10;i++) db.prepare(`INSERT INTO mobile_byok_rejections(owner,id,created,keyHash,model,fingerprint,httpStatus,provider)
    VALUES (?,?,?,'other','fixture','fixture',429,'other')`).run(account,randomUUID(),Date.now());
  expect((await post("send",other)).status).toBe(409);
  expect(await (await post("send",message())).text()).toContain("complete");
  expect(await (await post("account-usage")).json()).toMatchObject({
    byokTodayUTC:{settled:100,pending:0},byokPendingBeforeTodayUTC:0,
  });
  expect(f.generations).toHaveLength(1);
});

it("does not relabel, replace or disconnect another provider's binding", async () => {
  const body = message();
  expect(await (await post("send",body)).text()).toContain("complete");
  const db = f.ledger.db;
  db.exec("UPDATE mobile_byok_threads SET provider='other'; UPDATE mobile_provider_keys SET provider='other'");
  const list = await (await f.call("/threads",cookie)).json();
  expect(list.threads[0].provider).toBe("other");
  expect(list.provider.connected).toBe(false);
  expect((await post("send",{...body,id:randomUUID()})).status).toBe(409);
  expect((await post("provider/use-wallet",{thread:body.thread})).status).toBe(409);
  const {url} = await (await post("provider/start")).json();
  expect((await post("provider/complete",{state:new URL(url).searchParams.get("state"),code:"fixture-code"})).status).toBe(409);
  await post("provider/disconnect");
  expect(db.prepare("SELECT provider FROM mobile_provider_keys").get().provider).toBe("other");
  expect(db.prepare("SELECT provider FROM mobile_byok_threads").get().provider).toBe("other");
  expect(f.generations).toHaveLength(1);
});

it("preserves a recorded cost if a late stream finishes and never replays an erased personal turn", async () => {
  f.behavior.delay = 15000;
  let supplier;
  f.behavior.onProviderStream = stream => { supplier = stream; };
  const body = message();
  const response = await post("send",body);
  const db = f.ledger.db;
  db.prepare("UPDATE mobile_byok_usage SET cost=73 WHERE owner=? AND id=?").run(account,body.id);
  supplier.finish();
  expect(await response.text()).toContain("complete");
  expect(db.prepare("SELECT cost FROM mobile_byok_usage WHERE id=?").get(body.id).cost).toBe(73);
  expect((await post("history/erase",{historyGeneration:0,confirm:"erase-standalone-history"})).status).toBe(200);
  expect((await post("send",{...body,historyGeneration:1})).status).toBe(409);
  expect(db.prepare("SELECT count(*) n FROM mobile_turns").get().n).toBe(0);
  expect(f.generations).toHaveLength(1);
});

it.each(["managed","openrouter"])("blocks changing the payer after erasing a %s turn", async provider => {
  if (provider === "managed") f.grant(account);
  const body = {...message(),provider};
  expect(await (await post("send",body)).text()).toContain("complete");
  expect(await (await post("history/erase",{historyGeneration:0,confirm:"erase-standalone-history"})).json()).toEqual({historyGeneration:1});
  f.config.mobileTrial = {creditMicros:30000,days:2,maxAccounts:1};
  f.save();
  const switched = provider === "managed" ? "openrouter" : "managed";
  expect((await post("send",{...body,provider:switched,historyGeneration:1})).status).toBe(409);
  const db = f.ledger.db;
  expect(db.prepare("SELECT count(*) n FROM orders WHERE sku='mobile_trial'").get().n).toBe(0);
  expect(db.prepare("SELECT count(*) n FROM mobile_threads").get().n).toBe(0);
  expect(db.prepare("SELECT count(*) n FROM mobile_turns").get().n).toBe(0);
  expect(db.prepare("SELECT count(*) n FROM requests").get().n).toBe(Number(provider === "managed"));
  expect(db.prepare("SELECT count(*) n FROM mobile_byok_usage").get().n).toBe(Number(provider === "openrouter"));
  expect(f.generations).toHaveLength(1);
});

it("blocks an erased personal send ID on a new native wallet thread", async () => {
  f.grant(account);
  const original = message();
  expect(await (await post("send",original)).text()).toContain("complete");
  expect((await post("history/erase",{historyGeneration:0,confirm:"erase-standalone-history"})).status).toBe(200);
  const email = account + "@example.test";
  await f.call("/code",null,{email});
  const {token} = await (await f.call("/login",null,{email,otp:"12345678",client:"companion"})).json();
  const headers = {authorization:"Bearer " + token,"content-type":"application/json"};
  const {bots:[bot]} = await (await fetch(f.url+"/api/bots",{headers})).json();
  const response = await fetch(f.url+"/api/bots/"+bot.id+"/messages",{method:"POST",headers,
    body:JSON.stringify({threadId:bot.threadId,sendId:original.id,text:original.prompt})});
  expect(response.status).toBe(409);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM mobile_turns").get().n).toBe(0);
  expect(f.generations).toHaveLength(1);
});

function engine(token,id) {
  return fetch(f.url+"/v1/chat/completions",{method:"POST",
    headers:{authorization:"Bearer "+token,"content-type":"application/json","idempotency-key":id},
    body:JSON.stringify({model:f.config.model,messages:[{role:"user",content:"hello"}]})});
}

it("fences wallet engine retries against personal usage and confirmed personal rejections", async () => {
  f.grant(account);
  const token = f.ledger.issueEngineToken(account);
  const first = message(), rejected = message();
  f.behavior.disconnect = true;
  expect(await (await post("send",first)).text()).toContain("interrupted");
  expect((await engine(token,first.id)).status).toBe(409);
  f.behavior.disconnect = false;
  f.behavior.chatRejection = 429;
  expect((await post("send",rejected)).status).toBe(429);
  expect((await engine(token,rejected.id)).status).toBe(409);
  f.behavior.chatRejection = 0;
  expect(await (await post("send",rejected)).text()).toContain("complete");
  expect(f.ledger.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
  expect(f.behavior.keyCalls).toBe(0);
});

it("rechecks a competing wallet reservation after personal turn admission", async () => {
  f.grant(account);
  const body = message(), other = new Ledger(f.file);
  const tx = f.ledger.tx.bind(f.ledger);
  let reserved = false;
  f.ledger.tx = work => {
    const result = tx(work);
    if (!reserved && other.db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND id=?").get(account,body.id)) {
      other.reserve(account,body.id,"wallet-fingerprint",100,f.config.model);
      reserved = true;
    }
    return result;
  };
  try {
    expect((await post("send",body)).status).toBe(409);
    expect(reserved).toBe(true);
    expect(other.db.prepare("SELECT state FROM requests WHERE id=?").get(body.id).state).toBe("held");
    expect(other.db.prepare("SELECT count(*) n FROM mobile_byok_usage").get().n).toBe(0);
    expect(other.db.prepare("SELECT count(*) n FROM mobile_turns").get().n).toBe(0);
    expect(f.generations).toHaveLength(0);
  } finally {
    other.db.close();
  }
});

it("allows the original managed retry after a proven-unsent release but refuses another payer", async () => {
  f.grant(account);
  const body = {...message(),provider:"managed"};
  const key = f.settings.managementKey;
  f.settings.managementKey = "";
  expect((await post("send",body)).status).toBe(503);
  f.settings.managementKey = key;
  expect(f.ledger.db.prepare("SELECT state,cost FROM requests WHERE id=?").get(body.id)).toEqual({state:"retryable",cost:0});
  expect((await post("send",{...body,provider:"openrouter"})).status).toBe(409);
  expect(await (await post("send",body)).text()).toContain("complete");
  expect(f.generations).toHaveLength(1);
});

it("rechecks a competing personal reservation after wallet turn admission", async () => {
  f.grant(account);
  const body = {...message(),provider:"managed"}, other = new Ledger(f.file);
  const tx = f.ledger.tx.bind(f.ledger);
  let reserved = false;
  f.ledger.tx = work => {
    const result = tx(work);
    if (!reserved && other.db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND id=?").get(account,body.id)) {
      other.db.prepare(`INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,provider)
        VALUES (?,?,?,?,?,?,'openrouter')`).run(account,body.id,Date.now(),f.config.model,"other",100);
      reserved = true;
    }
    return result;
  };
  try {
    expect((await post("send",body)).status).toBe(409);
    expect(reserved).toBe(true);
    expect(other.db.prepare("SELECT cost,reserved FROM mobile_byok_usage WHERE id=?").get(body.id)).toEqual({cost:null,reserved:100});
    expect(other.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
    expect(other.db.prepare("SELECT count(*) n FROM mobile_turns").get().n).toBe(0);
    expect(f.generations).toHaveLength(0);
  } finally {
    other.db.close();
  }
});
