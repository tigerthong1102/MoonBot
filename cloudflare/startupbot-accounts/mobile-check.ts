// The native app owns all credential fields. This page serves only the issuer's
// Turnstile widget. No credentials, session tokens or device grants enter it.
export function mobileCheck(key: string): Response {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const host = "https://challenges.cloudflare.com";
  const policy = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    `style-src 'nonce-${nonce}'`, `script-src 'nonce-${nonce}' ${host}`,
    `frame-src ${host}`, `connect-src ${host}`,
  ].join("; ");
  const html = `<!doctype html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">body { margin: 0; color-scheme: light dark; }</style>
</head><body><div id="check"></div>
<script nonce="${nonce}">
function ready() {
  window.turnstile.render("#check", {
    sitekey: ${JSON.stringify(key)}, action: "account", size: "flexible",
    "response-field": false, "refresh-expired": "auto",
    callback: value => { window.accountCheck = value; },
    "expired-callback": () => { window.accountCheck = ""; },
    "error-callback": () => { window.accountCheck = ""; }
  });
}
</script>
<script nonce="${nonce}" src="${host}/turnstile/v0/api.js?onload=ready&amp;render=explicit" async></script>
</body></html>`;
  return new Response(html, { headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
    "Content-Security-Policy": policy, "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
  } });
}
