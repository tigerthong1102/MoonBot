import {REVIEW_PATH, validReview} from "../../shared/workspace-review.ts";
import {webPlanResponse} from "../../apps/ai-pilot/commercial/web-usage.mjs";
import {historyQuery,transcriptReply} from "../../shared/account-transcript.mjs";
import {browserBinding,browserSession,browserSeconds,renewAfter} from "./browser-session.mjs";
import {approveEmail} from "./email-approval.mjs";
import {proxyDiscovery} from "./discovery-proxy.mjs";
import {connectProvider,flowCookie,startOpenRouter} from "./openrouter.mjs";
import {provider as getProvider} from "./providers.mjs";
const issuer = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev";
const login = "__Host-sb-login", session = "__Host-sb-web", provider = "__Host-sb-key";
const planTitles = new Map(["Starter","Plus","Pro","Super","Max","Ultra"].map(name => [name.toLowerCase(), "Startup AI " + name]));
const encoder = new TextEncoder();
export const json = (data, status = 200, extra = {}) => Response.json(data, {
  status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff", ...extra }
});
export const fail = (status, error) => json({ error }, status);
export function invitationRedirect(path) {
  const compact = /^\/([A-Z][A-Z0-9]{8}[0-9])\/?$/.exec(path);
  const legacy = /^\/invite\/([a-f0-9]{24})\/([a-z-]{2,10})\/?$/.exec(path);
  if (!compact && !legacy) return fail(404, "Invalid invitation");
  const fragment = compact ? compact[1] : legacy[1] + "&lang=" + legacy[2];
  return new Response(null, { status: 302, headers: {
    location: issuer + "/account#ref=" + fragment,
    "referrer-policy":"no-referrer", "cache-control":"private, no-store",
  } });
}

