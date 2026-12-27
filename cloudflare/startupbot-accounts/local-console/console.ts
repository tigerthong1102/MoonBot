import { timingSafeEqual, randomBytes } from "node:crypto";
import { errorResponse, HTTPError, json, readBoundedJSON } from "../../control-plane/src/http";
import { referralAccess, referralSummary } from "../referral-access";
import { localReport, type DashboardSession } from "../referral-dashboard";
import { productionIssuer, type InviteEnv } from "../referrals";
import { consolePage } from "./page";

const secret=()=>randomBytes(32).toString("hex");
const deny=()=>errorResponse(404,"not_found");
const unauthorized=()=>errorResponse(401,"unauthorized");
const actions=new Set(["directory","report","team","grant","remove","ownerLeaders","key","issueKey","revokeKey"]);
const web="x-startupbot-web";
const proof="x-console-session";
const api="/api/auth/";
type Audit=(action:string,status:number)=>void;

// Outbound paths are constants. Never forward browser cookies, authorization,
// user-controlled URLs or redirects. Keep the issuer cookie inside this process.
function issuer(path:string, body?:object, cookie?:string) {
  return fetch(productionIssuer+api+path,{
    method:body ? "POST":"GET",redirect:"manual",signal:AbortSignal.timeout(8000),
    headers:{origin:productionIssuer,[web]:"1","content-type":"application/json",
      "user-agent":"StartupBot-Mac-Console/1.0",...(cookie && {cookie})},
    body:body ? JSON.stringify(body) : undefined,
  });
}

async function sessionFor(cookie:string):Promise<DashboardSession|null> {
  const r=await issuer("get-session",undefined,cookie);
  if (!r.ok) return null;
  const data=await r.json<{user:DashboardSession["user"];session:{id:string;createdAt:string;expiresAt:string}}>();
  if (!data?.user?.emailVerified || !data.session?.id || !data.user.id) return null;
  return {user:data.user,session:{id:data.session.id,
    createdAt:new Date(data.session.createdAt),expiresAt:new Date(data.session.expiresAt)}};
}

function budget(max:number,windowMs:number) {
  let start=Date.now(),used=0;
  return ()=>{
    if (Date.now()-start>=windowMs) { start=Date.now();used=0; }
    return ++used<=max;
  };
}

