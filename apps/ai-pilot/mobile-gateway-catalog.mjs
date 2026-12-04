import { Fault } from "./ledger.mjs";

export const invalidRegistry = () => { throw new Fault(503,"invalid_provider_registry"); };
const refuse = () => { throw new Fault(409,"provider_selection_conflict"); };

function label(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 256 ||
      Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) invalidRegistry();
  return value;
}

export function contractFor(contracts,route) {
  if (!route || !Array.isArray(contracts) || contracts.some(c => !c?.actions)) invalidRegistry();
  const matches = contracts.filter(c => c.provider === route.provider && c.payer === route.payer &&
    c.credentialScope === route.credentialScope);
  if (matches.length !== 1 || typeof route.state !== "string" || !Object.hasOwn(matches[0].actions,route.state)) invalidRegistry();
  return matches[0];
}

function publicRoute(contracts,route) {
  const contract = contractFor(contracts,route);
  const {provider,payer,credentialScope,auth,state,defaultModel} = route;
  if (!Array.isArray(route.capabilities) || route.capabilities.length !== 1 || route.capabilities[0] !== "textChat") invalidRegistry();
  if (auth !== contract.auth || !Array.isArray(route.models) || !route.models.length) invalidRegistry();
  const seen = new Set();
  const models = Array.from(route.models,entry => {
    if (!entry) invalidRegistry();
    const {model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion} = entry;
    if (seen.has(model) || !Number.isSafeInteger(maxOutput) || maxOutput < 1 ||
        ![maxPromptUsdPerMillion,maxOutputUsdPerMillion].every(n => Number.isFinite(n) && n > 0)) invalidRegistry();
    seen.add(label(model));
    return {model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion};
  });
  if (!seen.has(defaultModel)) invalidRegistry();
  const action = contract.actions[state];
  if (![null,"connect","reviewWallet","reviewConnection"].includes(action)) invalidRegistry();
  const wallet = payer === "accountWallet" && credentialScope === "account" && auth === "accountSession" &&
    (action === null || action === "reviewWallet");
  const personal = payer === "personal" && credentialScope === "session" && auth !== "accountSession" && action !== "reviewWallet";
  if ((!wallet && !personal) || (state === "paused" && action !== null)) invalidRegistry();
  return {routeId:label(route.routeId),provider:label(provider),payer,credentialScope,auth:label(auth),
    state:label(state),action,selection:action === "reviewWallet" || action === "reviewConnection" ? "reviewRequired" : "unavailable",
    capabilities:["textChat"],defaultModel,models};
}

const choiceFields = ["account","execution","driverKind","instanceId","routeId","provider","payer","credentialScope","auth","capability","model"];

export function gatewayCatalog(account,instances,drivers) {
  if (typeof account !== "string" || !account.trim() || !Array.isArray(instances) || !Array.isArray(drivers)) invalidRegistry();
  const adapters = new Map();
  for (const driver of drivers) {
    const kind = label(driver?.driverKind);
    if (adapters.has(kind) || typeof driver.describe !== "function" || !Array.isArray(driver.contracts)) invalidRegistry();
    adapters.set(kind,driver);
  }
  const byId = new Map();
  for (const instance of instances) {
    if (!instance) invalidRegistry();
    const {instanceId,driverKind,execution} = instance;
    const driver = adapters.get(driverKind);
    if (instance.account !== account || !driver || execution !== "gateway" || byId.has(label(instanceId))) invalidRegistry();
    const description = driver.describe(instance);
    if (!Array.isArray(description?.routes) || !description.routes.length) invalidRegistry();
    const routes = Array.from(description.routes,route => publicRoute(driver.contracts,route));
    if (new Set(routes.map(r => r.routeId)).size !== routes.length) invalidRegistry();
    byId.set(instanceId,{instanceId,driverKind,displayName:label(description.displayName),execution,routes});
  }
  return {
    describe:() => structuredClone({version:2,account,engines:[...byId.values()]}),
    review(choice) {
      if (!choice || typeof choice !== "object" || Array.isArray(choice) || Object.keys(choice).length !== choiceFields.length ||
          !choiceFields.every(field => Object.hasOwn(choice,field) && typeof choice[field] === "string")) refuse();
      const engine = byId.get(choice.instanceId);
      if (choice.account !== account || !engine || choice.execution !== engine.execution || choice.driverKind !== engine.driverKind) refuse();
      const route = engine.routes.find(r => r.routeId === choice.routeId);
      if (!route || route.selection !== "reviewRequired" || !route.capabilities.includes(choice.capability) ||
          ["provider","payer","credentialScope","auth"].some(field => choice[field] !== route[field])) refuse();
      const model = route.models.find(m => m.model === choice.model);
      if (!model) refuse();
      return {choice:Object.fromEntries(choiceFields.map(field => [field,choice[field]])),selection:route.selection,model:{...model}};
    },
  };
}
