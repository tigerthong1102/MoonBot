import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { once } from "node:events";
import { pilotServer } from "../../apps/ai-pilot/server.mjs";
import { Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

let f, cookie;
const account = "personal";
const post = (path,body = {},url = f.url) => fetch(url + "/mobile/" + path,{
  method:"POST",headers:{cookie,origin:f.settings.mobileOrigin,"content-type":"application/json"},
  body:JSON.stringify({account,...body}),
});
const message = () => ({thread:randomUUID(),id:randomUUID(),provider:"openrouter",save:true,prompt:"hello"});

beforeEach(async () => {
  f = await startMobileFixture();
  f.settings.openRouterOAuth = true;
  cookie = await f.login(account);
  const {url} = await (await post("provider/start")).json();
  expect((await post("provider/complete",{state:new URL(url).searchParams.get("state"),code:"fixture-code"})).status).toBe(200);
});
afterEach(async () => f.close());

it.each(["managed","openrouter"])("blocks changing the payer after erasing a turn paid by %s", async provider => {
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
      other.db.prepare(`INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved)
        VALUES (?,?,?,?,?,?)`).run(account,body.id,Date.now(),f.config.model,"other",100);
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

it.each(["managed","openrouter"])("keeps an unresolved %s ID across erase, UTC rollover and gateway restart", async provider => {
  f.grant(account);
  f.behavior.disconnect = true;
  const body = {...message(),provider};
  expect(await (await post("send",body)).text()).toContain("interrupted");
  expect((await post("history/erase",{historyGeneration:0,confirm:"erase-standalone-history"})).status).toBe(200);
  const table = provider === "managed" ? "requests" : "mobile_byok_usage";
  f.ledger.db.prepare(`UPDATE ${table} SET created=created-86400000 WHERE owner=? AND id=?`).run(account,body.id);
  const read = db => db.prepare(`SELECT * FROM ${table} WHERE owner=? AND id=?`).get(account,body.id);
  const hold = read(f.ledger.db);
  expect(hold.cost).toBeNull();
  const snapshot = f.file + ".restart";
  f.ledger.db.prepare("VACUUM INTO ?").run(snapshot);
  const reopened = new Ledger(snapshot);
  const server = pilotServer(reopened,f.settings,f.http);
  try {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const url = "http://127.0.0.1:" + server.address().port;
    for (const payer of ["managed","openrouter"]) {
      expect((await post("send",{...body,provider:payer,historyGeneration:1},url)).status).toBe(409);
    }
    expect(read(reopened.db)).toEqual(hold);
    expect(reopened.db.prepare("SELECT count(*) n FROM mobile_turns").get().n).toBe(0);
    expect(f.generations).toHaveLength(1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    reopened.db.close();
  }
});

it("allows another owner to use the same ID with their wallet", async () => {
  const body = message();
  expect(await (await post("send",body)).text()).toContain("complete");
  f.grant("other");
  const other = await f.login("other");
  const response = await f.call("/send",other,{...body,account:"other",provider:"managed"});
  expect(await response.text()).toContain("complete");
  expect(f.generations).toHaveLength(2);
});

it.each(["key","pin"])("rejects a changed %s between admission and personal reservation", async change => {
  const body = message();
  const db = f.ledger.db;
  const original = db.prepare("SELECT sealed,keyHash FROM mobile_provider_keys").get();
  const {url} = await (await post("provider/start")).json();
  expect((await post("provider/complete",{state:new URL(url).searchParams.get("state"),code:"fixture-code"})).status).toBe(200);
  const replacement = db.prepare("SELECT sealed,keyHash FROM mobile_provider_keys").get();
  db.prepare("UPDATE mobile_provider_keys SET sealed=?,keyHash=?").run(original.sealed,original.keyHash);
  const other = new Ledger(f.file);
  const tx = f.ledger.tx.bind(f.ledger);
  let changed = false;
  f.ledger.tx = work => {
    const result = tx(work);
    if (!changed && other.db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND id=?").get(account,body.id)) {
      if (change === "key") other.db.prepare("UPDATE mobile_provider_keys SET sealed=?,keyHash=?").run(replacement.sealed,replacement.keyHash);
      else other.db.prepare("UPDATE mobile_byok_threads SET keyHash=? WHERE owner=? AND thread=?").run(replacement.keyHash,account,body.thread);
      changed = true;
    }
    return result;
  };
  try {
    expect((await post("send",body)).status).toBe(409);
    expect(changed).toBe(true);
    expect(db.prepare("SELECT count(*) n FROM mobile_byok_usage").get().n).toBe(0);
    expect(db.prepare("SELECT count(*) n FROM mobile_turns").get().n).toBe(0);
    expect(f.generations).toHaveLength(0);
  } finally {
    other.db.close();
  }
});

it("rechecks a wallet thread created by another gateway before personal admission", async () => {
  const body = message(), other = new Ledger(f.file);
  const check = f.ledger.assertRequestPayer.bind(f.ledger);
  const tx = f.ledger.tx.bind(f.ledger);
  let checked = false, created = false;
  f.ledger.assertRequestPayer = (...args) => {
    check(...args);
    checked = true;
  };
  f.ledger.tx = work => {
    if (checked && !created) {
      other.db.prepare("INSERT INTO mobile_threads(owner,id,title,updated) VALUES (?,?,?,?)").run(account,body.thread,"wallet",Date.now());
      created = true;
    }
    return tx(work);
  };
  try {
    expect((await post("send",body)).status).toBe(409);
    expect(created).toBe(true);
    expect(other.db.prepare("SELECT title FROM mobile_threads WHERE owner=? AND id=?").get(account,body.thread).title).toBe("wallet");
    expect(other.db.prepare("SELECT count(*) n FROM mobile_turns").get().n).toBe(0);
    expect(f.generations).toHaveLength(0);
  } finally {
    other.db.close();
  }
});

it.each(["managed","openrouter"])("keeps the selected model after rejected sends and conflicting %s retries", async provider => {
  f.grant(account);
  const alternate = {model:"fixture/alternate",maxOutput:37,maxPromptUsdPerMillion:0.5,maxOutputUsdPerMillion:2};
  f.config.mobileModels = [alternate];
  f.save();
  const first = {...message(),provider};
  expect(await (await post("send",first)).text()).toContain("complete");
  const selected = () => f.ledger.db.prepare("SELECT model FROM mobile_thread_models WHERE owner=? AND thread=?").get(account,first.thread).model;
  const retry = {...first,id:randomUUID(),prompt:"retry"};
  const key = f.settings.managementKey;
  const reject = async body => {
    if (provider === "managed") f.settings.managementKey = "";
    else f.behavior.chatRejection = 429;
    expect((await post("send",body)).status).toBe(provider === "managed" ? 503 : 429);
    f.settings.managementKey = key;
    f.behavior.chatRejection = 0;
  };
  await reject(retry);
  expect((await post("send",{...retry,model:alternate.model})).status).toBe(409);
  expect(selected()).toBe(f.config.model);
  await reject({...retry,id:randomUUID(),model:alternate.model});
  expect(selected()).toBe(f.config.model);
  expect(await (await post("send",{...retry,id:randomUUID()})).text()).toContain("complete");
  expect(f.generations.at(-1).model).toBe(f.config.model);
});
