import { Fault } from "./ledger.mjs";

const invalid = () => { throw new Fault(503,"invalid_provider_registry"); };
function nextAction(payer,state) {
  if (state === "paused" || state === "unconfigured") return null;
  if (payer === "accountWallet" && state === "configured") return "reviewWallet";
  if (payer === "personal" && state === "connectionRequired") return "connect";
  if (payer === "personal" && state === "connected") return "reviewConnection";
  invalid();
}

function label(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) invalid();
  return value;
}

function publicRoute(route) {
  const {provider,payer,credentialScope,auth,state,defaultModel} = route;
  if (!Array.isArray(route.capabilities) || route.capabilities.length !== 1 || route.capabilities[0] !== "textChat") invalid();
  if (!["accountWallet","personal"].includes(payer) || !["account","session"].includes(credentialScope)) invalid();
  if (!Array.isArray(route.models) || !route.models.length) invalid();
  const seen = new Set();
  const models = route.models.map(({model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion}) => {
    if (seen.has(model) || !Number.isSafeInteger(maxOutput) || maxOutput < 1 ||
        ![maxPromptUsdPerMillion,maxOutputUsdPerMillion].every(n => Number.isFinite(n) && n > 0)) invalid();
    seen.add(label(model));
    return {model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion};
  });
  if (!seen.has(defaultModel)) invalid();
  const action = nextAction(payer,state);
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
    const routes = engine.routes.map(publicRoute);
    if (new Set(routes.map(r => r.routeId)).size !== routes.length) invalid();
    return {instanceId:label(instanceId),driverKind:label(driverKind),displayName:label(displayName),execution,routes};
  });
  return {version:2,account,engines};
}

export function openRouterRegistration(engine,chatPaused) {
  if (engine.driverKind !== "openrouter") invalid();
  const routes = engine.routes.map(route => {
    if (route.provider !== "managed" && route.provider !== "openrouter") invalid();
    return {...route,routeId:route.provider === "managed" ? "account-wallet" : "session-openrouter",
      capabilities:engine.capabilities,auth:route.provider === "managed" ? "accountSession" : "openRouterOAuth",
      state:chatPaused ? "paused" : route.state,defaultModel:engine.defaultModel,models:engine.models};
  });
  return {...engine,displayName:"OpenRouter",routes};
}
