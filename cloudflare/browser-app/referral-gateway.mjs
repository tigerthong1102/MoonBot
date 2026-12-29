import {vault,fail,json,readBody,disconnectReferrals} from "./auth.mjs";
import {browserBinding,browserSeconds} from "./browser-session.mjs";
import {edition} from "../../shared/browser-edition.mjs";

const missing=()=>fail(404,"Not found");
const endpoint="https://referrals.internal";

const linkedCookie="__Host-sb-referrals";
const tabCookie="__Host-sb-ref-tab";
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

async function exchange(request,env,jar,ip,workspace,explicit=false,staff=false) {
  if (!(await env.LOGIN.limit({key:"ref-link:"+ip})).success) return fail(429,"rate_limited");
  const active=workspace && !await inactiveWorkspace(env,workspace);
  if (active && !explicit) return missing();
  const data=await readBody(request,256);
  if (!data || typeof data.code!=="string" || typeof data.verifier!=="string") return fail(400,"invalid_request");
  const result=await env.REFERRAL_PORTAL.fetch(new Request(endpoint+"/exchange",{
    method:"POST",redirect:"manual",headers:{"content-type":"application/json"},
    body:JSON.stringify({code:data.code,verifier:data.verifier}),
  }));
  if (!result.ok) return fail(401,"unauthorized");
  const {userId,sessionId,expires}=await result.json();
  if (active && workspace.userId!==userId) return fail(409,"account_changed");
  const seconds=Math.min(browserSeconds,Math.floor((expires-Date.now())/1000));
  if (!userId || !sessionId || !(seconds>0)) return fail(401,"unauthorized");
  return jar.set(json({ok:true}),linkedCookie,
    {id:crypto.randomUUID(),userId,sessionId,workspaceId:workspace?.id ?? null,...(staff && {staff:true})},seconds);
}

function checkLink(env,linked) {
  return env.REFERRAL_PORTAL.fetch(new Request(endpoint+"/personal",{
    method:"POST",redirect:"manual",headers:{"content-type":"application/json",
      "x-linked-session":linked.sessionId,"x-browser-session":linked.id,"x-browser-user":linked.userId},
    body:JSON.stringify({action:"check",account:linked.userId}),
  }));
}