function cookie(res, name, value = "", seconds = 0) {
  res.headers.append("set-cookie", name + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=" + seconds);
  if (name === session && !value) return disconnectReferrals(res);
  return res;
}

export function disconnectReferrals(response) {
  return cookie(response,"__Host-sb-referrals","off",30*86400);
}
// Separate cookies avoid overflowing a single cookie when a session has several
// providers. Only the primary cookie may list additional session-bound keys.
const extraName = id => provider+"-"+id;
function clearExtra(request,res,keep=[]) {
  for (const part of (request.headers.get("cookie")||"").split(/;\s*/)) {
    const name=part.split("=")[0];
    if (!name.startsWith(provider+"-")) continue;
    const id=name.slice(provider.length+1);
    if (getProvider(id) && !keep.includes(id)) cookie(res,name);
  }
  return res;
}
function workspaceChanged() {
  return json({error:"Workspace changed"},409,{"x-startupbot-workspace-changed":"1"});
}

function claimLogin(env,pending,owner) {
  const key = pending?.sessionId ?? pending?.retry;
  if (!key) return true;
  return browserSession(env,{id:"pending/"+key}).exchange(owner,owner,pending.exp);
}

function ended() {
  const res = json({ error: "Sign in again" }, 401, { "x-session-ended": "1" });
  return res;
}
function toBytes(text) { return Uint8Array.from(atob(text), c => c.charCodeAt(0)); }
export function vault(env, request) {
  const key = crypto.subtle.importKey("raw", toBytes(env.WEB_SECRET), "AES-GCM", false, ["encrypt","decrypt"]);
  const tokens = (request.headers.get("cookie") || "").split(/;\s*/);
  return {
    async set(response, name, data, seconds, exp = Date.now() + seconds * 1000, {renewal=false} = {}) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const payload = encoder.encode(JSON.stringify({ ...data, exp }));
      const sealed = await crypto.subtle.encrypt({name:"AES-GCM", iv, additionalData:encoder.encode(name)}, await key, payload);
      cookie(response, name, btoa(String.fromCharCode(...iv, ...new Uint8Array(sealed))), seconds);
      if (name === session && !renewal && !data.temporary && data.token && data.userId) cookie(response, "__Host-sb-referrals");
      return response;
    },
    async get(name) {
      const token = tokens.find(part => part.startsWith(name + "="))?.slice(name.length + 1);
      if (!token || token.length > 4096) return null;
      try {
        const bytes = toBytes(token);
        const plain = await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(0,12),additionalData:encoder.encode(name)}, await key, bytes.slice(12));
        const data = JSON.parse(new TextDecoder().decode(plain));
        return data.exp > Date.now() ? data : null;
      } catch { return null; }
    },
  };
}
export async function readBody(request,maxSize=131072,overflow=null) {
  if (!request.body) return {};
  const reader = request.body.getReader();
  let total = 0, body = "";
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((total += value.length) > maxSize) { await reader.cancel(); return overflow; }
    body += decoder.decode(value,{stream:true});
  }
  if (!total) return {};
  try {
    const value = JSON.parse(body + decoder.decode());
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

export async function authorize(request, env, dispatch) {
  const url = new URL(request.url), path = url.pathname;
  const post = request.method === "POST", write = request.method !== "GET";
  const origin = request.headers.get("origin");
  if (url.origin !== "https://app.startupbot.ai" || (origin && origin !== url.origin) ||
     ((write || request.headers.has("upgrade")) && origin !== url.origin)) return fail(403, "Invalid origin");
  if (!env.WEB_SECRET) return fail(503, "Sign-in is unavailable");
  const vaultForRequest = vault(env, request);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const account = (route, body, bearer, extra = {}) => env.ACCOUNTS.fetch(new Request(issuer + route, {
    method: body ? "POST" : "GET", redirect:"manual", signal: AbortSignal.timeout(route==="/v1/connections/business"?60000:10000),
    headers: { "content-type":"application/json", origin:issuer, "cf-connecting-ip":ip,
      "user-agent":"StartupBot Web", ...(bearer && {authorization:"Bearer " + bearer}), ...extra },
    ...(body && {body:JSON.stringify(body)})
  }));
  async function identity(bearer) {
    const res = await account("/v1/me", undefined, bearer);
    if (res.status === 401 || res.status === 403) return null;
    if (!res.ok) throw new Error("Account unavailable");
    const {user} = await res.json();
    return user?.emailVerified === true && typeof user.id === "string" && user.id && user.email ? user : null;
  }
  if (post && (path === "/api/web/start" || path === "/api/web/poll" || path === "/api/web/approve")) {
    if (!(await env.LOGIN.limit({key:ip})).success) return fail(429, "Try again later");
    const existing = await vaultForRequest.get(session);
    if (existing?.temporary && request.headers.get("x-startupbot-session") !== existing.id && await browserBinding(env,existing))
      return workspaceChanged();
    const data = await readBody(request);
    if (path.endsWith("/start")) {
      const email = typeof data?.email === "string" && data.email.trim().toLowerCase();
      if (!email || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(400,"Enter a valid email");
      const raw = data.ref ?? "";
      if (typeof raw !== "string" || (raw && !/^(?:[a-zA-Z][a-zA-Z0-9]{8}[0-9]|[a-fA-F0-9]{24})$/.test(raw)))
        return fail(400,"Invalid invitation code");
      const ref = raw.length === 10 ? raw.toUpperCase() : raw.toLowerCase();
      const response = await account("/v1/device/start",{email});
      if (!response.ok) return fail(response.status,"Unable to start sign-in");
      const {code,secret} = await response.json();
      if (!/^[A-F0-9]{10}$/.test(code) || !/^[a-f0-9]{64}$/.test(secret)) return fail(502,"Invalid sign-in");
      const sessionId = crypto.randomUUID();
      return vaultForRequest.set(json({code,sessionId}), login, {email,code,secret,sessionId,retry:crypto.randomUUID(),...(ref ? {ref} : {})}, 600);
    }
    const pending = await vaultForRequest.get(login);
    if (!pending || pending.code !== data?.code) return fail(410, "Start again");
    if (path === "/api/web/approve") return approveEmail(account, pending, data, json, fail);
    const response = await account("/v1/device/poll",{code:pending.code,secret:pending.secret},null,{"idempotency-key":pending.retry});
    if (response.status === 202) return json({pending:true},202);
    const token = response.headers.get("set-auth-token");
    if (response.status !== 200 || !token) return fail(response.ok ? 502 : response.status, "Verification failed");
    const user = await identity(token);
    if (user?.email.toLowerCase() !== pending.email) return ended();
    if (!await claimLogin(env,pending,"email")) return workspaceChanged();
    const id = pending.sessionId ?? crypto.randomUUID();
    return vaultForRequest.set(clearExtra(request,cookie(cookie(json({ok:true,sessionId:id}),login),provider)),session,{token,id,userId:user.id},browserSeconds);
  }
  const auth = await vaultForRequest.get(session);
  if (!auth && !write && path === "/api/web/startupbot-plan" && !request.headers.has("x-startupbot-session")) return json({via:"purchase"});
  const startRouter = post && path === "/api/web/openrouter/start";
  if (startRouter && !auth) {
    if (request.headers.has("x-startupbot-session")) return ended();
    if (!(await env.LOGIN.limit({key:ip})).success) return fail(429, "Try again later");
    return startOpenRouter(vaultForRequest, null);
  }
  // A provider key alone never signs in to an email account. No account or
  // identifier can be supplied by the caller for this isolated browser workspace.
  if (path === "/api/web/temporary" && post) {
    if (auth) return workspaceChanged();
    if (!(await env.LOGIN.limit({key:ip})).success) return fail(429,"Try again later");
    const pending = await vaultForRequest.get(login);
    const info=await connectProvider(vaultForRequest,null,await readBody(request));
    if (info.error) return fail(info.error,"Check API access");
    if (info.suggest) return json({suggest:info.suggest},409);
    const id=crypto.randomUUID(), duration=browserSeconds;
    if (!await claimLogin(env,pending,id)) return workspaceChanged();
    const res=await vaultForRequest.set(clearExtra(request,cookie(json({connected:true,id}),login)),session,
      {id,temporary:true,userId:crypto.randomUUID()},duration);
    return vaultForRequest.set(cookie(res,flowCookie),provider,{...info,sid:id},duration);
  }
  if (!auth) return ended();
  const sid = request.headers.get("x-startupbot-session");
  if ((write || sid) && sid !== auth.id) return ended();
  const logout = post && path === "/api/auth/logout";
  if (!await browserBinding(env, auth, logout ? null : auth.id) && !logout) return ended();
  if (logout) {
    let revoked = false;
    if (!auth.temporary) try { revoked = (await account("/api/auth/sign-out",{},auth.token)).ok; } catch {}
    const res = json({signedOut:true,revoked},200,{"clear-site-data":'"cache", "storage"'});
    for(const name of [session,login,provider,flowCookie,"__Host-sb-order","__Host-sb-apps","__Host-sb-app-link"])cookie(res,name);
    return clearExtra(request,res);
  }
  if (write && !(await env.MUTATE.limit({key:auth.userId})).success) return fail(429,"Try again later");
  const user = auth.temporary ? {id:auth.userId,name:"Temporary workspace"} : await identity(auth.token);
  if (user?.id !== auth.userId) return ended();
  if (path.startsWith("/billing/customer/")) {
    const action = path.slice("/billing/customer/".length);
    if (!post || url.search || !["session","checkout","manage","invoice"].includes(action)) return fail(404,"Not found");
    if (!sid || auth.temporary || !user.emailVerified || request.headers.get("content-type")!=="application/json" ||
        ![null,"same-origin"].includes(request.headers.get("sec-fetch-site"))) return fail(403,"Verified account required");
    const input = await readBody(request,8192);
    if (!input) return fail(400,"Invalid request");
    const subject = {id:user.id,email:user.email,emailVerified:true};
    const verify = async () => {
      if (request.signal.aborted || auth.exp <= Date.now()) return null;
      const current = await identity(auth.token);
      return current?.id === user.id && current.email === user.email &&
        await browserBinding(env,auth) && !request.signal.aborted ? subject : null;
    };
    if (!await verify()) return ended();
    const result = await env.ACCOUNT_PLANS.customer(subject,action,input,action==="invoice" ? verify : null);
    // workerd 1.20260820.1 may truncate gzip and Brotli responses backed by an RPC stream.
    const bytes = await result.arrayBuffer();
    if (request.signal.aborted || auth.exp <= Date.now() || !await browserBinding(env,auth)) return ended();
    return new Response(bytes,result);
  }
  const lookupPlan = (action, input) => env.ACCOUNT_PLANS.lookup(
    {id:user.id, email:user.email, emailVerified:user.emailVerified}, action, input,
  );
  if (path === "/api/web/startupbot-plan") {
    if (url.search || (write && !post)) return fail(400,"Invalid plan request");
    if (auth.temporary) return write ? fail(403,"Verified account required") : json({via:"purchase"});
    if (!sid || !user.emailVerified) return fail(403,"Verified account required");
    try {
      const input = post ? await readBody(request,request.headers.get("x-startupbot-files")==="1"?9000000:65536) : {};
      if (!input) return fail(400,"Invalid request");
      // An upload can outlive its login. Recheck before a potentially billable call.
      if (post) {
        if (request.signal.aborted) return ended();
        const current = await identity(auth.token);
        if (current?.id !== user.id || current.email !== user.email ||
            !await browserBinding(env,auth,auth.id) || request.signal.aborted) return ended();
      }
      const result = await lookupPlan(post?"draft":"status",input);
      if (!await browserBinding(env,auth,auth.id)) return ended();
      if (post && input.prepare===true) return json({prepared:result.prepared===true});
      if (post && input.stream===true && result instanceof Response && result.headers.get("content-type")?.startsWith("application/x-ndjson")) {
        return await browserSession(env,auth).planReply(auth.id,auth.exp,result);
      }
      if (post && !result.reply && !result.settling) return fail(403,"No active plan");
      return json(result);
    } catch { return fail(503,"Plan unavailable"); }
  }
  const owner = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode((auth.temporary ? "startupbot-web-temporary/" : "startupbot-web-v1/") + user.id))), b => b.toString(16).padStart(2,"0")).join("");
  if (path === "/api/account-usage") {
    if (auth.temporary || !sid || typeof user.email !== "string" || !user.email.trim()) return fail(403,"Verified account required");
    if (request.signal.aborted) return ended();
    let revoked = false;
    const response = await webPlanResponse(request, {
      session: {id:auth.id, userId:auth.userId, exp:auth.exp}, user, owner,
    }, async id => {
      const status = await lookupPlan("status", {});
      if (request.signal.aborted) return;
      const current = await identity(auth.token);
      if (current?.id !== id || current.email !== user.email || !await browserBinding(env,auth,auth.id)) {
        revoked = true;
        return;
      }
      if (status?.ready !== true || status.via !== "app" || typeof status.email !== "string" ||
          status.email.trim().toLowerCase() !== user.email.trim().toLowerCase()) return;
      return {active:true, name:planTitles.get(status.plan), end:status.ends};
    });
    return revoked ? ended() : response;
  }
  if (path === REVIEW_PATH) {
    if (auth.temporary || !sid) return fail(403,"Sign in with your account");
    if (write && !post) return fail(405,"Method not allowed");
    if (url.search) return fail(400,"Invalid request");
    const change = post ? await readBody(request) : undefined;
    if (post && !validReview(change)) return fail(422,"invalid_review");
    try {
      if (!await browserBinding(env,auth,auth.id)) return ended();
      const workspace = env.WORKSPACES.get(env.WORKSPACES.idFromName(owner));
      const result = await workspace.workspaceReview(owner, change);
      if ((await identity(auth.token))?.id!==user.id || !await browserBinding(env,auth,auth.id)) return ended();
      return result.status === 200 ? json(result.review) : fail(result.status,result.error);
    } catch { return fail(503,"review_unavailable"); }
  }
  if (path==="/api/connections/zalo" || path==="/api/connections/business") {
    if (!post || auth.temporary || !sid || url.search) return fail(403,"Sign in with your account");
    const command = await readBody(request,65536);
    if (typeof command?.action!=="string") return fail(400,"Invalid request");
    const result = await account(path==="/api/connections/business"?"/v1/connections/business":"/v1/connections/zalo",command,auth.token);
    return new Response(result.body,{status:result.status,headers:{
      "content-type":"application/json; charset=utf-8","cache-control":"private, no-store","x-content-type-options":"nosniff",
    }});
  }
  if (path==="/api/web/business-profiles") {
    if (!post || auth.temporary || !sid || url.search) return fail(403,"opc_disabled");
    const overflow=Symbol();
    const input=await readBody(request,131072,overflow);
    if (input===overflow) return fail(413,"request_too_large");
    const {action,scope,...fields}=input ?? {};
    const discover=action==="discover";
    if (!["discover","list","read","export","privateExport","create","rename","verify","replace","registrationRead","registrationSave","memoryList","memorySave","memoryPart","memoryFile","memoryDelete","pause","resume","revoke","delete"].includes(action) ||
        ["owner","account","token"].some(k=>Object.hasOwn(fields,k)) ||
        (discover ? (scope!==undefined || Object.keys(fields).length) :
          !Number.isSafeInteger(fields.historyGeneration) || fields.historyGeneration<0)) return fail(400,"opc_invalid");
    if (!discover && scope!==owner) return fail(409,"account_changed");
    try {
      if (!await browserBinding(env,auth,auth.id)) return ended();
      const {status,data,error}=await env.MOBILE_HISTORY.company({account:user.id,token:auth.token},{action,...fields});
      if ((await identity(auth.token))?.id!==user.id || !await browserBinding(env,auth,auth.id)) return ended();
      if (status===200 && data) return json(discover ? {opc:data.opc,historyGeneration:data.historyGeneration,scope:owner} : data);
      if (status===413) return fail(413,"request_too_large");
      return fail([400,403,404,409,422,429].includes(status)?status:503,
        typeof error==="string" && /^(?:opc_[a-z_]{1,32}|history_changed|account_changed)$/.test(error) ? error : "opc_unavailable");
    } catch { return fail(503,"opc_unavailable"); }
  }
  if (post && path==="/api/account-history") {
    if (auth.temporary || !sid) return fail(403,"Sign in with your account");
    if (!env.MOBILE_HISTORY) return fail(503,"History unavailable");
    const input=transcriptReply(await readBody(request,53248));
    if (!input || url.search) return fail(400,"Invalid request");
    try {
      if (!await browserBinding(env,auth,auth.id)) return ended();
      const {status}=await env.MOBILE_HISTORY.reply({account:user.id,email:user.email,token:auth.token},input);
      if ((await identity(auth.token))?.id!==user.id || !await browserBinding(env,auth,auth.id)) return ended();
      return status===200 ? json({ok:true}) : fail([402,403,409,429].includes(status)?status:503,"Reply unavailable");
    } catch { return fail(503,"Reply unavailable"); }
  }
  if (!write && path==="/api/account-history") {
    if (auth.temporary || !sid) return fail(403,"Sign in with your account");
    const query=historyQuery(url);
    if (!query) return fail(400,"Invalid request");
    if(!env.MOBILE_HISTORY) return fail(503,"History unavailable");
    try {
      const page=await env.MOBILE_HISTORY.read(user.id,query);
      if ((await identity(auth.token))?.id!==user.id || !await browserBinding(env,auth,auth.id)) return ended();
      return page ? json(page) : fail(404,"Conversation unavailable");
    } catch { return fail(503,"History unavailable"); }
  }
  if (!write && path === "/api/web/friend-invites") {
    if (auth.temporary || !sid) return fail(403, "Sign in with your account");
    const res = await account("/v1/friend-referral", { locale: request.headers.get("x-startupbot-invite-locale") ?? undefined }, auth.token);
    if (!res.ok) return fail(503, "Invitation unavailable");
    const profile = await res.json();
    if (profile.sender !== user.email || !await browserBinding(env, auth, auth.id)) return ended();
    return json({sender:user.email,code:profile.code,title:profile.title});
  }
  if (post && path === "/api/web/friend-invites") {
    if (auth.temporary || !sid) return fail(403, "Sign in with your account");
    const data = await readBody(request, 1024);
    if (!data) return fail(400, "Invalid request");
    try {
      if (!await browserBinding(env, auth, auth.id)) return ended();
      const locale = request.headers.get("x-startupbot-invite-locale");
      const res = await account("/v1/friend-invites", data, auth.token,
        locale && /^[a-zA-Z0-9-]{1,16}$/.test(locale) ? {"x-inbox-language":locale} : {});
      if (res.status === 202 && (await res.json())?.accepted === true) return json({accepted:true}, 202);
      return fail([400,401,403,429].includes(res.status) ? res.status : 503, "Invitation unavailable");
    } catch { return fail(503, "Invitation unavailable"); }
  }
  if(post && path==="/api/web/discovery")return proxyDiscovery(account,auth,await readBody(request,16384),json);

  if (startRouter) {
    if (!(await env.LOGIN.limit({key:ip})).success) return fail(429, "Try again later");
    return startOpenRouter(vaultForRequest, auth.id);
  }
  const info = await vaultForRequest.get(provider);
  if (["qwen","minimax","glm"].includes(info?.id) && info.key?.startsWith("sk-or-")) info.id="openrouter";
  const current = info?.sid === auth.id ? getProvider(info.id ?? "openai") : null;
  const connection = current ? {id:current.id,model:info.model || current.model,key:info.key} : null;
  // Only the active key goes to request handlers. Other verified keys stay in
  // the session envelope and are never tried automatically, even on a 429.
  const slots = new Map();
  if (current) slots.set(current.id,info.slots);
  const connections = connection ? [connection] : [];
  if (connection && Array.isArray(info.extra)) {
    const ids=[...new Set(info.extra)].filter(id=>getProvider(id) && id!==current.id);
    const saved=await Promise.all(ids.map(id=>vaultForRequest.get(extraName(id))));
    for (const [i,item] of saved.entries()) {
      if (item?.sid===auth.id && item.id===ids[i]) {
        slots.set(item.id,item.slots);
        connections.push({id:item.id,model:item.model,key:item.key});
      }
    }
  }
  function keys(c) {
    return slots.get(c.id) ?? {active:1,others:[]};
  }
  if (path === "/api/auth/session" && !write) {
    const renew = auth.exp - Date.now() < (browserSeconds-renewAfter)*1000;
    const expiresAt = renew ? Date.now()+browserSeconds*1000 : auth.exp;
    const response = json({kind:"session",via:"cookie",id:auth.id,email:user.email,webConnected:!!connection,
      ...(auth.temporary && {personalBotControls:true}),
      label:auth.temporary?"Temporary workspace":"StartupBot",scopes:auth.temporary?["client"]:["client","admin"],
      expiresAt,environmentId:owner});
    if (!renew) return response;
    if (!await browserBinding(env,auth,auth.id,expiresAt)) return ended();
    await vaultForRequest.set(response,session,auth,browserSeconds,expiresAt,{renewal:true});
    if (connection) {
      for (const item of connections) {
        const name=item===connection ? provider : extraName(item.id);
        await vaultForRequest.set(response,name,{...item,slots:slots.get(item.id),sid:auth.id,
          ...(item===connection ? {extra:connections.slice(1).map(c=>c.id)} : {})},browserSeconds);
      }
    }
    return response;
  }
  if (path==="/api/web/keys" && !write) {
    return json(connections.map(c=>({id:c.id,active:keys(c).active,others:keys(c).others.map(k=>k.slot)})));
  }
  if (path === "/api/web/provider") {
    if (!write) return json({connected:!!connection,provider:connection?.id,model:connection?.model,
      ...(request.headers.get("x-startupbot-backup")==="1" && {singleSource:connections.length===1 && keys(connection).others.length===0})});
    const remove=request.method==="DELETE";
    if (!remove && !post) return fail(405,"Method not allowed");
    let items;
    if (remove) {
      const name=url.searchParams.get("provider");
      if (name!==null && !connections.some(c=>c.id===name)) return fail(404,"Unknown provider");
      items=name===null?[]:connections.filter(c=>c.id!==name);
    } else {
      if (!(await env.LOGIN.limit({key:ip})).success) return fail(429,"Try again later");
      const data=await readBody(request);
      const prev=connections.find(c=>c.id===data?.provider);
      if (data?.manage==="activate" || data?.manage==="forget") {
        if (!prev) return fail(409,"Connection changed");
        const {active,others}=keys(prev);
        const selected=others.find(item=>item.slot===data.slot);
        if (!selected) return fail(409,"Key changed");
        const keep=others.filter(item=>item!==selected);
        if(data.manage==="activate") {
          keep.push({slot:active,key:prev.key,model:prev.model});
          slots.set(prev.id,{active:selected.slot,others:keep});
          items=connections.map(c=>c===prev?{id:c.id,key:selected.key,model:selected.model}:c);
        } else {
          slots.set(prev.id,{active,others:keep});
          items=connections;
        }
      } else {
        if(data?.manage && !["add","replace","another"].includes(data.manage)) return fail(400,"Unsupported action");
        const next=await connectProvider(vaultForRequest,auth.id,data);
        if (next.error) return fail(next.error,"Unable to validate key");
        if (next.suggest) return json({suggest:next.suggest},409);
        if (data?.manage==="add" && prev) return fail(409,"Already connected");
        if (data?.manage==="replace" || data?.manage==="another") {
          if(!prev || prev.id!==next.id) return fail(409,"Connection changed");
          const {active,others}=keys(prev);
          if(others.some(item=>item.key===next.key)) return fail(409,"Already connected");
          if(data.manage==="another") {
            const slot=[1,2,3].find(n=>n!==active&&!others.some(item=>item.slot===n));
            if(!slot || next.key===prev.key) return fail(409,"Key unavailable");
            slots.set(prev.id,{active,others:[...others,{slot,key:next.key,model:next.model}]});
            items=connections;
          } else items=connections.map(c=>c===prev?next:c);
        } else if (data?.manage==="add") items=[...connections,next];
        else { slots.clear(); items=[next]; }
      }
    }
    const seconds=Math.floor((auth.exp-Date.now())/1000);
    if (seconds<=0) return ended();
    // Rotate the tab binding on any change to an existing connection.
    const id=current ? crypto.randomUUID() : auth.id;
    const [primary,...rest]=items;
    const extra=rest.map(c=>c.id);
    const envelope=(item)=>({...item,slots:slots.get(item.id),sid:id});
    // Leave room for the AES-GCM envelope, base64, cookie name and expiry.
    if (items.some(c=>encoder.encode(JSON.stringify({...envelope(c),extra:c===primary?extra:undefined})).length>2700))
      return fail(422,"Session key limit reached");
    const res=clearExtra(request,cookie(json({connected:!!primary,id}),flowCookie),extra);
    if (id!==auth.id && !await browserBinding(env,auth,id)) return ended();
    if (id!==auth.id) await vaultForRequest.set(res,session,{...auth,appsId:auth.appsId ?? auth.id,id},seconds);
    if (!primary) return cookie(res,provider);
    for (const item of rest) await vaultForRequest.set(res,extraName(item.id),envelope(item),seconds);
    return vaultForRequest.set(res,provider,{...envelope(primary),extra},seconds);
  }
  if (!connection) return fail(428,"Connect an AI first");
  return dispatch({owner, user, sessionId:auth.id, appsId:auth.appsId ?? auth.id, connection, connections, expires:auth.temporary ? auth.exp : 0});
}
