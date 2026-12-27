// The native app owns all credential fields. This page serves only the issuer's
// Turnstile widget. No credentials, session tokens or device grants enter it.
export function mobileCheck(key: string, web = false): Response {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const host = "https://challenges.cloudflare.com";
  const policy = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", web ? "frame-ancestors https://app.startupbot.ai" : "frame-ancestors 'none'",
    `style-src 'nonce-${nonce}'`, `script-src 'nonce-${nonce}' ${host}`,
    `frame-src ${host}`, `connect-src ${host}`,
  ].join("; ");
  const html = `<!doctype html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">body { margin: 0; color-scheme: light dark; }</style>
</head><body><div id="check"></div>
<script nonce="${nonce}">
// The issuer widget must be provisioned in Invisible mode. Stop on a
// configuration mismatch instead of waiting for a user interaction.
let settled = false;
function failed() {
  if (settled) return;
  settled = true;
  window.accountCheckFailed = true;
  ${web ? 'window.parent.postMessage({accountCheckFailed:true}, "https://app.startupbot.ai");' : ""}
}
function ready() {
  if (settled) return;
  try {
    window.turnstile.render("#check", {
      sitekey: ${JSON.stringify(key)}, action: "account", size: "flexible",
      appearance: "interaction-only", retry: "never",
      "response-field": false, "refresh-expired": "never",
      callback: value => {
        if (settled) return;
        if (typeof value !== "string" || !/^[!-~]{1,2048}$/.test(value)) return failed();
        settled = true;
        ${web ? 'window.parent.postMessage({accountCheck:value}, "https://app.startupbot.ai");' : "window.accountCheck = value;"}
      },
      "before-interactive-callback": failed,
      "timeout-callback": failed,
      "unsupported-callback": failed,
      "expired-callback": failed,
      "error-callback": () => { failed(); return true; }
    });
  } catch { failed(); }
}
window.addEventListener("error", event => {
  if (event.target instanceof HTMLScriptElement) failed();
}, true);
setTimeout(failed, 20000);
</script>
<script nonce="${nonce}" src="${host}/turnstile/v0/api.js?onload=ready&amp;render=explicit" async></script>
</body></html>`;
  return new Response(html, { headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
    "Content-Security-Policy": policy, "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff", ...(web ? {} : { "X-Frame-Options": "DENY" }),
  } });
}
