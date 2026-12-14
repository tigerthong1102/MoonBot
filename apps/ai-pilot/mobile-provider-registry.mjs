import { contractFor, gatewayCatalog, invalidRegistry } from "./mobile-gateway-catalog.mjs";

const contracts = [
  {provider:"managed",payer:"accountWallet",credentialScope:"account",auth:"accountSession",
    actions:{configured:"reviewWallet",paused:null,unconfigured:null}},
  {provider:"openrouter",payer:"personal",credentialScope:"session",auth:"openRouterOAuth",
    actions:{connected:"reviewConnection",connectionRequired:"connect",paused:null}},
];

export const openRouterDriver = {
  driverKind:"openrouter",
  contracts,
  describe(engine) {
    if (engine.driverKind !== "openrouter" || !Array.isArray(engine.routes)) invalidRegistry();
    const routes = engine.routes.map(route => {
      const contract = contractFor(contracts,route);
      if (route.auth !== undefined && route.auth !== contract.auth) invalidRegistry();
      const personal = route.provider === "openrouter";
      const models = personal ? engine.personalModels ?? [] : engine.models;
      const defaultModel = personal ? (models.find(row => row.model === engine.defaultModel) ?? models[0])?.model ?? null : engine.defaultModel;
      return {...route,routeId:route.provider === "managed" ? "account-wallet" : "session-openrouter",
        capabilities:engine.capabilities,auth:contract.auth,
        state:engine.chatPaused || (route.state === "connected" && !models.length) ? "paused" : route.state,defaultModel,models};
    });
    return {displayName:"OpenRouter",routes};
  },
};

export function providerRegistry(account,engine,chatPaused) {
  if (engine.account !== undefined && engine.account !== account) invalidRegistry();
  return gatewayCatalog(account,[{...engine,account,chatPaused}],[openRouterDriver]).describe();
}
