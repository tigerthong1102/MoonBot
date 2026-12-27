import {vault,fail,json,readBody,disconnectReferrals} from "./auth.mjs";
import {browserBinding} from "./browser-session.mjs";
import {edition} from "../../shared/browser-edition.mjs";

const missing=()=>fail(404,"Not found");
const endpoint="https://referrals.internal";

const linkedCookie="__Host-sb-referrals";
// A temporary workspace has no mailbox. A long-lived workspace cookie can
// also outlive the issuer grant. Only an explicit rejection of that grant
// permits a handoff, never a timeout, rate limit or unexpected response.
async function inactiveWorkspace(env,web) {
  if (web.temporary) return true;
  if (!web.id || !web.userId || !web.token) return false;
  if (!await browserBinding(env,web)) return true;
  const check=await env.REFERRAL_PORTAL.fetch(new Request(endpoint+"/personal",{
    method:"POST",redirect:"manual",headers:{"content-type":"application/json",
      authorization:"Bearer "+web.token,"x-browser-session":web.id,"x-browser-user":web.userId},
    body:JSON.stringify({action:"check",account:web.userId}),
  }));
  return check.status===401;
}

async function exchange(request,env,jar,ip,workspace) {
  if (!(await env.LOGIN.limit({key:"ref-link:"+ip})).success) return fail(429,"rate_limited");
  if (workspace && !await inactiveWorkspace(env,workspace)) return missing();
  const data=await readBody(request,256);
  if (!data || typeof data.code!=="string" || typeof data.verifier!=="string") return fail(400,"invalid_request");
  const result=await env.REFERRAL_PORTAL.fetch(new Request(endpoint+"/exchange",{
    method:"POST",redirect:"manual",headers:{"content-type":"application/json"},
    body:JSON.stringify({code:data.code,verifier:data.verifier}),
  }));
  if (!result.ok) return fail(401,"unauthorized");
  const {userId,sessionId,expires}=await result.json();
  const seconds=Math.min(3600,Math.floor((expires-Date.now())/1000));
  if (!userId || !sessionId || !(seconds>0)) return fail(401,"unauthorized");
  return jar.set(json({ok:true}),linkedCookie,
    {id:crypto.randomUUID(),userId,sessionId,workspaceId:workspace?.id ?? null},seconds);
}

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
  if (!env.WEB_SECRET || !env.REFERRAL_PORTAL) return unavailable();
  const jar=vault(env,request);
  const workspace=await jar.get("__Host-sb-web");
  const disconnected=(request.headers.get("cookie")||"").split(/;\s*/).includes(linkedCookie+"=off");
  if (!admin && !workspace && disconnected && request.method==="HEAD")
    return new Response(null,{headers:{"x-startupbot-referrals":"signed-out","cache-control":"private, no-store"}});
  if (request.headers.has("x-startupbot-connect")) {
    if (admin || !post || disconnected || request.headers.get("x-startupbot-connect")!=="exchange" ||
        request.headers.has("x-startupbot-session")) return missing();
    return exchange(request,env,jar,ip,workspace);
  }
  const linked=await jar.get(linkedCookie);
  // A linked view can coexist with the specific inactive or guest workspace
  // that was present at exchange. It cannot shadow a new login in another tab.
  const sameWorkspace=linked && (linked.workspaceId ?? null)===(workspace?.id ?? null);
  const web=workspace && !(sameWorkspace && await inactiveWorkspace(env,workspace)) ? workspace : null;
  const auth=web || (sameWorkspace && linked);
  if (!auth || auth.temporary || !auth.userId || !(web ? auth.token : auth.sessionId) ||
      (post && request.headers.get("x-startupbot-session")!==auth.id)) return unavailable();
  if (web && !await browserBinding(env,auth)) return unavailable();
  if (post && !(await env.MUTATE.limit({key:"referral:"+auth.userId})).success) return fail(429,"rate_limited");
  const data=post ? await readBody(request,2048) : null;
  if (post && !data) return fail(400,"invalid_request");
  const result=await env.REFERRAL_PORTAL.fetch(new Request(endpoint+(admin?"/staff":"/personal"),{
    method:post ? "POST":"GET",redirect:"manual",
    headers:{"content-type":"application/json","cf-connecting-ip":ip,
      ...(web ? {authorization:"Bearer "+auth.token} : {"x-linked-session":auth.sessionId}),
      "x-browser-session":auth.id,"x-browser-user":auth.userId,"x-edition":edition(url.searchParams.get("lang") || "en"),
      ...(admin && {"x-staff-session":request.headers.get("x-staff-session") || ""})},
    ...(post && {body:JSON.stringify(data)}),
  }));
  if ((web && !await browserBinding(env,auth)) || (!admin && result.status===401)) return unavailable();
  if (!web && !admin && data?.action==="logout" && result.ok) return disconnectReferrals(json({ok:true}));
  if (request.method==="HEAD") {
    const response=new Response(null,result);
    if (!admin && result.ok) response.headers.set("x-startupbot-referrals","authenticated");
    return response;
  }
  return result;
}
