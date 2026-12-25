// Server-only preparation for a registered, hosted Sign in with ChatGPT client.
// No production route until the partner grants and inference target are known.
// Never accept configuration, callback origins, or plan credentials from the UI.
import { createRemoteJWKSet, jwtVerify } from "jose";

const issuer = "https://auth.openai.com";
const callback = "https://app.startupbot.ai/auth/openai/callback";
const jwks = createRemoteJWKSet(new URL("/.well-known/jwks.json", issuer));
const required = ["resource.invoke", "chatgpt.tokens.use.direct"];
const bytes = value => new TextEncoder().encode(value);
const url64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
const random = () => url64(crypto.getRandomValues(new Uint8Array(32)));
const digest = async value => url64(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes(value))));

// The store is private and server-side. take(state, binding) must atomically
// return and consume ONE matching, unexpired record. Bind to the initiating
// browser AND the current StartupBot account, never to an email from a URL.
export function prepareChatGPT(config, store, { keys = jwks, send = fetch } = {}) {
  if (!config?.planApproved || !config.clientId || !config.clientSecret ||
      config.authMethod !== "client_secret_post" || config.redirectUri !== callback ||
      !required.every(scope => config.grants?.includes(scope))) return null;
  const { clientId, clientSecret } = config;
  const scope = ["openid", "profile", "email", ...required].join(" ");
  return {
    async start(binding) {
      if (!binding) throw Error("Missing browser session");
      const state = random(), nonce = random(), verifier = random();
      const expires = Date.now()+600000;
      await store.save(state, await digest(binding), {clientId,nonce,verifier,expires});
      const url = new URL("/api/accounts/authorize",issuer);
      url.search = new URLSearchParams({
        client_id:clientId,redirect_uri:callback,response_type:"code",scope,
        state,nonce,code_challenge_method:"S256",code_challenge:await digest(verifier)
      }).toString();
      return url;
    },
    async finish(url, binding) {
      const q = url.searchParams;
      if (!binding || url.origin+url.pathname!==callback || q.getAll("state").length!==1)
        throw Error("Invalid sign-in callback");
      const tx = await store.take(q.get("state"),await digest(binding));
      if (!tx || tx.clientId!==clientId || tx.expires<=Date.now()) throw Error("Start a new sign-in");
      if (q.has("error") || !q.get("code") || q.getAll("code").length!==1 ||
          (q.has("iss") && q.get("iss")!==issuer) || (q.has("client_id") && q.get("client_id")!==clientId))
        throw Error("Sign-in cancelled or invalid");
      const res = await send(issuer+"/api/accounts/oauth/token",{
        method:"POST",redirect:"error",signal:AbortSignal.timeout(15000),
        body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,grant_type:"authorization_code",
          code:q.get("code"),redirect_uri:callback,code_verifier:tx.verifier})
      });
      if (!res.ok) throw Error("ChatGPT authorization failed");
      const token = await res.json();
      const {payload} = await jwtVerify(token.id_token,keys,{issuer,audience:clientId,algorithms:["RS256"],
        requiredClaims:["exp","iat","sub","nonce"]});
      if (payload.nonce!==tx.nonce || !payload.sub ||
          ((payload.azp || Array.isArray(payload.aud) && payload.aud.length>1) && payload.azp!==clientId))
        throw Error("Unexpected ChatGPT identity");
      const granted = new Set(String(token.scope||"").split(/\s+/));
      if (!required.every(name => granted.has(name)) || token.token_type?.toLowerCase()!=="bearer" ||
          typeof token.access_token!=="string" || !token.access_token || !Number.isSafeInteger(token.expires_in) || token.expires_in<=0)
        throw Error("ChatGPT plan not authorized");
      // This result belongs in a server-side credential store only. Never
      // serialize it to the browser, or feed it into the API key adapter.
      return {kind:"chatgpt-plan",subject:payload.sub,accessToken:token.access_token,expires:Date.now()+token.expires_in*1000};
    }
  };
}
