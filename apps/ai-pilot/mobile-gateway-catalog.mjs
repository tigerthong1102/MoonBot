import { Fault } from "./ledger.mjs";

export const invalidRegistry = () => { throw new Fault(503,"invalid_provider_registry"); };
const refuse = () => { throw new Fault(409,"provider_selection_conflict"); };

function label(value) {
  if (typeof value !== "string" || !value || value.length > 256 || value !== value.trim() ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\uFFFD]/u.test(value)) invalidRegistry();
  return value;
}

function distinct(labels) {
  if (new Set(labels.map(value => label(value).normalize("NFC"))).size !== labels.length) invalidRegistry();
}

const walletActions = {configured:"reviewWallet",unconfigured:null,paused:null};
const personalActions = {connected:"reviewConnection",connectionRequired:"connect",paused:null};

function expectedAction({payer,credentialScope,auth},state) {
  let actions;
  if (payer === "accountWallet" && credentialScope === "account" && auth === "accountSession") actions = walletActions;
  else if (payer === "personal" && credentialScope === "session" && auth !== "accountSession") actions = personalActions;
  else invalidRegistry();
  if (!Object.hasOwn(actions,state)) invalidRegistry();
  return actions[state];
}

export function contractFor(contracts,route) {
  if (!route || !Array.isArray(contracts) || contracts.some(c => !c?.actions)) invalidRegistry();
  const matches = contracts.filter(c => c.provider === route.provider && c.payer === route.payer &&
    c.credentialScope === route.credentialScope);
  if (matches.length !== 1 || typeof route.state !== "string" || !Object.hasOwn(matches[0].actions,route.state)) invalidRegistry();
  const action = expectedAction(matches[0],route.state);
  if (matches[0].actions[route.state] !== action) invalidRegistry();
  return {auth:matches[0].auth,action};
}

function decimalPrice(value) {
  if (!Number.isFinite(value) || value <= 0) return false;
  const [mantissa,exponent] = value.toExponential().split("e");
  const fractionalDigits = mantissa.split(".")[1]?.length ?? 0;
  // Foundation Decimal decodes the JSON coefficient with a signed 8-bit base-ten exponent.
  const coefficientExponent = Number(exponent) - fractionalDigits;
  return coefficientExponent >= -128 && coefficientExponent <= 127;
}

function publicRoute(contracts,route) {
  const contract = contractFor(contracts,route);
  const {provider,payer,credentialScope,auth,state,defaultModel} = route;
  if (!Array.isArray(route.capabilities) || route.capabilities.length !== 1 || route.capabilities[0] !== "textChat") invalidRegistry();
  const personal = provider === "openrouter" && payer === "personal" && auth === "openRouterOAuth";
  const empty = personal && (state === "connectionRequired" || state === "paused") && defaultModel === null;
  if (auth !== contract.auth || !Array.isArray(route.models) || (!empty && !route.models.length) ||
      route.models.length > (personal ? 8192 : 128)) invalidRegistry();
  const models = Array.from(route.models,entry => {
    if (!entry) invalidRegistry();
    const {model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion} = entry;
    if (!Number.isSafeInteger(maxOutput) || maxOutput < 1 ||
        ![maxPromptUsdPerMillion,maxOutputUsdPerMillion].every(value => (personal && value === 0) || decimalPrice(value))) invalidRegistry();
    return {model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion};
  });
  distinct(models.map(entry => entry.model));
  if (empty ? models.length : !models.some(entry => entry.model === defaultModel)) invalidRegistry();
  const action = contract.action;
  return {routeId:label(route.routeId),provider:label(provider),payer,credentialScope,auth:label(auth),
    state:label(state),action,selection:action === "reviewWallet" || action === "reviewConnection" ? "reviewRequired" : "unavailable",
    capabilities:["textChat"],defaultModel,models};
}

const choiceFields = ["account","execution","driverKind","instanceId","routeId","provider","payer","credentialScope","auth","capability","model"];

export function gatewayCatalog(account,instances,drivers) {
  if (typeof account !== "string" || !account.trim() || !Array.isArray(instances) || instances.length > 64 || !Array.isArray(drivers)) invalidRegistry();
  const adapters = new Map();
  for (const driver of drivers) {
    const kind = label(driver?.driverKind);
    if (adapters.has(kind) || typeof driver.describe !== "function" || !Array.isArray(driver.contracts)) invalidRegistry();
    adapters.set(kind,driver);
  }
  distinct(Array.from(instances,instance => instance?.instanceId));
  const byId = new Map();
  for (const instance of instances) {
    if (!instance) invalidRegistry();
    const {instanceId,driverKind,execution} = instance;
    const driver = adapters.get(driverKind);
    if (instance.account !== account || !driver || execution !== "gateway") invalidRegistry();
    const description = driver.describe(instance);
    if (!Array.isArray(description?.routes) || !description.routes.length || description.routes.length > 64) invalidRegistry();
    const routes = Array.from(description.routes,route => publicRoute(driver.contracts,route));
    distinct(routes.map(r => r.routeId));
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
