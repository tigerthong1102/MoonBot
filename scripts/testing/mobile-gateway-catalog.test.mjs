import { expect, it, vi } from "vitest";
import { gatewayCatalog } from "../../apps/ai-pilot/mobile-gateway-catalog.mjs";
import { openRouterDriver, providerRegistry } from "../../apps/ai-pilot/mobile-provider-registry.mjs";

const account = "alice";
const model = {model:"shared",maxOutput:64,maxPromptUsdPerMillion:2,maxOutputUsdPerMillion:5};
const wallet = {provider:"first",payer:"accountWallet",credentialScope:"account",auth:"accountSession"};
const personal = {provider:"second",payer:"personal",credentialScope:"session",auth:"fixtureOAuth"};
const selected = {account,execution:"gateway",driverKind:"alpha",instanceId:"a",routeId:"same",...wallet,
  capability:"textChat",model:"shared"};

function fixture() {
  const dispatch = vi.fn(() => { throw new Error("unexpected dispatch"); });
  const driver = (driverKind,contract,action) => ({
    driverKind,contracts:[{...contract,actions:{[contract.payer === "personal" ? "connected" : "configured"]:action,paused:null}}],
    describe:vi.fn(instance=>({
      displayName:driverKind,
      routes:[{...contract,routeId:"same",state:instance.state,capabilities:["textChat"],
        defaultModel:"shared",models:[{...model,maxOutput:instance.limit,privateNote:"internal"}],
        endpoint:"internal",selection:"executable"}],
    })),
    dispatch,
  });
  const drivers = [driver("alpha",wallet,"reviewWallet"),driver("beta",personal,"reviewConnection")];
  const instances = [["a","alpha",64],["b","alpha",32],["c","beta",16]].map(([instanceId,driverKind,limit])=>
    ({account,execution:"gateway",instanceId,driverKind,limit,state:driverKind === "alpha" ? "configured" : "connected",privateNote:"internal"}));
  return {drivers,instances,dispatch};
}

it("reviews only the exact instance, route, payer and model across two synthetic drivers",()=>{
  const {drivers,instances,dispatch} = fixture();
  const catalog = gatewayCatalog(account,instances,drivers);
  const view = catalog.describe();
  expect(view.engines.map(e=>[e.instanceId,e.driverKind,e.routes[0].action])).toEqual([
    ["a","alpha","reviewWallet"],["b","alpha","reviewWallet"],["c","beta","reviewConnection"],
  ]);
  expect(JSON.stringify(view)).not.toMatch(/internal|endpoint|executable/);
  view.engines[0].routes[0].models[0].maxOutput = 1;
  const review = catalog.review(selected);
  expect(review).toEqual({choice:selected,selection:"reviewRequired",model});
  review.model.maxOutput = 2;
  expect(catalog.review(selected).model.maxOutput).toBe(64);
  expect(catalog.review({...selected,instanceId:"b"}).model.maxOutput).toBe(32);
  expect(catalog.review({...selected,...personal,driverKind:"beta",instanceId:"c"}).model.maxOutput).toBe(16);
  expect(dispatch).not.toHaveBeenCalled();
});

it("never searches for a substitute, accepts extra transport fields or upgrades an unavailable choice",()=>{
  const {drivers,instances,dispatch} = fixture();
  const catalog = gatewayCatalog(account,instances,drivers);
  for (const change of [{account:"bob"},{execution:"desktop"},{driverKind:"beta"},{instanceId:"missing"},
    {instanceId:"c"},{routeId:"missing"},{provider:"second"},{payer:"personal"},{credentialScope:"session"},
    {auth:"fixtureOAuth"},{capability:"tools"},{model:"Shared"},{endpoint:"internal"},{key:"internal"}]) {
    expect(()=>catalog.review({...selected,...change})).toThrow("provider_selection_conflict");
  }
  for (const field of Object.keys(selected)) {
    const partial = {...selected};
    delete partial[field];
    expect(()=>catalog.review(partial)).toThrow("provider_selection_conflict");
  }
  instances[0].state = "paused";
  const refreshed = gatewayCatalog(account,instances,drivers);
  expect(refreshed.describe().engines[0].routes[0].selection).toBe("unavailable");
  expect(()=>refreshed.review(selected)).toThrow("provider_selection_conflict");
  expect(refreshed.review({...selected,instanceId:"b"}).model.maxOutput).toBe(32);
  expect(dispatch).not.toHaveBeenCalled();
});

it("rejects a foreign instance before describing it and rejects ambiguous or unregistered drivers",()=>{
  const {drivers,instances} = fixture();
  const a = instances[0], driver = drivers[0];
  expect(()=>gatewayCatalog("bob",[a],drivers)).toThrow("invalid_provider_registry");
  expect(driver.describe).not.toHaveBeenCalled();
  for (const entries of [[],[driver,driver],[{...driver,contracts:[...driver.contracts,...driver.contracts]}],
    [{...driver,describe:null}],[{...driver,contracts:[{...wallet,actions:{configured:"reviewConnection"}}]}]]) {
    expect(()=>gatewayCatalog(account,[a],entries)).toThrow("invalid_provider_registry");
  }
  expect(()=>providerRegistry(account,a,false)).toThrow("invalid_provider_registry");
});

