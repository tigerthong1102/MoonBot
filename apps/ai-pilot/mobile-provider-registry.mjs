import { Fault } from "./ledger.mjs";

const invalid = () => { throw new Fault(503,"invalid_provider_registry"); };
const contracts = [
  {driverKind:"openrouter",provider:"managed",payer:"accountWallet",credentialScope:"account",auth:"accountSession",
    actions:{configured:"reviewWallet",paused:null,unconfigured:null}},
  {driverKind:"openrouter",provider:"openrouter",payer:"personal",credentialScope:"session",auth:"openRouterOAuth",
    actions:{connected:"reviewConnection",connectionRequired:"connect",paused:null}},
];

function contractFor(driverKind,route) {
  const contract = contracts.find(c => c.driverKind === driverKind && c.provider === route.provider &&
    c.payer === route.payer && c.credentialScope === route.credentialScope);
  if (!contract || typeof route.state !== "string" || !Object.hasOwn(contract.actions,route.state)) invalid();
  return contract;
}

function label(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 256 || Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) invalid();
  return value;
}

function publicRoute(driverKind,route) {
  const {provider,payer,credentialScope,auth,state,defaultModel} = route;
  if (!Array.isArray(route.capabilities) || route.capabilities.length !== 1 || route.capabilities[0] !== "textChat") invalid();
  const contract = contractFor(driverKind,route);
  if (auth !== contract.auth) invalid();
  if (!Array.isArray(route.models) || !route.models.length) invalid();
  const seen = new Set();
  const models = route.models.map(({model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion}) => {
    if (seen.has(model) || !Number.isSafeInteger(maxOutput) || maxOutput < 1 ||
        ![maxPromptUsdPerMillion,maxOutputUsdPerMillion].every(n => Number.isFinite(n) && n > 0)) invalid();
    seen.add(label(model));
    return {model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion};
  });
  if (!seen.has(defaultModel)) invalid();
  const action = contract.actions[state];
  return {routeId:label(route.routeId),provider:label(provider),payer:label(payer),credentialScope:label(credentialScope),auth:label(auth),
    state,action,selection:action === "reviewWallet" || action === "reviewConnection" ? "reviewRequired" : "unavailable",
    capabilities:["textChat"],defaultModel,models};
}

export function providerRegistry(account, registrations) {
  const instances = new Set();
  const engines = registrations.map(engine => {
    const {instanceId,driverKind,displayName,execution} = engine;
    if (instances.has(instanceId) || execution !== "gateway" || !Array.isArray(engine.routes) || !engine.routes.length) invalid();
    instances.add(instanceId);
    const routes = engine.routes.map(route => publicRoute(driverKind,route));
    if (new Set(routes.map(r => r.routeId)).size !== routes.length) invalid();
    return {instanceId:label(instanceId),driverKind:label(driverKind),displayName:label(displayName),execution,routes};
  });
  return {version:2,account,engines};
}

export function openRouterRegistration(engine,chatPaused) {
  if (engine.driverKind !== "openrouter") invalid();
  const routes = engine.routes.map(route => {
    const contract = contractFor(engine.driverKind,route);
    if (route.auth !== undefined && route.auth !== contract.auth) invalid();
    return {...route,routeId:route.provider === "managed" ? "account-wallet" : "session-openrouter",
      capabilities:engine.capabilities,auth:contract.auth,
      state:chatPaused ? "paused" : route.state,defaultModel:engine.defaultModel,models:engine.models};
  });
  return {...engine,displayName:"OpenRouter",routes};
}
