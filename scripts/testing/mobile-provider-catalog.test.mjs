import { afterEach, beforeEach, expect, it } from "vitest";
import { gatewayCatalog } from "../../apps/ai-pilot/mobile-gateway-catalog.mjs";
import { openRouterDriver } from "../../apps/ai-pilot/mobile-provider-registry.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

function projectDescriptions(account,descriptions) {
  return gatewayCatalog(account,descriptions.map(engine=>({...engine,account})),
    [{...openRouterDriver,describe:engine=>engine}]).describe();
}

let f;
beforeEach(async () => { f = await startMobileFixture(); });
afterEach(async () => { await f.close(); });

async function nativeLogin(account) {
  const email = account + "@example.test";
  await f.call("/code",null,{email});
  const response = await f.call("/login",null,{email,otp:"12345678",client:"companion"});
  return (await response.json()).token;
}
function native(token,path = "/api/mobile-providers") {
  return fetch(f.url + path,{headers:{authorization:"Bearer " + token}});
}
const wallet = {provider:"managed",payer:"accountWallet",credentialScope:"account",state:"configured"};

it("reports only the implemented gateway and explicit model ceilings without changing legacy instances", async () => {
  const token = await nativeLogin("alice");
  const extra = {model:"other/text",maxOutput:17,maxPromptUsdPerMillion:0.25,maxOutputUsdPerMillion:1};
  f.config.mobileModels = [{...extra,privateNote:"internal"}];
  f.settings.openRouterOAuth = true;
  f.save();
  const response = await native(token);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const {model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion} = f.config;
  expect(await response.json()).toEqual({version:1,account:"alice",engines:[{
    instanceId:"startupbot-text",driverKind:"openrouter",execution:"gateway",capabilities:["textChat"],
    defaultModel:model,models:[{model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion},extra],routes:[wallet],
  }]});
  expect(await (await native(token,"/api/instances")).json()).toEqual({instances:[{
    instanceId:"startupbot-text",driverKind:"openrouter",displayName:"StartupBot",snapshot:{state:"available"},
    models:{default:model,options:[model,extra.model].map(id => ({id,label:id}))},
  }]});
  expect(f.behavior.keyCalls).toBe(0);
  expect(f.generations).toHaveLength(0);
});

it("reflects configuration changes without granting credit or promising admission", async () => {
  const token = await nativeLogin("alice");
  const state = async () => (await (await native(token)).json()).engines[0].routes[0].state;
  f.settings.managementKey = undefined;
  expect(await state()).toBe("unconfigured");
  f.settings.managementKey = "fixture";
  f.settings.masterKey = "invalid";
  expect(await state()).toBe("unconfigured");
  f.config.managedLimits.enabled = false;
  f.save();
  expect(await state()).toBe("paused");
  delete f.config.managedLimits;
  f.save();
  expect(await state()).toBe("paused");
  expect(f.behavior.keyCalls).toBe(0);
});

it("scopes personal connections to one verified browser session and hides disabled routes", async () => {
  const first = await f.login("alice"), second = await f.login("alice"), bob = await f.login("bob");
  const read = async cookie => (await f.call("/providers",cookie)).json();
  expect((await read(first)).engines[0].routes).toEqual([wallet]);
  f.settings.openRouterOAuth = true;
  const post = (path,body = {}) => f.call("/provider/" + path,first,{account:"alice",...body});
  const {url} = await (await post("start")).json();
  expect((await post("complete",{state:new URL(url).searchParams.get("state"),code:"fixture-code"})).status).toBe(200);
  const personal = {provider:"openrouter",payer:"personal",credentialScope:"session",state:"connectionRequired"};
  const connected = await read(first);
  expect(connected.engines[0].routes).toEqual([wallet,{...personal,state:"connected"}]);
  expect(JSON.stringify(connected)).not.toContain(f.behavior.personalKey);
  expect((await read(second)).engines[0].routes).toEqual([wallet,personal]);
  expect((await read(bob)).account).toBe("bob");
  expect((await read(bob)).engines[0].routes).toEqual([wallet,personal]);
  await post("disconnect");
  expect((await read(first)).engines[0].routes).toEqual([wallet,personal]);
  f.settings.openRouterOAuth = false;
  expect((await read(first)).engines[0].routes).toEqual([wallet]);
});

it("requires the matching transport and a live issuer session", async () => {
  const cookie = await f.login("alice"), token = await nativeLogin("alice");
  expect((await f.call("/providers",null)).status).toBe(401);
  expect((await fetch(f.url + "/api/mobile-providers",{headers:{cookie}})).status).toBe(401);
  expect((await native(token,"/mobile/providers")).status).toBe(401);
  f.tokens.clear();
  expect((await native(token)).status).toBe(401);
  expect((await f.call("/providers",cookie)).status).toBe(401);
});

