import {digest,generateRandomString} from "../control-plane/src/standalone-crypto";
import {challenge,invalid,staffWindow} from "./challenge";
import type {Access} from "./referral-access";
import type {InviteEnv} from "./referrals";

type Actor={id:string;email:string};
type Browser={sessionId:string;browserId:string};

// A password check and a step-up for a particular existing browser session
// are different operations. A challenge from either cannot complete the other.
export function staffContext(env:InviteEnv,member:string,access:Access,revision:string,browser?:Browser) {
  const principal=env.STARTUPBOT_REFERRAL_ADMIN_ID;
  if (!principal || access.role==="member") invalid();
  return digest(env,"staff-verification",principal,member,access.grantId ?? "owner",revision,
    browser?.sessionId ?? "",browser?.browserId ?? "");
}

export async function requestStaffCodes(env:InviteEnv,user:Actor,access:Access,ctx:ExecutionContext,
  language:string,scope:{revision:string}|Browser) {
  const browser="sessionId" in scope ? scope : undefined;
  const revision="revision" in scope ? scope.revision : await env.DB.prepare(
    "SELECT revision FROM sb_security WHERE userId=? AND totp IS NOT NULL").bind(user.id).first<string>("revision");
  if (!revision) invalid();
  const context=await staffContext(env,user.id,access,revision,browser);
  const challengeId=await challenge(env,ctx,"staff",user.email,context,true,language);
  const id=await digest(env,"challenge",challengeId);
  const expires=await env.DB.prepare("SELECT expires FROM sb_challenge WHERE challengeId=?").bind(id).first<number>("expires");
  if (!expires || expires<=Date.now()) invalid();
  return {challenge:"staff",challengeId,expiresIn:expires-Date.now()};
}

async function pendingMarker(env:InviteEnv,sessionId:string) {
  return "pending:"+await digest(env,"staff-pending",sessionId);
}

// The marker never leaves the issuer. It is not a report credential. Only the
// browser linked to this exact fresh login can consume it once to bind a tab.
export async function pendingStaffLogin(env:InviteEnv,sessionId:string,member:string,access:Access,revision:string) {
  const now=Date.now();
  return env.DB.prepare(`INSERT INTO sb_referral_sessions
    (sessionId,principal,member,delegated,revision,proof,issued,active)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM session WHERE id=? AND userId=?)`)
    .bind(sessionId,env.STARTUPBOT_REFERRAL_ADMIN_ID!,member,access.grantId ?? null,revision,
      await pendingMarker(env,sessionId),now,now,sessionId,member);
}

export async function enterStaff(env:InviteEnv,member:string,access:Access,{sessionId,browserId}:Browser):Promise<{proof:string}|{ready:false}> {
  const proof=generateRandomString(48,"a-z","A-Z","0-9");
  const cutoff=Date.now()-staffWindow;
  const taken=await env.DB.prepare(`UPDATE sb_referral_sessions SET proof=?
    WHERE sessionId=? AND principal=? AND member=? AND delegated IS ? AND proof=?
      AND issued>? AND active>? AND revision=(SELECT revision FROM sb_security WHERE userId=?)`)
    .bind(await digest(env,"referral-tab",browserId,proof),sessionId,env.STARTUPBOT_REFERRAL_ADMIN_ID!,
      member,access.grantId ?? null,await pendingMarker(env,sessionId),cutoff,cutoff,member).run();
  return taken.meta.changes===1 ? {proof} : {ready:false};
}
