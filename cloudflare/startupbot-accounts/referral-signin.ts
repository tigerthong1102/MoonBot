import {createAuth} from "../control-plane/src/auth";
import {json,readBoundedJSON} from "../control-plane/src/http";
import {digest,z} from "../control-plane/src/standalone-crypto";
import {attempt,challenge,commit,consume,invalid,limit} from "./challenge";
import {referralAccess} from "./referral-access";
import {pendingStaffLogin} from "./staff-verification";
import {passwordMatches,prepareFactor,security} from "./security";
import type {InviteEnv} from "./referrals";

const address=z.string().trim().toLowerCase().max(254).pipe(z.email());
const ticket=z.string().length(40);
const input=z.discriminatedUnion("action",[
  z.object({action:z.literal("send"),email:address,lang:z.string().max(16)}).strict(),
  z.object({action:z.literal("password"),email:address,password:z.string().min(1).max(128)}).strict(),
  z.object({action:z.literal("email"),email:address,challengeId:ticket,otp:z.string().regex(/^\d{8}$/)}).strict(),
  z.object({action:z.literal("factor"),email:address,challengeId:ticket,code:z.string().regex(/^\d{6}$/)}).strict(),
]);

// Only the private browser binding calls this function. It returns a reference
// for the sealed referrals cookie, never a bearer token or an account cookie.
export async function referralSignIn(req:Request,env:InviteEnv,ctx:ExecutionContext) {
  const body=input.safeParse(await readBoundedJSON(req,2048));
  if (!body.success) invalid();
  const data=body.data;
  const source=req.headers.get("cf-connecting-ip") ?? "unknown";
  await limit(env,"referral-login",source,30);
  const email=data.email;
  const account=await security(env,email);
  const user=await env.DB.prepare("SELECT id FROM user WHERE email=? AND emailVerified=1").bind(email).first<{id:string}>();
  const revision=account?.revision ?? null;
  const binding=await digest(env,"referral-login",user?.id ?? "",email,revision ?? "");
  if (data.action==="send") {
    await limit(env,"referral-mail",source,12,300000);
    const challengeId=await challenge(env,ctx,"ref-mail",email,binding,!!user,data.lang);
    return json({challengeId});
  }
  const writes:D1PreparedStatement[]=[];
  if (data.action==="password") {
    await passwordMatches(env,email,account,data.password);
  } else {
    const row=await attempt(env,{challengeId:data.challengeId,scope:data.action==="email"?"ref-mail":"ref-factor"},
      data.action==="email" ? data.otp : data.code);
    if (row.email!==email || row.revision!==binding) invalid();
    writes.push(consume(env,row));
  }
  if (!user || (account && account.userId!==user.id) || (account?.required && !account.totp)) invalid();
  if (data.action==="factor") {
    if (!account?.totp) invalid();
    writes.push(await prepareFactor(env,account,data.code));
  } else if (account?.totp) {
    // Reveal enrollment only after the first credential has been verified.
    const challengeId=await challenge(env,ctx,"ref-factor",email,binding,true,"en",writes);
    return json({factor:true,challengeId});
  }
  const access=await referralAccess(env,{id:user.id,email});
  const auth=createAuth(env,ctx,{authBaseURL:env.BETTER_AUTH_URL,allowedOrigins:new Set([env.BETTER_AUTH_URL]),
    emailFrom:env.EMAIL_FROM},crypto.randomUUID(),"StartupBot");
  const {internalAdapter}=await auth.$context;
  // Match the web workspace lifetime. Staff reports still require a separate,
  // short-lived, tab-bound verification that this session alone cannot supply.
  const expires=new Date(Date.now()+180*86400000);
  const session=await internalAdapter.createSession(user.id,true,{userAgent:"StartupBot Referrals",expiresAt:expires},true);
  try {
    writes.push(env.DB.prepare(`UPDATE session SET expiresAt=? WHERE id=? AND userId=? AND EXISTS(
      SELECT 1 FROM user u LEFT JOIN sb_security s ON u.id=s.userId
      WHERE u.id=? AND u.email=? AND u.emailVerified=1 AND s.revision IS ?
      AND (s.totp IS NOT NULL OR NOT EXISTS (SELECT 1 FROM sb_require_mfa WHERE userId=u.id)))`)
      .bind(expires.toISOString(),session.id,user.id,user.id,email,revision));
    if (access.role!=="member") {
      if (data.action!=="factor" || !account?.totp) invalid();
      writes.push(await pendingStaffLogin(env,session.id,user.id,access,account.revision));
    }
    await commit(env,writes);
    return json({userId:user.id,sessionId:session.id,expires:expires.getTime(),staff:access.role!=="member"});
  } catch (error) {
    await internalAdapter.deleteSession(session.token);
    throw error;
  }
}
