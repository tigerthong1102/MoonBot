import {vault,fail,json,readBody,disconnectReferrals} from "./auth.mjs";
import {browserBinding,browserSeconds} from "./browser-session.mjs";
import {edition} from "../../shared/browser-edition.mjs";

const missing=()=>fail(404,"Not found");
const serviceUnavailable=()=>fail(503,"service_unavailable");
const endpoint="https://referrals.internal";

const linkedCookie="__Host-sb-referrals";
const tabCookie="__Host-sb-ref-tab";
async function workspaceState(env,web) {
  if (!web) return "inactive";
  if (!web.id || !web.userId || (!web.temporary && !web.token)) return "unknown";
  if (!await browserBinding(env,web)) return "unbound";
  if (web.temporary) return "inactive";
  const check=await env.REFERRAL_PORTAL.fetch(new Request(endpoint+"/personal",{
    method:"POST",redirect:"manual",headers:{"content-type":"application/json",
      authorization:"Bearer "+web.token,"x-browser-session":web.id,"x-browser-user":web.userId},
    body:JSON.stringify({action:"check",account:web.userId}),
  }));
  return check.ok ? "active" : check.status===401 ? "inactive" : "unknown";
}

async function issueLink(env,jar,workspace,state,identity,seconds,response) {
  // Only a binding already inactive at sign-in can be ignored. Later revocation ends every bound referral view.
  if (workspace && state!=="unbound" && !await browserBinding(env,workspace)) return fail(409,"account_changed");
  return jar.set(response,linkedCookie,{id:crypto.randomUUID(),...identity,
    workspaceId:workspace?.id ?? null,...(state==="unbound" && {unbound:true})},seconds);
}

async function exchange(request,env,jar,ip,workspace,explicit=false,staff=false) {
  if (!(await env.LOGIN.limit({key:"ref-link:"+ip})).success) return fail(429,"rate_limited");
  const state=await workspaceState(env,workspace);
  if (!explicit && (state==="active" || state==="unknown")) return missing();
  if (state==="unknown") return serviceUnavailable();
  const data=await readBody(request,256);
  if (!data || typeof data.code!=="string" || typeof data.verifier!=="string") return fail(400,"invalid_request");
  const result=await env.REFERRAL_PORTAL.fetch(new Request(endpoint+"/exchange",{
    method:"POST",redirect:"manual",headers:{"content-type":"application/json"},
    body:JSON.stringify({code:data.code,verifier:data.verifier}),
  }));
  if (!result.ok) return fail(401,"unauthorized");
  const {userId,sessionId,expires}=await result.json();
  if (state==="active" && workspace.userId!==userId) return fail(409,"account_changed");
  const seconds=Math.min(browserSeconds,Math.floor((expires-Date.now())/1000));
  if (!userId || !sessionId || !(seconds>0)) return fail(401,"unauthorized");
  const conflict=await existingAccountConflict(env,jar,workspace,state,userId);
  if (conflict) return conflict;
  return issueLink(env,jar,workspace,state,{userId,sessionId,staff},seconds,json({ok:true}));
}

function checkLink(env,linked) {
  return env.REFERRAL_PORTAL.fetch(new Request(endpoint+"/personal",{
    method:"POST",redirect:"manual",headers:{"content-type":"application/json",
      "x-linked-session":linked.sessionId,"x-browser-session":linked.id,"x-browser-user":linked.userId},
    body:JSON.stringify({action:"check",account:linked.userId}),
  }));
}

async function existingAccountConflict(env,jar,workspace,state,userId) {
  const linked=await jar.get(linkedCookie);
  if (!linked?.sessionId || (linked.workspaceId ?? null)!==(workspace?.id ?? null) ||
      (state==="unbound" && !linked.unbound) || (userId && linked.userId===userId)) return null;
  const check=await checkLink(env,linked);
  if (check.status===401) return null;
  return check.ok ? fail(409,"account_changed") : serviceUnavailable();
}

