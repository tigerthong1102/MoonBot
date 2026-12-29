import { inviteEdition } from "../../shared/friend-invite";
import type { ControlPlaneAuth } from "../control-plane/src/auth";
import { errorResponse, json, readBoundedJSON } from "../control-plane/src/http";
import { digest, generateRandomString } from "../control-plane/src/standalone-crypto";
import { limit } from "./challenge";
import type { DashboardSession } from "./referral-dashboard";
import { productionIssuer } from "./referrals";

const denied=()=>errorResponse(401,"unauthorized");

// A first-party navigation works even when the browser blocks third-party
// cookies. Only the fixed app origin can receive the one-use return fragment.
export function continueReferrals(req:Request) {
  const locale=inviteEdition(new URL(req.url).searchParams.get("lang")).id;
  const connect=new URL(req.url).searchParams.get("connect");
  const overview=new URL(req.url).searchParams.get("view")==="overview";
  const next=connect==="staff" ? "/admin/ref?connect=finish" : connect==="member" ? "/referrals?connect=finish" : overview ? "/referrals?view=overview" : "/referrals";
  const target="https://app.startupbot.ai"+next+(locale==="en" ? "" : (next.includes("?") ? "&" : "?")+"lang="+encodeURIComponent(locale));
  const nonce=crypto.randomUUID();
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>StartupBot</title>
    <body><script nonce="${nonce}">
    (async()=>{
      let code="none";
      try {
        const challenge=location.hash.slice(1);
        history.replaceState(null,"",location.pathname);
        if (/^[a-f0-9]{64}$/.test(challenge)) {
          const result=await fetch(location.pathname,{method:"POST",credentials:"same-origin",cache:"no-store",
            redirect:"error",signal:AbortSignal.timeout(8000),
            headers:{"content-type":"application/json","x-startupbot-web":"1"},body:JSON.stringify({challenge})});
          if (result.ok) code=(await result.json()).code;
        }
      } catch {}
      location.replace(${JSON.stringify(target)}+"#continue="+(/^[A-Za-z0-9]{48}$/.test(code)?code:"none"));
    })();
    </script></body></html>`,{headers:{
      "content-security-policy":`default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      "content-type":"text/html; charset=utf-8","referrer-policy":"no-referrer","cache-control":"private, no-store",
      "x-content-type-options":"nosniff","cross-origin-opener-policy":"same-origin",
    }});
}

export async function issueHandoff(req:Request,env:Env,auth:ControlPlaneAuth) {
  if (env.BETTER_AUTH_URL!==productionIssuer || req.headers.get("origin")!==productionIssuer ||
      req.headers.get("x-startupbot-web")!=="1" || req.headers.has("authorization") ||
      !req.headers.has("cookie")) return denied();
  const body=await readBoundedJSON(req,256);
  if (!body || typeof body!=="object" || Array.isArray(body) || typeof body.challenge!=="string" ||
      !/^[a-f0-9]{64}$/.test(body.challenge)) return denied();
  const login=await auth.api.getSession({headers:req.headers,query:{disableCookieCache:true,disableRefresh:true}});
  if (!login?.user.emailVerified || !(login.session.expiresAt.getTime()>Date.now())) return denied();
  await limit(env,"referral-handoff",login.user.id,15);
  const code=generateRandomString(48,"a-z","A-Z","0-9");
  const key=await digest(env,"referral-handoff",code);
  const now=Date.now();
  const [,result]=await env.DB.batch([
    env.DB.prepare("DELETE FROM sb_referral_handoff WHERE expires<=?").bind(now),
    env.DB.prepare(`INSERT INTO sb_referral_handoff(fingerprint,challenge,sessionId,expires)
      SELECT ?,?,s.id,? FROM session s LEFT JOIN sb_device_session d ON d.sessionId=s.id
      WHERE s.id=? AND s.userId=? AND d.sessionId IS NULL`)
      .bind(key,body.challenge,now+60000,login.session.id,login.user.id),
  ]);
  return result.meta.changes===1 ? json({code}) : denied();
}

// This function is called only by the named binding. Always re-read the
// parent session. Sign-out, revocation or expiry ends the linked view.
export async function linkedIdentity(db:D1Database,id:string):Promise<DashboardSession|null> {
  const row=await db.prepare(`SELECT s.userId,u.email,s.createdAt,s.expiresAt
    FROM session s JOIN "user" u ON u.id=s.userId LEFT JOIN sb_device_session d ON d.sessionId=s.id
    WHERE s.id=? AND d.sessionId IS NULL AND u.emailVerified=1`).bind(id)
    .first<{userId:string;email:string;createdAt:string;expiresAt:string}>();
  if (!row) return null;
  const expiresAt=new Date(row.expiresAt);
  if (!(expiresAt.getTime()>Date.now())) return null;
  return {user:{id:row.userId,email:row.email,emailVerified:true},session:{id,createdAt:new Date(row.createdAt),expiresAt}};
}

export async function exchangeHandoff(req:Request,env:Env) {
  const body=await readBoundedJSON(req,256);
  if (!body || typeof body!=="object" || Array.isArray(body) ||
      typeof body.code!=="string" || !/^[A-Za-z0-9]{48}$/.test(body.code) ||
      typeof body.verifier!=="string" || !/^[a-f0-9]{64}$/.test(body.verifier)) return denied();
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(body.verifier));
  const challenge=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
  const key=await digest(env,"referral-handoff",body.code);
  const row=await env.DB.prepare(`DELETE FROM sb_referral_handoff WHERE fingerprint=? AND challenge=?
    AND expires>? RETURNING sessionId`).bind(key,challenge,Date.now()).first<{sessionId:string}>();
  const login=row && await linkedIdentity(env.DB,row.sessionId);
  return login ? json({userId:login.user.id,sessionId:login.session.id,expires:login.session.expiresAt.getTime()}) : denied();
}