it("keeps v1 intact and exposes only verified-session gateway routes in v2",async()=>{
  const token=await nativeLogin("alice");
  f.settings.openRouterOAuth=true;
  const before=await (await native(token)).json();
  const path="/api/mobile-providers/v2";
  const response=await native(token,path);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const registry=await response.json();
  expect(registry).toEqual({version:2,account:"alice",engines:[{
    instanceId:"startupbot-text",driverKind:"openrouter",displayName:"OpenRouter",execution:"gateway",
    routes:[{...wallet,routeId:"account-wallet",selection:"reviewRequired",auth:"accountSession",action:"reviewWallet",capabilities:["textChat"],
      defaultModel:f.config.model,models:before.engines[0].models}],
  }]});
  expect(await (await native(token)).json()).toEqual(before);
  f.config.disabledMobileSkills=["chat"];
  f.save();
  expect((await (await native(token,path)).json()).engines[0].routes[0]).toMatchObject({state:"paused",action:null,selection:"unavailable"});
  expect((await native(token,"/mobile/providers/v2")).status).toBe(401);
  f.tokens.clear();
  expect((await native(token,path)).status).toBe(401);
  expect(f.generations).toHaveLength(0);
  expect(f.behavior.keyCalls).toBe(0);
});

it("makes browser OAuth actions session-specific without exposing a key or changing native eligibility",async()=>{
  const a=await f.login("alice"),b=await f.login("alice"),token=await nativeLogin("alice");
  f.settings.openRouterOAuth=true;
  const read=async cookie=>(await (await f.call("/providers/v2",cookie)).json()).engines[0].routes;
  const start=await (await f.call("/provider/start",a,{account:"alice"})).json();
  expect((await f.call("/provider/complete",a,{account:"alice",state:new URL(start.url).searchParams.get("state"),code:"fixture-code"})).status).toBe(200);
  const routes=await read(a);
  expect(routes[1]).toMatchObject({provider:"openrouter",payer:"personal",credentialScope:"session",
    routeId:"session-openrouter",selection:"reviewRequired",auth:"openRouterOAuth",state:"connected",action:"reviewConnection"});
  expect(JSON.stringify(routes)).not.toContain(f.behavior.personalKey);
  expect((await read(b))[1]).toMatchObject({state:"connectionRequired",action:"connect",selection:"unavailable"});
  expect((await (await native(token,"/api/mobile-providers/v2")).json()).engines[0].routes).toHaveLength(1);
});

it("keeps models and payment choices local to each registered instance and excludes adapter internals",()=>{
  const model={model:"same-name",maxOutput:32,maxPromptUsdPerMillion:1,maxOutputUsdPerMillion:2,privateNote:"internal"};
  const route={...wallet,routeId:"wallet",auth:"accountSession",capabilities:["textChat"],
    defaultModel:model.model,models:[model],privateNote:"internal"};
  const second={...route,routeId:"personal",provider:"openrouter",payer:"personal",credentialScope:"session",auth:"openRouterOAuth",state:"connectionRequired",
    defaultModel:"other",models:[{...model,model:"other"}]};
  const engine={instanceId:"a",driverKind:"openrouter",displayName:"One",execution:"gateway",routes:[route,second],privateNote:"internal"};
  const another={...engine,instanceId:"b",routes:[{...route,models:[{...model,maxOutput:64}]}]};
  const registry=projectDescriptions("alice",[engine,another]);
  expect(JSON.stringify(registry)).not.toContain("internal");
  expect(registry.engines.map(e=>e.routes.map(r=>[r.action,r.models.map(m=>[m.model,m.maxOutput])]))).toEqual([
    [["reviewWallet",[["same-name",32]]],["connect",[["other",32]]]],
    [["reviewWallet",[["same-name",64]]]],
  ]);
  for (const entries of [[engine,engine],[{...engine,displayName:"bad\u007f"}],[{...engine,displayName:"bad\n"}],[{...engine,execution:"desktop"}],[{...engine,routes:[route,route]}],
    [{...engine,routes:[{...route,defaultModel:"missing"}]}],[{...engine,routes:[{...route,capabilities:["tools"]}]}]])
    expect(()=>projectDescriptions("alice",entries)).toThrow("invalid_provider_registry");
});

it("rejects mismatched route identity even when chat is paused",()=>{
  const model={model:"fixture",maxOutput:32,maxPromptUsdPerMillion:1,maxOutputUsdPerMillion:2};
  const engine={instanceId:"example",driverKind:"openrouter",displayName:"Example",execution:"gateway",
    capabilities:["textChat"],defaultModel:model.model,models:[model]};
  const personal={provider:"openrouter",payer:"personal",credentialScope:"session",state:"connected"};
  for (const [route,changes] of [
    [wallet,[{provider:"openrouter"},{payer:"personal"},{credentialScope:"session"},{state:"connected"}]],
    [personal,[{provider:"managed"},{payer:"accountWallet"},{credentialScope:"account"},{state:"configured"},{state:"unconfigured"}]],
  ]) {
    for (const change of changes)
      expect(()=>openRouterDriver.describe({...engine,chatPaused:true,routes:[{...route,...change}]})).toThrow("invalid_provider_registry");
    const registered={...engine,...openRouterDriver.describe({...engine,chatPaused:false,routes:[route]})};
    for (const change of [...changes,{auth:"other"}])
      expect(()=>projectDescriptions("alice",[{...registered,routes:[{...registered.routes[0],...change}]}])).toThrow("invalid_provider_registry");
    expect(()=>projectDescriptions("alice",[{...registered,driverKind:"unknown"}])).toThrow("invalid_provider_registry");
  }
});
