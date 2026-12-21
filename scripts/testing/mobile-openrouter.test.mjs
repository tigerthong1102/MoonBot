import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

let f, cookie, thread;
const account = "personal";
const post = (path, body = {}, session = cookie) => f.call(path, session, { account, ...body });
const send = (provider = "openrouter") => post("/send", { thread, id:randomUUID(), prompt:"translate hello", save:true, provider });
const begin = async () => new URL((await (await post("/provider/start")).json()).url);
const complete = (url, session = cookie) => post("/provider/complete", { state:url.searchParams.get("state"), code:"fixture-code" }, session);
beforeEach(async () => {
  f = await startMobileFixture();
  cookie = await f.login(account);
  thread = randomUUID();
});
afterEach(async () => f.close());

it("hides unconfigured connections and requires the original mobile session and S256 challenge", async () => {
  expect((await post("/provider/start")).status).toBe(404);
  f.settings.openRouterOAuth = true;
  const url = await begin();
  expect(url.origin + url.pathname).toBe("https://openrouter.ai/auth");
  expect(url.searchParams.get("callback_url")).toBe(f.settings.mobileOrigin + "/mobile/callback");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  const second = await f.login(account);
  expect((await complete(url, second)).status).toBe(409);
  expect((await complete(url)).status).toBe(200);
  expect(createHash("sha256").update(f.behavior.exchange.code_verifier).digest("base64url")).toBe(url.searchParams.get("code_challenge"));
  expect((await complete(url)).status).toBe(409);
  const info = await (await f.call("/threads", cookie)).json();
  expect(info.provider.connected).toBe(true);
  expect(JSON.stringify(info)).not.toContain(f.behavior.personalKey);
  expect(Buffer.from(f.ledger.db.prepare("SELECT sealed FROM mobile_provider_keys").get().sealed).includes(Buffer.from(f.behavior.personalKey))).toBe(false);
});

it("charges the user's key with no managed entitlement and pins the payer even after disconnect", async () => {
  f.settings.openRouterOAuth = true;
  await complete(await begin());
  expect(await (await send()).text()).toContain('"state":"complete"');
  expect(f.behavior.chatKeys).toEqual(["Bearer " + f.behavior.personalKey]);
  expect(f.behavior.keyCalls).toBe(0);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
  expect(f.ledger.db.prepare("SELECT cost FROM mobile_byok_usage").get().cost).toBe(100);
  expect((await post("/provider/disconnect")).status).toBe(200);
  expect((await (await send()).json()).error.code).toBe("provider_disconnected");
  expect((await (await send("managed")).json()).error.code).toBe("provider_conflict");
  expect(f.generations).toHaveLength(1);
});

