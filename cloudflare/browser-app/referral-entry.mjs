import labels from "../../shared/friend-invites/referral-entry.json" with {type:"json"};
import languages from "../../shared/localization/registry.json" with {type:"json"};
import {edition} from "../../shared/browser-edition.mjs";

// Keep the same 404 for a private address. A human navigation gets only
// public account links. A visitor arriving from a different site may have
// an existing Strict cookie, so check once from this origin before showing it.
export function accountEntry(request,connect=false) {
  const url=new URL(request.url);
  const locale=edition(url.searchParams.get("lang") || request.headers.get("accept-language")?.split(/[,;]/)[0] || "en");
  const {tag,dir}=languages.find(row=>row.id===locale);
  const [title,account,personal]=labels[locale];
  const nonce=crypto.randomUUID();
  const staff=url.pathname==="/admin/ref";
  const language=locale==="en" ? "" : "?lang="+encodeURIComponent(locale);
  const destination=(staff ? "/admin/ref" : "/referrals")+language;
  const href=locale==="en" ? "/referrals" : "/referrals?lang="+encodeURIComponent(locale);
  const signIn=href+(language ? "&" : "?")+"view=overview";
  return new Response(`<!doctype html><html lang="${tag}" dir="${dir}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>StartupBot</title>
<style nonce="${nonce}">
*{box-sizing:border-box}
body{margin:0;min-height:100svh;display:grid;place-items:center;background:#f7f9ff;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#0a102b;padding:20px}
main{width:min(100%,430px);text-align:center;border:1px solid #d6dff9;border-radius:22px;background:white;padding:clamp(24px,5vw,42px);box-shadow:0 10px 32px #152b6708}
img{display:block;margin:auto;border-radius:16px}
h1{font-size:clamp(21px,5vw,25px);line-height:1.25;letter-spacing:-.02em;text-wrap:balance;margin:20px auto 26px;overflow-wrap:anywhere}
a{display:block;text-decoration:none;font-weight:600;padding:12px;border:1px solid #cdd8f6;border-radius:24px;color:#3048c8;overflow-wrap:anywhere}
a:first-of-type{color:white;border-color:transparent;background:linear-gradient(110deg,#305ee3,#6749eb);margin-bottom:12px}
a:focus-visible{outline:3px solid #354eb4;outline-offset:3px}
</style><main><img src="/startupbot-icon-192.png" width="62" height="62" alt="StartupBot">
<h1>${title}</h1><a href="${connect ? "https://startupbot-accounts.startupbot-pilot-038904.workers.dev/account" : signIn}">${account}</a>
${connect ? `<a href="${href}">${personal}</a>` : ""}</main>
<script nonce="${nonce}">
${connect ? `(async()=>{
  const route=${JSON.stringify(destination)};
  const key="startupbot.referrals.link."+location.pathname;
  const fragment=location.hash;
  const phase=new URLSearchParams(location.search).get("connect");
  const main=document.querySelector("main");
  main.hidden=true;
  history.replaceState(null,"",route);
  const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
  try {
    if (phase==="start") {
      const state=await fetch("/referrals",{method:"HEAD",credentials:"same-origin",redirect:"error",cache:"no-store"});
      if (state.headers.get("x-startupbot-referrals")==="signed-out") {
        // A shared browser that explicitly disconnected must not relink on navigation.
        main.hidden=false;
        await new Promise(resolve=>{
          main.querySelector("a").onclick=event=>{event.preventDefault();resolve();};
        });
        main.hidden=true;
      }
      const verifier=hex(crypto.getRandomValues(new Uint8Array(32)));
      const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier));
      sessionStorage.setItem(key,verifier);
      location.replace("https://startupbot-accounts.startupbot-pilot-038904.workers.dev/account/referrals?connect=${staff ? "staff":"member"}&lang=${encodeURIComponent(locale)}#"+hex(new Uint8Array(hash)));
      return;
    }
    const verifier=sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    const code=fragment.match(/^#continue=([A-Za-z0-9]{48})$/)?.[1];
    if (verifier && code) {
      const result=await fetch(route,{method:"POST",credentials:"same-origin",redirect:"error",cache:"no-store",
        signal:AbortSignal.timeout(10000),headers:{"content-type":"application/json","x-startupbot-web":"1","x-startupbot-connect":"account"},
        body:JSON.stringify({code,verifier})});
      if (result.ok) { location.replace(route); return; }
      if (result.status===409) {
        main.querySelector("h1").textContent=${JSON.stringify(locale==="vi"
          ? "Ứng dụng đang dùng tài khoản khác. Hãy chuyển sang cùng tài khoản rồi thử lại."
          : "The app is signed in to a different account. Switch to the same account and try again.")};
        main.querySelector("a").href="/";
        main.querySelector("a:last-child").remove();
      }
    }
  } catch {}
  main.hidden=false;
})();` : `
fetch(location.pathname,{method:"HEAD",credentials:"same-origin",redirect:"error",cache:"no-store"})
  .then(r=>{if(r.ok)location.replace(location.pathname+location.search)}).catch(()=>{});`}
</script></html>`,{
    status:connect ? 200 : 404,headers:{
      "content-type":"text/html; charset=utf-8","cache-control":"private, no-store","x-robots-tag":"noindex, nofollow",
      "referrer-policy":"no-referrer","x-content-type-options":"nosniff","x-frame-options":"DENY",
      "content-security-policy":`default-src 'none'; img-src 'self'; connect-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}
