import {billingHandoff} from "./billing-handoff.mjs";
import { authorize, fail } from "./auth.mjs";
import { orderPage } from "../billing-live/order-page.mjs";
import page from "../billing-live/page.mjs";

export async function appBilling(request, env) {
  const url = new URL(request.url);
  if (url.origin !== "https://app.startupbot.ai" || request.headers.has("upgrade")) return fail(404,"Not found");
  if (url.pathname === "/billing/handoff") return billingHandoff(request,env,"claim");
  const linked = /^\/billing\/native\/(session|checkout|manage|invoice)$/.exec(url.pathname);
  if (linked) return billingHandoff(request,env,linked[1]);
  if (url.pathname === "/billing" || url.pathname === "/billing/") {
    if (!["GET","HEAD"].includes(request.method)) return fail(405,"Method not allowed");
    if (url.searchParams.has("plan") || url.searchParams.has("view")) return orderPage(request);
    return page.fetch(request,env);
  }
  if (url.pathname === "/billing/return" && ["GET","HEAD"].includes(request.method)) {
    return new Response(null,{status:303,headers:{
      location:"https://app.startupbot.ai/#plan-updated","cache-control":"private, no-store","referrer-policy":"no-referrer",
    }});
  }
  if (!/^\/billing\/customer\/(session|checkout|manage|invoice)$/.test(url.pathname) || url.search)
    return fail(404,"Not found");
  if (request.method !== "POST") return fail(405,"Method not allowed");
  return authorize(request,env,()=>fail(403,"Sign in to StartupBot"));
}