it("uses the real OpenRouter adapter independently per account instance without changing the v2 shape",()=>{
  const engine = {account,instanceId:"one",driverKind:"openrouter",execution:"gateway",capabilities:["textChat"],
    defaultModel:model.model,models:[model],routes:[{provider:"managed",payer:"accountWallet",credentialScope:"account",state:"configured"}]};
  const second = {...engine,instanceId:"two",chatPaused:true};
  const catalog = gatewayCatalog(account,[engine,second],[openRouterDriver]);
  expect(catalog.describe().engines[0]).toEqual(providerRegistry(account,engine,false).engines[0]);
  const choice = {...selected,driverKind:"openrouter",instanceId:"one",provider:"managed",routeId:"account-wallet"};
  expect(catalog.review(choice).model).toEqual(model);
  expect(()=>catalog.review({...choice,instanceId:"two"})).toThrow("provider_selection_conflict");
  expect(()=>providerRegistry(account,{...engine,account:"bob"},false)).toThrow("invalid_provider_registry");
});

it("rejects contradictory state and action pairs even when supplied by a registered driver",()=>{
  const {drivers,instances} = fixture();
  for (const [index,state,action] of [
    [0,"unconfigured","reviewWallet"],[0,"configured",null],[0,"paused","reviewWallet"],
    [0,"connected","reviewWallet"],[0,"constructor",null],
    [1,"connectionRequired","reviewConnection"],[1,"connected","connect"],[1,"connected",null],
    [1,"unconfigured",null],[1,"paused","connect"],
  ]) {
    const driver = drivers[index];
    const instance = {...instances[index ? 2 : 0],state};
    const contracts = [{...driver.contracts[0],actions:{[state]:action}}];
    expect(()=>gatewayCatalog(account,[instance],[{...driver,contracts}])).toThrow("invalid_provider_registry");
  }
});

it("matches native label and collection bounds while preserving opaque model bytes",()=>{
  const {drivers,instances} = fixture();
  const a = instances[0], driver = drivers[0];
  const route = driver.describe(a).routes[0];
  const catalog = (ids,defaultModel=ids[0],count=1) => gatewayCatalog(account,[a],[{...driver,describe:()=>({
    displayName:"Fixture",routes:Array.from({length:count},(_,i)=>({...route,routeId:i ? String(i) : "same",
      defaultModel,models:ids.map(modelId=>({...model,model:modelId}))})),
  })}]);
  const opaque = "e\u0301";
  expect(catalog([opaque]).review({...selected,model:opaque}).model.model).toBe(opaque);
  expect(()=>catalog([opaque]).review({...selected,model:"é"})).toThrow("provider_selection_conflict");
  expect(()=>catalog([opaque],"é")).toThrow("invalid_provider_registry");
  expect(()=>catalog([opaque,"é"])).toThrow("invalid_provider_registry");
  for (const id of [" leading","trailing\u00a0","a\u0085b","a\u200db","a\u2028b","a\u2029b","a\ufffdb","\ud800","😀".repeat(129)]) {
    expect(()=>catalog([id])).toThrow("invalid_provider_registry");
  }
  const ids = ["😀".repeat(128),...Array.from({length:127},(_,i)=>String(i))];
  expect(catalog(ids).describe().engines[0].routes[0].models).toHaveLength(128);
  expect(()=>catalog([...ids,"extra"])).toThrow("invalid_provider_registry");
  expect(catalog(["one"],"one",64).describe().engines[0].routes).toHaveLength(64);
  expect(()=>catalog(["one"],"one",65)).toThrow("invalid_provider_registry");
  const many = Array.from({length:64},(_,i)=>({...a,instanceId:String(i)}));
  expect(gatewayCatalog(account,many,drivers).describe().engines).toHaveLength(64);
  expect(()=>gatewayCatalog(account,[...many,a],drivers)).toThrow("invalid_provider_registry");
  expect(()=>gatewayCatalog(account,[{...a,instanceId:opaque},{...a,instanceId:"é"}],drivers)).toThrow("invalid_provider_registry");
});

it("preserves positive JSON price ceilings that fit the native Decimal coefficient exponent",()=>{
  const {drivers,instances} = fixture();
  const driver = drivers[0], instance = instances[0], route = driver.describe(instance).routes[0];
  const read = (field,value) => gatewayCatalog(account,[instance],[{...driver,describe:()=>({
    displayName:"Fixture",routes:[{...route,models:[{...model,[field]:value}]}],
  })}]).describe().engines[0].routes[0].models[0][field];
  for (const field of ["maxPromptUsdPerMillion","maxOutputUsdPerMillion"]) {
    for (const value of [1e-128,1.1e-127,1.2345678901234567e-112,0.25,100,1e127,1.1e128,1.2345678901234567e143]) {
      expect(JSON.stringify(read(field,value))).toBe(JSON.stringify(value));
    }
    for (const value of [0,-1,NaN,Infinity,"0.25",Number.MIN_VALUE,1e-200,1e-129,1.1e-128,
      1.2345678901234567e-113,1e128,1.2345678901234567e144,Number.MAX_VALUE]) {
      expect(()=>read(field,value)).toThrow("invalid_provider_registry");
    }
  }
});
