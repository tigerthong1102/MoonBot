const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export async function openRouterRequest(callback, label) {
  const verifier = random();
  const state = random();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const url = new URL("https://openrouter.ai/auth");
  url.search = new URLSearchParams({
    callback_url: callback, state, key_label: label,
    code_challenge: base64url(new Uint8Array(digest)), code_challenge_method: "S256",
  }).toString();
  return { url: url.href, state, verifier };
}

export function validReturn(pending, state, code) {
  return !!pending && typeof state === "string" && state.length === 43 && state === pending.state &&
    typeof code === "string" && /^[!-~]{1,1024}$/.test(code);
}

export async function exchangeOpenRouter(pending, state, code, send = fetch) {
  if (!validReturn(pending, state, code)) return null;
  const response = await send("https://openrouter.ai/api/v1/auth/keys", {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, code_verifier: pending.verifier, code_challenge_method: "S256" }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const key = (await response.json())?.key;
  return typeof key === "string" && /^sk-or-[a-zA-Z0-9_-]{12,500}$/.test(key) ? key : null;
}