async function signIn(request,env,jar,ip,workspace) {
  if (!(await env.LOGIN.limit({key:"ref-login:"+ip})).success) return fail(429,"rate_limited");
  const state=await workspaceState(env,workspace);
  if (state==="unknown") return serviceUnavailable();
  if (state==="active") return fail(409,"account_changed");
  const conflict=await existingAccountConflict(env,jar,workspace,state);
  if (conflict) return conflict;
  const data=await readBody(request,2048);
  if (!data || !["send","password","email","factor"].includes(data.action)) return missing();
  const result=await env.REFERRAL_PORTAL.fetch(new Request(endpoint+"/sign-in",{
    method:"POST",redirect:"manual",headers:{"content-type":"application/json","cf-connecting-ip":ip},
    body:JSON.stringify(data),
  }));
  if (!result.ok) {
    if (result.status===429) return fail(429,"rate_limited");
    if ([400,401,403].includes(result.status)) return fail(401,"sign_in_failed");
    return serviceUnavailable();
  }
  const value=await result.json();
  if (typeof value.challengeId==="string" && value.challengeId.length===40)
    return json({challengeId:value.challengeId,factor:value.factor===true});
  const {userId,sessionId,expires,staff}=value;
  const seconds=Math.min(browserSeconds,Math.floor((expires-Date.now())/1000));
  if (!userId || !sessionId || !(seconds>0)) return serviceUnavailable();
  return issueLink(env,jar,workspace,state,{userId,sessionId,staff:staff===true},seconds,json({ok:true,staff:staff===true}));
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
  const disconnected=(request.headers.get("cookie")||"").split(/;\s*/).includes(linkedCookie+"=off");
  const unavailable=()=>{
    if (admin) return missing();
    if (post) return fail(401,"unauthorized");
    if (disconnected && request.method==="HEAD")
      return new Response(null,{headers:{"x-startupbot-referrals":"signed-out","cache-control":"private, no-store"}});
    return null;
  };
  if (!env.WEB_SECRET || !env.REFERRAL_PORTAL) {
    if (!admin && (post || (request.method==="HEAD" && !disconnected))) return serviceUnavailable();
    return unavailable();
  }
  // A same-site overview link needs the role-aware entry shell even when
  // signed in. Its HEAD checks and ordinary report URLs stay session-bound.
  if (!admin && request.method==="GET" && url.searchParams.get("view")==="overview" &&
      !request.headers.has("x-startupbot-connect")) return null;
  const jar=vault(env,request);
  const workspace=await jar.get("__Host-sb-web");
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
  const boundLink=sameWorkspace && workspace && !linked.unbound;
  // Writes are bound to the browser identity that received the form.
  const staffCandidate=admin && sameWorkspace && linked.staff && linked.userId===workspace?.userId;
  if (staffCandidate && !post && boundLink && !await browserBinding(env,workspace)) return unavailable();
  const check=staffCandidate && !post ? await checkLink(env,linked) : null;
  if (check && !check.ok && check.status!==401) return serviceUnavailable();
  const staffLink=staffCandidate && (post ? request.headers.get("x-startupbot-session")===linked.id : check.ok);
  const state=workspace && sameWorkspace && !staffLink ? await workspaceState(env,workspace) : null;
  if (state==="unknown") return serviceUnavailable();
  const web=workspace && !staffLink && (!sameWorkspace || state==="active") ? workspace : null;
  const auth=web || (sameWorkspace && check?.status!==401 && linked);
  if (!auth || auth.temporary || !auth.userId || !(web ? auth.token : auth.sessionId) ||
      (post && request.headers.get("x-startupbot-session")!==auth.id)) return unavailable();
  const requireBinding=web || boundLink;
  if (requireBinding && !await browserBinding(env,workspace)) return unavailable();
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
  if (post && requireBinding && !await browserBinding(env,workspace)) return unavailable();
  const result=await env.REFERRAL_PORTAL.fetch(new Request(endpoint+(admin?"/staff":"/personal"),{
    method:post ? "POST":"GET",redirect:"manual",
    headers:{"content-type":"application/json","cf-connecting-ip":ip,
      ...(web ? {authorization:"Bearer "+auth.token} : {"x-linked-session":auth.sessionId}),
      "x-browser-session":auth.id,"x-browser-user":auth.userId,"x-edition":edition(url.searchParams.get("lang") || "en"),
      ...(admin && proof && {"x-staff-session":proof})},
    ...(post && {body:JSON.stringify(data)}),
  }));
  if ((requireBinding && !await browserBinding(env,workspace)) || (!admin && result.status===401)) return unavailable();
  if (admin && result.ok && ["unlock","enter","resume"].includes(data?.action)) {
    const payload=await result.json();
    if (!payload?.proof) return json({ready:false});
    const handle=crypto.randomUUID();
    // A cookie alone cannot authorize a report.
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
