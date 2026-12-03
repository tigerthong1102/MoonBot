import { afterEach, beforeEach, expect, it } from "vitest";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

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
