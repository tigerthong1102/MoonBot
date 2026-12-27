import { WorkerEntrypoint } from "cloudflare:workers";
import { accountSession, createAuth } from "../control-plane/src/auth";
import { errorResponse, HTTPError, json, readBoundedJSON } from "../control-plane/src/http";
import { digest, generateRandomString } from "../control-plane/src/standalone-crypto";
import { attempt, commit, consume, invalid, limit } from "./challenge";
import { enterStaff, requestStaffCodes, staffContext } from "./staff-verification";
import { referralAccess, referralSummary } from "./referral-access";
import { personalReport, staffReport } from "./referral-dashboard";
import { portalPage } from "./referral-page";
import { serviceKey, type InviteEnv } from "./referrals";
import { sendVerifiedInvite } from "./friend-invites";
import { exchangeHandoff, linkedIdentity } from "./referral-handoff";
import { referralSignIn } from "./referral-signin";
import { staffFactor } from "./security";

const missing=()=>errorResponse(404,"not_found");
const expired=()=>errorResponse(410,"reauth_required");
const allowed=new Set(["directory","report","team","grant","remove","ownerLeaders","key","issueKey","revokeKey"]);

// This named entrypoint is reached exclusively by the browser Worker. Its
// default public sibling never accepts a browser token for a staff report.
export async function portal(req:Request,env:InviteEnv,ctx:ExecutionContext):Promise<Response> {
  const url=new URL(req.url);
  if (url.origin!=="https://referrals.internal" || !env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length<32)
    return missing();
  const source=req.headers.get("cf-connecting-ip") ?? "unknown";
  if (url.pathname==="/summary") {
    if (req.method!=="GET" || !serviceKey(env.STARTUPBOT_REFERRAL_AGENT_GATE,req.headers.get("x-agent-gate"))) return missing();
    await limit(env,"referral-machine",source,24);
    return referralSummary(req,env);
  }
  if (url.pathname==="/sign-in" && req.method==="POST") return referralSignIn(req,env,ctx);
  if (url.pathname==="/exchange" && req.method==="POST") return exchangeHandoff(req,env);
  const admin=url.pathname==="/staff";
  if ((!admin && url.pathname!=="/personal") || !["GET","POST"].includes(req.method)) return missing();
  const id=req.headers.get("x-browser-session");
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) return missing();
  const linked=req.headers.get("x-linked-session");
  if (linked && req.headers.has("authorization")) return missing();
  const identity=linked ? await linkedIdentity(env.DB,linked) : await accountSession(req,
    createAuth(env,ctx,{authBaseURL:env.BETTER_AUTH_URL,allowedOrigins:new Set([env.BETTER_AUTH_URL]),
      emailFrom:env.EMAIL_FROM},crypto.randomUUID(),"StartupBot"));
  if (!identity?.user.emailVerified || identity.session.expiresAt.getTime()<=Date.now() ||
      identity.user.id!==req.headers.get("x-browser-user")) return admin ? missing() : errorResponse(401,"unauthorized");
  const {user,session}=identity;
  const actor={id:user.id,email:user.email};
  const access=admin ? await referralAccess(env,user) : null;
  const denied=admin && (!access || access.role==="member");
  if (req.method==="GET") {
    if (denied) return missing();
    const protectedAccount=admin || !!await env.DB.prepare("SELECT 1 FROM sb_security WHERE userId=? AND totp IS NOT NULL").bind(user.id).first();
    const showStaff=!admin && (await referralAccess(env,user)).role!=="member";
    return portalPage({id,user:actor,admin,showStaff,linked:!!linked,protectedAccount,lang:req.headers.get("x-edition") ?? "en"});
  }
  const body=await readBoundedJSON(req,2048);
  if (!body || typeof body!=="object" || Array.isArray(body)) return errorResponse(400,"invalid_request");
  if (linked && body.action==="logout" && body.account===user.id) {
    await env.DB.prepare("DELETE FROM session WHERE id=? AND userId=?").bind(session.id,user.id).run();
    return json({ok:true});
  }
  if (denied) return missing();
  if (!access && body.action==="check")
    return body.account===user.id ? json({ok:true}) : errorResponse(409,"account_changed");
  if (!access && body.action==="invite") {
    const {sender,email,lang}=body;
    return sendVerifiedInvite(req,env,ctx,user,{sender,email,lang});
  }
  if (!access) return personalReport(env,body,identity);
  const principal=env.STARTUPBOT_REFERRAL_ADMIN_ID!;
  const now=Date.now();
  const browser={sessionId:session.id,browserId:id};
  if (body.action==="enter") return json(linked ? await enterStaff(env,user.id,access,browser) : {ready:false});
  if (body.action==="sendCode") {
    await limit(env,"staff-send-source",source,12,300000);
    return json(await requestStaffCodes(env,user,access,ctx,
      typeof body.lang==="string" ? body.lang : req.headers.get("x-edition") ?? "en",browser));
  }
  if (body.action==="unlock") {
    await limit(env,"staff-unlock",user.id,6,300000);
    await limit(env,"staff-source",source,20,300000);
    const byPassword=body.password!==undefined;
    const writes:D1PreparedStatement[]=[];
    if (byPassword && (typeof body.password!=="string" || !body.password || body.password.length>128 ||
        body.otp!==undefined || body.challengeId!==undefined)) invalid();
    if (!byPassword && (typeof body.otp!=="string" || !/^\d{8}$/.test(body.otp) ||
        typeof body.challengeId!=="string" || body.challengeId.length!==40)) invalid();
    const row=byPassword ? null : await attempt(env,{challengeId:body.challengeId as string,scope:"staff"},body.otp as string);
    if (row && row.email!==user.email) invalid();
    const factor=await staffFactor(env,user,body.code,byPassword ? body.password as string : undefined);
    if (row) {
      if (row.revision!==await staffContext(env,user.id,access,factor.revision,browser)) invalid();
      writes.push(consume(env,row));
    }
    const proof=generateRandomString(48,"a-z","A-Z","0-9");
    const fingerprint=await digest(env,"referral-tab",id,proof);
    await commit(env,[...writes,factor.consume,env.DB.prepare(`INSERT INTO sb_referral_sessions
      (sessionId,principal,member,delegated,revision,proof,issued,active) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(sessionId) DO UPDATE SET principal=excluded.principal,member=excluded.member,
      delegated=excluded.delegated,revision=excluded.revision,proof=excluded.proof,issued=excluded.issued,active=excluded.active`)
      .bind(session.id,principal,user.id,access.grantId ?? null,factor.revision,fingerprint,now,now)]);
    return json({proof});
  }
  const proof=req.headers.get("x-staff-session");
  if (!proof || !/^[A-Za-z0-9]{48}$/.test(proof)) return expired();
  const key=await digest(env,"referral-tab",id,proof);
  const guard=`sessionId=? AND principal=? AND member=? AND delegated IS ? AND proof=?
    AND issued>? AND active>? AND revision=(SELECT revision FROM sb_security WHERE userId=?)`;
  const params=[session.id,principal,user.id,access.grantId ?? null,key,now-600000,now-180000,user.id];
  if (body.action==="resume") {
    // Rotate the proof without resetting the absolute or idle deadline.
    const next=generateRandomString(48,"a-z","A-Z","0-9");
    const changed=await env.DB.prepare("UPDATE sb_referral_sessions SET proof=? WHERE "+guard)
      .bind(await digest(env,"referral-tab",id,next),...params).run();
    return changed.meta.changes===1 ? json({proof:next}) : json({ready:false});
  }
  if (body.action==="close") {
    await env.DB.prepare("DELETE FROM sb_referral_sessions WHERE sessionId=? AND proof=?").bind(session.id,key).run();
    return json({ok:true});
  }
  const sql=body.action==="activity" ? "UPDATE sb_referral_sessions SET active=? WHERE "+guard+" RETURNING issued"
    : "SELECT issued FROM sb_referral_sessions WHERE "+guard;
  const record=await env.DB.prepare(sql).bind(...(body.action==="activity" ? [now,...params]:params)).first<{issued:number}>();
  if (!record) return expired();
  if (body.action==="activity" || body.action==="check") return json({ok:true});
  if (typeof body.action!=="string" || !allowed.has(body.action) || (body.action==="report" && !body.code)) return missing();
  // The privileged clock starts with the authenticator step, not device sign-in.
  return staffReport(env,body,{user,session:{...session,createdAt:new Date(record.issued)}},access.grantId ?? access.role);
}

export class ReferralPortal extends WorkerEntrypoint<InviteEnv> {
  async fetch(req:Request) {
    try { return await portal(req,this.env,this.ctx); }
    catch(e) { return e instanceof HTTPError ? errorResponse(e.status,e.code) : errorResponse(503,"unavailable"); }
  }
}
