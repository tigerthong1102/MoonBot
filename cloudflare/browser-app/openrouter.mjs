import {exchangeOpenRouter, openRouterRequest} from "../../electron/openrouter-pkce.mjs";
import {checkConnection} from "./providers.mjs";

export const callback = "/auth/openrouter/callback";
export const flowCookie = "__Host-sb-openrouter";

export async function startOpenRouter(vault, sid) {
  const {url, verifier, state} = await openRouterRequest("https://app.startupbot.ai"+callback, "StartupBot Web");
  return vault.set(Response.json({url, state}), flowCookie, {sid, state, verifier}, 600);
}

export async function connectProvider(vault, sid, data) {
  if (!data?.oauth) return checkConnection(data);
  const pending = await vault.get(flowCookie);
  if (!pending || pending.sid !== sid || data.provider !== "openrouter" || data.key !== undefined)
    return {error:403};
  const key = await exchangeOpenRouter(pending, data.oauth.state, data.oauth.code);
  return key ? checkConnection({provider:"openrouter", key, model:data.model, autoModel:data.autoModel}) : {error:422};
}

// The popup never sees the verifier, API key, account cookie contents or draft.
// Only the originating page completes the POST using its original session binding.
export function callbackPage() {
  const nonce = crypto.randomUUID();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>StartupBot · OpenRouter</title></head>
<body><p>Return to StartupBot to finish connecting to OpenRouter.</p>
<script nonce="${nonce}">
const q = new URLSearchParams(location.search);
history.replaceState(null, "", location.pathname);
const state = q.get("state");
if (q.getAll("state").length === 1 && /^[a-zA-Z0-9_-]{43}$/.test(state)) {
  const channel = new BroadcastChannel("startupbot.openrouter." + state);
  const code = q.getAll("code").length === 1 && !q.has("error") ? q.get("code") : null;
  channel.onmessage = e => { if (e.data === "received") { channel.close(); window.close(); } };
  channel.postMessage({state, code});
}
</script></body></html>`;
  return new Response(html, {headers:{
    "content-type":"text/html; charset=utf-8", "referrer-policy":"no-referrer",
    "x-frame-options":"DENY", "cache-control":"private, no-store, no-transform",
    "content-security-policy":"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; script-src 'nonce-"+nonce+"'"
  }});
}
