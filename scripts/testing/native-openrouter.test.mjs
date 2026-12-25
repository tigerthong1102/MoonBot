import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

let f, token;
const account="owner";
async function login(who=account) {
  const email=who+"@example.test";
  await f.call("/code",null,{email});
  return (await (await f.call("/login",null,{client:"companion",email,otp:"12345678"})).json()).token;
}
function call(action,params={},auth=token) {
  return fetch(f.url+"/api/mobile-openrouter",{method:"POST",
    headers:{authorization:"Bearer "+auth,"content-type":"application/json"},
    body:JSON.stringify({action,account,...params})});
}
async function ok(...args) {
  const r=await call(...args),data=await r.json();
  expect([r.status,data.error]).toEqual([200,undefined]);
  expect(data).toMatchObject({account,provider:"openrouter",payer:"personal"});
  return data;
}
async function connect(auth=token) {
  const url=new URL((await ok("start",{},auth)).url);
  expect(url.origin).toBe("https://openrouter.ai");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("callback_url")).toBe(f.settings.mobileOrigin+"/mobile/openrouter-return");
  const state=url.searchParams.get("state");
  const result=await ok("complete",{state,code:"fixture"},auth);
  expect(result.connected).toBe(true);
  expect(JSON.stringify(result)).not.toContain(f.behavior.personalKey);
  return state;
}
function request(catalog,choice=catalog.models.at(-1)) {
  return {provider:"openrouter",payer:"personal",save:true,id:randomUUID(),prompt:"Draft an agenda",
    historyGeneration:catalog.historyGeneration,model:choice.model,modelQuote:choice.quote};
}
beforeEach(async()=>{
  f=await startMobileFixture();
  f.settings.openRouterOAuth=true;
  token=await login();
});
afterEach(async()=>{await f.close();});

it("returns an authorization response only to the fixed app destination and validates the original session",async()=>{
  const url=new URL((await ok("start")).url);
  const state=url.searchParams.get("state");
  const returned=await f.call("/openrouter-return?code=fixture&state="+state+"&next=https://example.test",null,null,{redirect:"manual"});
  expect(returned.status).toBe(303);
  expect(returned.headers.get("location")).toBe("startupbot-openrouter://oauth/complete?state="+state+"&code=fixture");
  expect(returned.headers.get("cache-control")).toBe("no-store");
  expect((await f.call("/openrouter-return?state="+state+"&code=1&code=2",null,null,{redirect:"manual"})).status).toBe(400);
  const callback={state,code:"fixture"};
  expect((await call("complete",callback,await login())).status).toBe(409);
  expect((await ok("complete",callback)).connected).toBe(true);
  expect((await call("complete",callback)).status).toBe(409);
  expect((await ok("disconnect")).connected).toBe(false);
  expect((await call("models")).status).toBe(409);
  expect(f.generations).toEqual([]);
});

it("identifies computer-only requests before personal inference",async()=>{
  await connect();
  const body = request(await ok("models"));
  const response = await call("ask",{...body,prompt:"Open Excel"});
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({computerNeeded:true});
  expect(f.generations).toEqual([]);
  const stale = await call("ask",{...body,historyGeneration:body.historyGeneration+1});
  expect(stale.status).toBe(409);
  expect(await stale.json()).not.toHaveProperty("computerNeeded");
});

it("shows all entries and uses exactly the chosen personal route with a saved answer and cost",async()=>{
  await connect();
  const data=Array.from({length:512},(_,n)=>({id:"vendor/other-"+n}));
  data.push({id:"openai/gpt-6.3-astra",pricing:{prompt:"0.000008",completion:"0.00004"},
    architecture:{input_modalities:["text"],output_modalities:["text"]},top_provider:{max_completion_tokens:512}});
  f.behavior.catalog=()=>Response.json({data});
  const catalog=await ok("models");
  expect(catalog.models.map(m=>m.model)).toEqual(data.map(m=>m.id));
  expect(catalog.models[0].unavailable).toBe(true);
  expect(JSON.stringify(catalog)).not.toContain(f.behavior.personalKey);
  const turn=request(catalog);
  expect((await call("ask",{...turn,model:catalog.models[0].model})).status).toBe(409);
  const reply=await ok("ask",turn);
  expect(reply).toMatchObject({id:turn.id,model:turn.model,answer:"Xin chào",state:"complete",cost:100});
  expect((await call("ask",turn)).status).toBe(409);
  expect(f.generations).toHaveLength(1);
  expect(f.generations[0]).toMatchObject({model:turn.model,max_tokens:512,provider:{max_price:{prompt:8,completion:40}}});
  expect(f.behavior.chatKeys).toEqual(["Bearer "+f.behavior.personalKey]);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
  expect(f.ledger.db.prepare("SELECT answer FROM mobile_turns WHERE thread=? AND id=?").get(reply.threadId,turn.id).answer).toBe(reply.answer);
});

it("rejects a changed payer, price, scope or session before any inference",async()=>{
  await connect();
  const turn=request(await ok("models"));
  for(const bad of [{payer:"managed"},{provider:"managed"},{modelQuote:undefined},{save:false},{key:"not-accepted"},
    {thread:randomUUID()},{historyGeneration:1},{modelQuote:"expired"},{account:"other"}])
    expect([400,409]).toContain((await call("ask",{...turn,...bad})).status);
  const second=await login();
  await connect(second);
  expect((await call("ask",turn,second)).status).toBe(409);
  await ok("disconnect");
  await connect();
  expect((await call("ask",turn)).status).toBe(409);
  expect(f.generations).toHaveLength(0);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM mobile_threads").get().n).toBe(0);
});
it("does not enable OAuth on an unconfigured host or use another owner's connection",async()=>{
  expect((await call("status",{},await login("other"))).status).toBe(409);
  f.settings.openRouterOAuth=false;
  expect(await ok("status")).toMatchObject({connected:false,enabled:false});
  expect((await call("start")).status).toBe(404);
  expect((await call("models")).status).toBe(404);
  expect(f.generations).toHaveLength(0);
});

it("does not reuse a code after cancelling native setup or a list that completed after disconnect",async()=>{
  const state=new URL((await ok("start")).url).searchParams.get("state");
  await ok("disconnect");
  expect((await f.call("/openrouter-return?code=fixture&state="+state,null,null,{redirect:"manual"})).status).toBe(409);
  await connect();
  const started=Promise.withResolvers(), finish=Promise.withResolvers();
  f.behavior.catalog=async()=>{started.resolve();await finish.promise;return Response.json({data:[]});};
  const late=call("models");
  await started.promise;
  await ok("disconnect");
  finish.resolve();
  expect((await late).status).toBe(409);
  expect(f.generations).toHaveLength(0);
});

it("leaves uncertain costs pending and never charges the wallet",async()=>{
  await connect();
  f.behavior.usage={cost:null};
  const reply=await ok("ask",request(await ok("models")));
  expect(reply.cost).toBeNull();
  expect(reply.reserved).toBeGreaterThan(0);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
});