export function createConsole(env:InviteEnv,origin:string,audit:Audit) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !env.STARTUPBOT_REFERRAL_ADMIN_ID ||
      env.BETTER_AUTH_SECRET.length<32) throw new Error("Private configuration required");
  const login=budget(6,300000), summary=budget(24,60000), reports=budget(90,60000);
  let launch=secret(), token="", cookie="", challenge="", busy=false, closed=false;
  let until=Date.now()+60000,active=false,lastActivity=Date.now(),grant="";
  const expired=()=>closed || Date.now()>=Math.min(until,lastActivity+180000);
  async function authorized(value:string) {
    const session=await sessionFor(value);
    if (!session || !(session.session.expiresAt.getTime()>Date.now())) return null;
    const access=await referralAccess(env,session.user,session.session);
    const current=access.grantId ?? access.role;
    if (access.role==="member" || expired() || (active && current!==grant)) return null;
    return {session,current,access};
  }
  async function close() {
    closed=true;active=false;
    const revoke=cookie;
    launch=token=cookie=challenge="";
    if (revoke) {
      const r=await issuer("sign-out",{},revoke).catch(()=>null);
      audit("revoke",r?.status ?? 503);
    }
  }

  async function authenticate(path:string,data:Record<string,unknown>) {
    if (busy || cookie) return errorResponse(409,"conflict");
    if (!login()) return errorResponse(429,"rate_limited");
    busy=true;
    try {
      if (path===api+"sign-in/email") {
        challenge="";
        if (typeof data.email!=="string" || !/^[^@\s]+@startupbot\.ai$/i.test(data.email) ||
            typeof data.password!=="string") return unauthorized();
        const r=await issuer("sign-in/email",{email:data.email,password:data.password});
        if (!r.ok) return r.status===429 ? errorResponse(429,"rate_limited") : unauthorized();
        const result=await r.json<{challenge:string;challengeId:string}>();
        if (result.challenge!=="totp" || !result.challengeId || closed) return unauthorized();
        challenge=result.challengeId;
        return json({challenge:"totp",challengeId:challenge});
      }
      if (!challenge || challenge!==data.challengeId || typeof data.code!=="string" ||
          !/^\d{6}$/.test(data.code)) return unauthorized();
      const r=await issuer("two-factor/verify",{challengeId:challenge,code:data.code});
      if (!r.ok) return r.status===429 ? errorResponse(429,"rate_limited") : unauthorized();
      cookie=r.headers.get("set-cookie")?.split(";")[0] ?? "";
      challenge="";
      try {
        const staff=cookie && await authorized(cookie);
        if (!staff) return errorResponse(410,"unauthorized");
        lastActivity=Date.now();
        grant=staff.current;
        active=true;
        until=staff.session.session.createdAt.getTime()+600000;
      } finally {
        if (!active) await close();
      }
      return json({ok:true});
    } finally { busy=false; }
  }

  async function handle(req:Request,record:(event:string)=>void) {
    const url=new URL(req.url);
    if (expired() || url.origin!==origin || url.search || url.hash ||
        req.headers.get("host")!==url.host ||
        req.headers.has("forwarded") || req.headers.has("x-forwarded-for")) return deny();
    const path=url.pathname;
    const site=req.headers.get("sec-fetch-site");
    if (req.method==="GET" && path==="/referrals" && launch && (!site || site==="none") &&
        !req.headers.has("origin")) {record("page");return consolePage();}
    if (req.headers.has("cookie")) return deny();
    if (req.method==="GET" && path==="/v1/referrals/summary") {
      record("summary");
      if (req.headers.has("sec-fetch-site") || req.headers.has("origin") || !active || !cookie) return deny();
      if (!summary()) return errorResponse(429,"rate_limited");
      if (!/^Bearer sbr_[A-Za-z0-9]{48}$/.test(req.headers.get("authorization") ?? "")) return unauthorized();
      const staff=await authorized(cookie);
      if (!staff) { await close();return deny(); }
      if (!staff.access.permissions.includes("apiGrant")) return deny();
      return referralSummary(req,env);
    }
    if (site!=="same-origin" || req.headers.get(web)!=="1" || req.headers.has("authorization") ||
        (req.method==="POST" && req.headers.get("origin")!==origin)) return deny();
    const value=req.headers.get(proof) ?? "";
    if (!/^[0-9a-f]{64}$/.test(value) || !timingSafeEqual(Buffer.from(value),Buffer.from(launch || token)))
      return deny();
    if (launch) {
      if (req.method!=="GET" || path!==api+"get-session") return deny();
      record("open");
      launch="";token=secret();lastActivity=Date.now();until=lastActivity+180000;
      const r=json(null);
      r.headers.set(proof,token);
      return r;
    }
    if (req.method==="POST" && path===api+"sign-out") {
      record("close");await close();return json({ok:true});
    }
    if (!reports()) return errorResponse(429,"rate_limited");
    // Background reads, including the leaderboard, cannot extend an idle session.
    if (req.method==="POST" && path==="/activity") {
      record("activity");
      lastActivity=Date.now();
      return json({ok:true});
    }
    if (req.method==="GET" && (path===api+"get-session" || path===api+"security")) {
      record("session");
      const staff=active && cookie && await authorized(cookie);
      if (!staff) {await close();return errorResponse(410,"unauthorized");}
      return path.endsWith("security") ? json({hasPassword:true,twoFactorEnabled:true}) :
        json({user:{id:staff.session.user.id,email:staff.session.user.email}});
    }
    if (req.method!=="POST") return deny();
    const data=await readBoundedJSON(req,2048);
    if (!data || Array.isArray(data) || typeof data!=="object") return errorResponse(400,"invalid_request");
    if (path===api+"sign-in/email" || path===api+"two-factor/verify") {
      record(path.endsWith("verify") ? "factor":"login");
      return authenticate(path,data);
    }
    if (path!=="/v1/referrals" || !active || !cookie || typeof data.action!=="string" ||
        !actions.has(data.action) || (data.action==="report" && !data.code)) return deny();
    record(data.action);
    const session=await sessionFor(cookie);
    const result=!expired() && session && await localReport(env,data,session,grant);
    if (!result || [401,403].includes(result.status)) {
      await close();
      return errorResponse(410,"unauthorized");
    }
    return result;
  }
  return {
    launch,close,expired,
    async dispatch(req:Request) {
      let action="blocked";
      let result:Response;
      try { result=await handle(req,name=>{action=name;}); }
      catch (e) { result=e instanceof HTTPError ? errorResponse(e.status,e.code) : errorResponse(503,"unavailable"); }
      audit(action,result.status);
      return result;
    },
  };
}