async function signIn(request,env,jar,ip,workspace) {
  if (!(await env.LOGIN.limit({key:"ref-login:"+ip})).success) return fail(429,"rate_limited");
  if (workspace && !await inactiveWorkspace(env,workspace)) return fail(409,"account_changed");
  const linked=await jar.get(linkedCookie);
  if (linked?.sessionId && (linked.workspaceId ?? null)===(workspace?.id ?? null)) {
    const check=await checkLink(env,linked);
    if (check.status!==401) return fail(check.ok ? 409 : 503,"account_changed");
  }
  const data=await readBody(request,2048);
  if (!data || !["send","password","email","factor"].includes(data.action)) return missing();
  const result=await env.REFERRAL_PORTAL.fetch(new Request(endpoint+"/sign-in",{
    method:"POST",redirect:"manual",headers:{"content-type":"application/json","cf-connecting-ip":ip},
    body:JSON.stringify(data),
  }));
  if (!result.ok) return fail(result.status===429 ? 429 : result.status===503 ? 503 : 401,"sign_in_failed");
  const value=await result.json();
  if (typeof value.challengeId==="string" && value.challengeId.length===40)
    return json({challengeId:value.challengeId,factor:value.factor===true});
  const {userId,sessionId,expires,staff}=value;
  const seconds=Math.min(browserSeconds,Math.floor((expires-Date.now())/1000));
  if (!userId || !sessionId || !(seconds>0)) return fail(401,"unauthorized");
  return jar.set(json({ok:true,staff:staff===true}),linkedCookie,
    {id:crypto.randomUUID(),userId,sessionId,workspaceId:workspace?.id ?? null,staff:staff===true},seconds);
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
  if (!["/referrals","/referrals/","/admin/ref","/admin/ref/","/admin/referrals","/admin/referrals/"].includes(url.pathname) ||
      request.headers.has("authorization")) return missing();
  if (!post && !["GET","HEAD"].includes(request.method)) return admin ? missing() : fail(405,"Method not allowed");
  if (post && (request.headers.get("origin")!==url.origin || request.headers.get("x-startupbot-web")!=="1" ||
      request.headers.get("sec-fetch-site")==="cross-site")) return missing();
  // Only the public sign-in shell can be rendered without a verified session.
  // An empty result is never returned for a staff path, write or unknown URL.
  const unavailable=()=>admin ? missing() : post ? fail(401,"unauthorized") : null;
  if (!env.WEB_SECRET || !env.REFERRAL_PORTAL) return unavailable();
  // A same-site overview link needs the role-aware entry shell even when
  // signed in. Its HEAD checks and ordinary report URLs stay session-bound.
  if (!admin && request.method==="GET" && url.searchParams.get("view")==="overview" &&
      !request.headers.has("x-startupbot-connect")) return null;
  const jar=vault(env,request);
  const workspace=await jar.get("__Host-sb-web");
  const disconnected=(request.headers.get("cookie")||"").split(/;\s*/).includes(linkedCookie+"=off");
  if (!admin && !workspace && disconnected && request.method==="HEAD")
    return new Response(null,{headers:{"x-startupbot-referrals":"signed-out","cache-control":"private, no-store"}});
  if (request.headers.has("x-startupbot-connect")) {
    const mode=request.headers.get("x-startupbot-connect");
    if (mode==="sign-in" && post && !admin && !request.headers.has("x-startupbot-session"))
      return signIn(request,env,jar,ip,workspace);
    const explicit=mode==="account";
    if (!post || (!explicit && (admin || disconnected || mode!=="exchange")) ||
        request.headers.has("x-startupbot-session")) return missing();
    return exchange(request,env,jar,ip,workspace,explicit,admin);
  }
  const linked=await jar.get(linkedCookie);
  // A linked view can coexist with the specific inactive or guest workspace
  // that was present at exchange. It cannot shadow a new login in another tab.
  const sameWorkspace=linked && (linked.workspaceId ?? null)===(workspace?.id ?? null);
  // Prefer an explicit staff handoff while its parent is live. A revoked
  // handoff must not mask the same user's app session. Writes remain pinned
  // to the browser id that rendered their form and are never replayed.
  const staffLink=admin && sameWorkspace && linked.staff && linked.userId===workspace?.userId &&
    (post ? request.headers.get("x-startupbot-session")===linked.id : (await checkLink(env,linked)).status!==401);
  const web=workspace && !staffLink && !(sameWorkspace && await inactiveWorkspace(env,workspace)) ? workspace : null;
  const auth=web || (sameWorkspace && linked);
  if (!auth || auth.temporary || !auth.userId || !(web ? auth.token : auth.sessionId) ||
      (post && request.headers.get("x-startupbot-session")!==auth.id)) return unavailable();
  if ((web || staffLink) && !await browserBinding(env,workspace)) return unavailable();
  if (post && !(await env.MUTATE.limit({key:"referral:"+auth.userId})).success) return fail(429,"rate_limited");
  const data=post ? await readBody(request,2048) : null;
  if (post && !data) return fail(400,"invalid_request");
  let proof=request.headers.get("x-staff-session") || "";
  if (admin && data?.action==="resume") {
    const tab=await jar.get(tabCookie);
    if (!tab || tab.browser!==auth.id || tab.user!==auth.userId || !tab.handle || data.handle!==tab.handle)
      return json({ready:false});
    proof=tab.proof;
  }
  const result=await env.REFERRAL_PORTAL.fetch(new Request(endpoint+(admin?"/staff":"/personal"),{
    method:post ? "POST":"GET",redirect:"manual",
    headers:{"content-type":"application/json","cf-connecting-ip":ip,
      ...(web ? {authorization:"Bearer "+auth.token} : {"x-linked-session":auth.sessionId}),
      "x-browser-session":auth.id,"x-browser-user":auth.userId,"x-edition":edition(url.searchParams.get("lang") || "en"),
      ...(admin && proof && {"x-staff-session":proof})},
    ...(post && {body:JSON.stringify(data)}),
  }));
  if (((web || staffLink) && !await browserBinding(env,workspace)) || (!admin && result.status===401)) return unavailable();
  if (admin && result.ok && ["unlock","enter","resume"].includes(data?.action)) {
    const payload=await result.json();
    if (!payload?.proof) return json({ready:false});
    const handle=crypto.randomUUID();
    // JavaScript retains only a tab handle across reloads. The sealed HttpOnly
    // cookie cannot authorize a report by itself. D1 owns both time limits.
    return jar.set(json({proof:payload.proof,handle}),tabCookie,
      {handle,browser:auth.id,user:auth.userId,proof:payload.proof},600);
  }
  if (!web && data?.action==="logout" && result.ok) return disconnectReferrals(json({ok:true}));
  if (request.method==="HEAD") {
    const response=new Response(null,result);
    if (!admin && result.ok) response.headers.set("x-startupbot-referrals","authenticated");
    return response;
  }
  return result;
}