it("prices a selected model on the personal key and preserves the thread payer", async () => {
  f.settings.openRouterOAuth = true;
  const alternative = {model:"fixture/personal",maxOutput:9,maxPromptUsdPerMillion:0.25,maxOutputUsdPerMillion:1};
  f.config.mobileModels = [alternative];
  f.save();
  await complete(await begin());
  const body = {thread,id:randomUUID(),prompt:"translate hello",save:true,provider:"openrouter",model:alternative.model};
  expect(await (await post("/send",body)).text()).toContain('"state":"complete"');
  expect(f.generations[0]).toMatchObject({model:alternative.model,max_tokens:9,provider:{max_price:{prompt:0.25,completion:1}}});
  expect(f.ledger.db.prepare("SELECT model,cost FROM mobile_byok_usage").get()).toEqual({model:alternative.model,cost:100});
  expect(f.ledger.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
  expect((await post("/send",{...body,id:randomUUID(),provider:"managed"})).status).toBe(409);
});

it("requires a capped provider key and drops key material on logout", async () => {
  f.settings.openRouterOAuth = true;
  for (const remaining of [null, 0]) {
    f.behavior.oauthLimit = remaining;
    expect((await complete(await begin())).status).toBe(402);
  }
  f.behavior.oauthLimit = 1;
  expect((await complete(await begin())).status).toBe(200);
  await post("/logout");
  expect(f.ledger.db.prepare("SELECT count(*) n FROM mobile_provider_keys").get().n).toBe(0);
});

it("does not restore credentials when disconnect races an in-flight exchange", async () => {
  f.settings.openRouterOAuth = true;
  const started = Promise.withResolvers(), released = Promise.withResolvers();
  f.behavior.beforeExchange = () => { started.resolve(); return released.promise; };
  const result = complete(await begin());
  await started.promise;
  await post("/provider/disconnect");
  released.resolve();
  expect((await result).status).toBe(409);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM mobile_provider_keys").get().n).toBe(0);
});


it("keeps unresolved holds across UTC days and protects history from a different session's payer", async () => {
  f.settings.openRouterOAuth = true;
  await complete(await begin());
  f.behavior.disconnect = true;
  expect(await (await send()).text()).toContain("interrupted");
  f.ledger.db.prepare("UPDATE mobile_byok_usage SET reserved=250000").run();
  expect((await send()).status).toBe(429);
  f.ledger.db.prepare("UPDATE mobile_byok_usage SET created=created-86400000").run();
  f.behavior.disconnect = false;
  expect((await send()).status).toBe(429);
  expect(await (await post("/account-usage")).json()).toMatchObject({
    byokTodayUTC:{settled:0,pending:0},byokPendingBeforeTodayUTC:250000,
  });
  f.ledger.db.prepare("UPDATE mobile_byok_usage SET cost=100").run();
  expect(await (await send()).text()).toContain("complete");
  cookie = await f.login(account);
  await complete(await begin());
  expect((await (await send()).json()).error.code).toBe("provider_conflict");
  expect(f.generations).toHaveLength(2);
});

it("retries confirmed personal credit rejections with the same ID and retains rejected attempts for rate limits", async () => {
  f.settings.openRouterOAuth = true;
  await complete(await begin());
  const body = { thread, id:randomUUID(), prompt:"hello", save:true, provider:"openrouter" };
  for (const status of [429,402]) {
    f.behavior.chatRejection = status;
    expect((await post("/send", body)).status).toBe(status);
  }
  expect(f.ledger.db.prepare("SELECT httpStatus FROM mobile_byok_rejections ORDER BY rowid").all().map(x => x.httpStatus)).toEqual([429,402]);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM mobile_byok_usage").get().n).toBe(0);
  f.behavior.chatRejection = 0;
  expect((await post("/send", { ...body, prompt:"different" })).status).toBe(409);
  expect(await (await post("/send", body)).text()).toContain('"state":"complete"');
  expect((await post("/send", body)).status).toBe(409);
  expect(f.generations).toHaveLength(1);
  f.behavior.chatRejection = 429;
  for (let i = 0; i < 7; i++) expect((await send()).status).toBe(429);
  const limited = await send();
  expect((await limited.json()).error.code).toBe("account_rate_limit");
});

it("settles personal usage when history is erased before the supplier finishes", async () => {
  f.settings.openRouterOAuth = true;
  await complete(await begin());
  f.behavior.delay = 15000;
  let supplier;
  f.behavior.onProviderStream = stream => { supplier = stream; };
  const response = await send();
  expect(response.status).toBe(200);
  f.ledger.db.exec("UPDATE mobile_history_writers SET expires=0; UPDATE mobile_turns SET created=0");
  expect((await post("/history/erase",{historyGeneration:0,confirm:"erase-standalone-history"})).status).toBe(200);
  supplier.delta("after erasure");
  supplier.finish();
  const output = await response.text();
  expect(output).not.toContain("after erasure");
  expect(output).toContain("interrupted");
  expect(f.ledger.db.prepare("SELECT cost,input,output FROM mobile_byok_usage").get()).toEqual({cost:100,input:20,output:3});
  expect(f.ledger.db.prepare("SELECT * FROM mobile_turns").all()).toEqual([]);
});

it("rejects a different payer installed by a second DB connection after the turn is admitted", async () => {
  f.settings.openRouterOAuth = true;
  await complete(await begin());
  expect(await (await send()).text()).toContain('"state":"complete"');
  const first = f.ledger.db.prepare("SELECT session,sealed,keyHash FROM mobile_provider_keys").get();
  await complete(await begin());
  const second = f.ledger.db.prepare("SELECT sealed,keyHash FROM mobile_provider_keys").get();
  expect(first.keyHash).not.toBe(second.keyHash);
  const other = new Ledger(f.file);
  const replace = other.db.prepare("UPDATE mobile_provider_keys SET sealed=?,keyHash=? WHERE session=?");
  replace.run(first.sealed,first.keyHash,first.session);
  const id = randomUUID();
  const originalTx = f.ledger.tx.bind(f.ledger);
  let rotated = false;
  f.ledger.tx = work => {
    const result = originalTx(work);
    if (!rotated && other.db.prepare("SELECT id FROM mobile_turns WHERE owner=? AND id=?").get(account,id)) {
      replace.run(second.sealed,second.keyHash,first.session);
      rotated = true;
    }
    return result;
  };
  try {
    const response = await post("/send",{thread,id,prompt:"translate hello",save:true,provider:"openrouter"});
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("provider_conflict");
    expect(rotated).toBe(true);
    expect(f.generations).toHaveLength(1);
    expect(other.db.prepare("SELECT 1 FROM mobile_byok_usage WHERE owner=? AND id=?").get(account,id)).toBeUndefined();
    expect(other.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
    expect(other.db.prepare("SELECT keyHash FROM mobile_byok_threads WHERE owner=? AND thread=?").get(account,thread).keyHash).toBe(first.keyHash);
  } finally {
    f.ledger.tx = originalTx;
    other.db.close();
  }
});

it.each([[false,0.000123,123],[false,0.0001230001,124],[false,1e-8,1],[true,0.000123,null],
  [undefined,0.000123,null],[null,0.000123,null]])("checks upstream key evidence %s and exact stream cost %s", async (upstream,cost,expected) => {
  f.settings.openRouterOAuth = true;
  await complete(await begin());
  f.behavior.usage = {is_byok:upstream,cost,cost_details:{upstream_inference_cost:upstream ? 0.0009 : null}};
  expect(await (await send()).text()).toContain('"state":"complete"');
  expect(f.ledger.db.prepare("SELECT cost,upstreamByok FROM mobile_byok_usage").get())
    .toEqual({cost:expected,upstreamByok:upstream == null ? null : Number(upstream)});
});
it.each(["before reserve","during provisioning","after claim","after personal reserve"])("does not dispatch after peer logout %s", async stage => {
  f.grant(account);
  const personal = stage === "after personal reserve";
  if (personal) {
    f.settings.openRouterOAuth = true;
    await complete(await begin());
  }
  const peer = new Ledger(f.file);
  const balance = f.ledger.summary(account).purchased;
  let revoked = false;
  const revoke = () => {
    expect(peer.db.prepare("DELETE FROM mobile_sessions WHERE owner=?").run(account).changes).toBe(1);
    revoked = true;
  };
  const reserve = f.ledger.reserve.bind(f.ledger), tx = f.ledger.tx.bind(f.ledger);
  if (stage === "before reserve") f.ledger.reserve = (...args) => { revoke(); return reserve(...args); };
  else if (stage === "during provisioning") f.behavior.beforeKey = revoke;
  else f.ledger.tx = work => {
    const result = tx(work);
    if (!revoked && peer.db.prepare(personal ? "SELECT 1 FROM mobile_byok_usage" : "SELECT 1 FROM inference_attempts WHERE preparing=0").get()) revoke();
    return result;
  };
  try {
    const response = await send(personal ? "openrouter" : "managed");
    expect(response.status).toBe(401);
    await response.text();
    expect(revoked).toBe(true);
    expect(f.generations).toHaveLength(0);
    expect(f.ledger.summary(account).purchased).toBe(balance);
    expect(peer.db.prepare("SELECT state,cost FROM requests").all()).toEqual(
      personal || stage === "before reserve" ? [] : [{state:"retryable",cost:0}]);
    for (const table of ["mobile_byok_usage","mobile_turns","inference_attempts","active_requests"])
      expect(peer.db.prepare("SELECT count(*) n FROM "+table).get().n).toBe(0);
  } finally {
    f.ledger.tx = tx;
    f.ledger.reserve = reserve;
    peer.db.close();
  }
});
