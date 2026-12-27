import {vault,fail,readBody} from "./auth.mjs";
import {browserBinding} from "./browser-session.mjs";
import {edition} from "../../shared/browser-edition.mjs";

const missing=()=>fail(404,"Not found");
const endpoint="https://referrals.internal";

export async function referralGateway(request,env) {
  const url=new URL(request.url);
  const admin=url.pathname.startsWith("/admin/");
  const post=request.method==="POST";
  const ip=request.headers.get("cf-connecting-ip") || "unknown";
  if (url.origin!=="https://app.startupbot.ai" || request.headers.has("upgrade")) return missing();
  if (url.pathname==="/admin/referrals/summary") {
    if (request.method!=="GET" || url.search || request.headers.has("cookie") ||
        request.headers.has("origin") || request.headers.has("sec-fetch-site") || !env.REFERRAL_PORTAL) return missing();
    const token=request.headers.get("authorization"),gate=request.headers.get("x-agent-gate");
    if (!token || !gate || !(await env.LOGIN.limit({key:"ref-summary:"+ip})).success) return missing();
    return env.REFERRAL_PORTAL.fetch(new Request(endpoint+"/summary",{
      headers:{authorization:token,"x-agent-gate":gate,"cf-connecting-ip":ip},redirect:"manual",
    }));
  }
  if (!["/referrals","/referrals/","/admin/referrals","/admin/referrals/"].includes(url.pathname) ||
      request.headers.has("authorization")) return missing();
  if (!post && !["GET","HEAD"].includes(request.method)) return admin ? missing() : fail(405,"Method not allowed");
  if (post && (request.headers.get("origin")!==url.origin || request.headers.get("x-startupbot-web")!=="1" ||
      request.headers.get("sec-fetch-site")==="cross-site")) return missing();
  // Only the public sign-in shell can be rendered without a verified session.
  // An empty result is never returned for a staff path, write or unknown URL.
  const unavailable=()=>admin ? missing() : post ? fail(401,"unauthorized") : null;
  if (!env.WEB_SECRET || !request.headers.has("cookie")) return unavailable();
  const auth=await vault(env,request).get("__Host-sb-web");
  if (!auth || auth.temporary || !auth.token || !auth.userId || (post && request.headers.get("x-startupbot-session")!==auth.id))
    return unavailable();
  if (!env.REFERRAL_PORTAL || !await browserBinding(env,auth)) return unavailable();
  if (post && !(await env.MUTATE.limit({key:"referral:"+auth.userId})).success) return fail(429,"rate_limited");
  const data=post ? await readBody(request,2048) : null;
  if (post && !data) return fail(400,"invalid_request");
  const result=await env.REFERRAL_PORTAL.fetch(new Request(endpoint+(admin?"/staff":"/personal"),{
    method:post ? "POST":"GET",redirect:"manual",
    headers:{"content-type":"application/json","cf-connecting-ip":ip,authorization:"Bearer "+auth.token,
      "x-browser-session":auth.id,"x-browser-user":auth.userId,"x-edition":edition(url.searchParams.get("lang") || "en"),
      ...(admin && {"x-staff-session":request.headers.get("x-staff-session") || ""})},
    ...(post && {body:JSON.stringify(data)}),
  }));
  if (!await browserBinding(env,auth) || (!admin && result.status===401)) return unavailable();
  if (request.method==="HEAD") {
    const response=new Response(null,result);
    if (!admin && result.ok) response.headers.set("x-startupbot-referrals","authenticated");
    return response;
  }
  return result;
}
